import { BREAKDOWN_RULES, breakdownAnswerSchema } from '@green-fruit/models';
import {
  type Breakdown,
  type BreakdownIssue,
  type BreakdownOperation,
  breakdownOperationSchema,
  type ConfirmAdded,
  type ConfirmedEpisode,
  describeInput,
  describeOperations,
  lineText,
  pastedScriptSchema,
  readSource,
  type Script,
  type ScriptEpisode,
  shotsOf,
  type WorkScripts,
  type WorkSettings,
} from '@green-fruit/shared';
import { z } from 'zod';
import { ApiError } from '../../errors.ts';
import type { UndoDraft } from '../undo.ts';
import { describeProblems } from './problems.ts';
import {
  cut,
  DATA_MAX_LENGTH,
  fromSchema,
  pageOf,
  readTool,
  type Tool,
  type ToolContext,
  writeTool,
} from './tool.ts';

const { shape: answerShape } = breakdownAnswerSchema;
const { shape: sceneShape } = answerShape.scenes.element;
/** 发给语言模型的格式，加上每个镜头几秒。语言模型不写，它数不准。 */
const agentAnswerShape = {
  ...answerShape,
  scenes: z.array(
    answerShape.scenes.element.extend({
      shots: z.array(
        sceneShape.shots.element.extend({
          seconds: z.int().positive().optional().describe('几秒，整数。不填按字数估，多半偏长'),
        }),
      ),
    }),
  ),
};

const versionSchema = z.int().positive().describe('用 read_breakdown 读到的 version');

export const scriptTools: Tool[] = [
  readTool({
    name: 'read_script',
    title: '读剧本原文',
    description:
      '读一集剧本的原文，每段都有编号 n。不知道是哪一集时，只填 workId，先列出每一集和它的拆分稿。第一次拆之前，另外填 rules: true 读一遍怎样拆，再读原文。',
    input: z.strictObject({
      workId: z.uuid().optional().describe('列出这部作品的每一集剧本'),
      scriptEpisodeId: z.uuid().optional().describe('读这一集的原文'),
      rules: z.boolean().default(false).describe('只读怎样拆和要交的格式，不读原文'),
      from: fromSchema,
    }),
    run: async ({ call }, { workId, scriptEpisodeId, rules, from }) => {
      if (rules) {
        return {
          text: `${BREAKDOWN_RULES}\n\n拆好之后用 submit_breakdown 交，字段和上面的一样。一集很长时可以分几次交。`,
        };
      }
      if (!scriptEpisodeId) {
        if (!workId) throw new ApiError(400, 'invalid_input', '请填 workId 或者 scriptEpisodeId');
        const { scripts } = await call<WorkScripts>('GET', `/api/works/${workId}/scripts`);
        const episodes = scripts.flatMap((script) =>
          script.episodes.map(({ id, order, title, characters, breakdowns }) => ({
            script: script.name,
            scriptEpisodeId: id,
            order,
            title,
            length: characters,
            breakdowns: breakdowns.slice(0, 5).map((draft) => ({
              breakdownId: draft.id,
              by: draft.modelLabel,
              shots: draft.shots,
              mustFix: draft.blocking,
              episodeId: draft.episodeId,
            })),
          })),
        );
        const { items, next } = pageOf(episodes, from);
        return {
          text:
            episodes.length === 0
              ? '还没有剧本：用 add_script 存进来，或者请主人在网页上导入文件。'
              : '还没有拆分稿的，填 scriptEpisodeId 读原文再拆；有拆分稿的用 read_breakdown 看。',
          data: { total: episodes.length, episodes: items, next },
        };
      }
      const episode = await call<ScriptEpisode>('GET', `/api/script-episodes/${scriptEpisodeId}`);
      const paragraphs = episode.paragraphs.map((text, index) => ({ n: index + 1, text }));
      const { items, next } = pageOf(paragraphs, from);
      const known =
        from === 1
          ? await call<WorkSettings>('GET', `/api/works/${episode.work.id}/settings`)
          : null;
      return {
        text: next
          ? `还没有读完，接着用 from: ${next} 读。读完整集再开始拆。`
          : '读完了。拆好之后用 submit_breakdown 交；还没有读过怎样拆的，先用 rules: true 读一遍。',
        data: {
          title: episode.title,
          paragraphs: items,
          total: paragraphs.length,
          next,
          ...(known
            ? {
                knownCharacters: pageOf(
                  known.characters
                    .filter((one) => !one.disabledAt)
                    .map(({ name, aliases }) => ({ name, aliases })),
                  1,
                  1000,
                ).items,
                knownLocations: known.locations
                  .filter((one) => !one.disabledAt)
                  .map(({ name }) => name)
                  .slice(0, 40),
              }
            : {}),
        },
      };
    },
  }),

  writeTool({
    name: 'add_script',
    title: '存进一份剧本',
    description:
      '把主人给的剧本原文一字不改地存进作品。里面有“第 1 集”“第 2 集”这样的标题时会自动分集。Word 文件请主人在网页的剧本页导入。存进去之后不能改，也不能删。',
    input: z.strictObject({
      workId: z.uuid(),
      name: pastedScriptSchema.shape.name.describe('文件名或剧本的名字，没有就不填'),
      text: z.string().min(1).describe('完整的原文，不要删改、不要概括'),
    }),
    run: async ({ call }, { workId, name, text }) => {
      const script = await call<Script>('POST', `/api/works/${workId}/scripts`, {
        requestId: crypto.randomUUID(),
        name,
        text,
      });
      const episodes = script.episodes.map(({ id, order, title, characters }) => ({
        scriptEpisodeId: id,
        order,
        title,
        length: characters,
      }));
      const [first] = episodes;
      return {
        text: '存好了。下一步用 read_script 读原文，拆好之后用 submit_breakdown 交。',
        data: { scriptId: script.id, episodes: pageOf(episodes, 1).items, total: episodes.length },
        activity: {
          workId,
          summary: `存进一份剧本${name ? `“${name}”` : ''}，${episodes.length} 集`,
          ...(first
            ? { target: { page: 'script', workId, scriptEpisodeId: first.scriptEpisodeId } }
            : {}),
        },
      };
    },
  }),

  writeTool({
    name: 'submit_breakdown',
    title: '交拆好的剧本',
    description:
      '把一集剧本拆成场和镜头之后交上来。程序逐字核对：引用的台词要在那一段里找得到，原文的每一段都要有去处。对不上的会列出来，这时什么都没有保存，改好再交。很长的一集分几次交：前几次填 more: true，之后的填 mode: append；只改几场时用 mode: replace，不用整集重写。',
    input: z.strictObject({
      scriptEpisodeId: z.uuid(),
      mode: z
        .enum(['start', 'append', 'replace'])
        .default('start')
        .describe(
          'start：从头交；append：接在上次交的后面；replace：用 scenes 换掉上次交的第 replaceFrom 到 replaceTo 场，别的字段填了才换',
        ),
      replaceFrom: z.int().positive().optional(),
      replaceTo: z.int().positive().optional(),
      more: z.boolean().default(false).describe('后面还有，先不核对'),
      characters: z.array(z.unknown()).optional(),
      props: z.array(z.unknown()).optional(),
      scenes: z.array(z.unknown()).default([]),
      withoutShot: z.array(z.unknown()).optional(),
      notDialogue: z.array(z.unknown()).optional(),
      acceptProblems: z
        .boolean()
        .default(false)
        .describe('改过还是对不上，而你确定原文就是这样时才填 true。问题会留着给主人看'),
    }),
    shown: Object.fromEntries(
      Object.entries(agentAnswerShape).map(([field, schema]) => [field, describeInput(schema)]),
    ),
    run: async ({ call, staged }, { scriptEpisodeId, more, acceptProblems, ...part }) => {
      const answer = stage(staged, scriptEpisodeId, part);
      if (more) {
        return {
          text: `先放着，现在有 ${answer.scenes.length} 场。接着用 mode: append 交后面的，最后一次不填 more。`,
          activity: null,
        };
      }
      const draft = await call<Breakdown>(
        'POST',
        `/api/script-episodes/${scriptEpisodeId}/agent-breakdowns`,
        { requestId: crypto.randomUUID(), answer, acceptProblems },
      );
      const { scenes } = draft.content;
      const shots = shotsOf(draft.content).length;
      const mustFix = draft.issues.filter((issue) => issue.blocking).length;
      return {
        text: `存好了，${scenes.length} 场、${shots} 个镜头，一共大约 ${secondsIn(draft)} 秒。${
          draft.issues.length > 0
            ? `还有 ${draft.issues.length} 处要看一下，其中 ${mustFix} 处不处理就不能确认。能从上下文确定的用 edit_breakdown 处理，拿不准的问主人。`
            : '没有要处理的问题。'
        }下一步请主人看一遍，他说可以之后用 confirm_breakdown 确认。`,
        data: { breakdownId: draft.id, version: draft.version, ...issuePage(draft, 1) },
        activity: {
          workId: draft.work.id,
          summary: `拆好了剧本“${draft.scriptEpisode.title || draft.scriptEpisode.scriptName}”：${scenes.length} 场、${shots} 个镜头`,
          target: { page: 'script', workId: draft.work.id, scriptEpisodeId },
        },
      };
    },
  }),

  readTool({
    name: 'read_breakdown',
    title: '看拆分稿',
    description:
      '看一份拆分稿。part 填 issues 看还要处理的问题和每个问题的办法（默认）；shots 看每一场和每个镜头；characters 看角色和地点。改之前要先读，拿到 version。',
    input: z.strictObject({
      breakdownId: z.uuid(),
      part: z.enum(['issues', 'shots', 'characters']).default('issues'),
      from: fromSchema,
    }),
    run: async ({ call }, { breakdownId, part, from }) => {
      const draft = await call<Breakdown>('GET', `/api/breakdowns/${breakdownId}`);
      const { content, version, confirmed } = draft;
      const base = {
        workId: draft.work.id,
        scriptEpisodeId: draft.scriptEpisode.id,
        version,
        scenes: content.scenes.length,
        shots: shotsOf(content).length,
        seconds: secondsIn(draft),
        confirmedAsEpisodeId: confirmed?.episodeId ?? null,
      };
      if (part === 'characters') {
        const { items, next } = pageOf(
          content.characters.map(({ id, name, aliases }) => ({
            characterId: id,
            name,
            aliases: aliases.map((alias) =>
              alias.confirmed ? alias.name : `${alias.name}（待确认）`,
            ),
          })),
          from,
          DATA_MAX_LENGTH - 1500,
        );
        const locations = [...new Set(content.scenes.map(({ location }) => location))];
        return {
          text: '要改的用 edit_breakdown。',
          data: { ...base, characters: items, next, locations: locations.slice(0, 60) },
        };
      }
      if (part === 'shots') {
        const { items, next } = pageOf(describeShots(draft), from);
        return {
          text: next ? `后面还有，接着用 from: ${next} 读。` : '就这些。要改的用 edit_breakdown。',
          data: { ...base, items, next },
        };
      }
      const text = confirmed
        ? '已经确认，不能再改。改镜头要到建好的那一集里改。'
        : draft.issues.length === 0
          ? '没有要处理的问题。主人看过、说可以之后，用 confirm_breakdown 确认。'
          : 'mustFix 的处理完才能确认。选一个办法时，用 edit_breakdown 的 resolve 填 key 和 option；拿不准的问主人。';
      return { text, data: { ...base, title: content.title, ...issuePage(draft, from) } };
    },
  }),

  writeTool({
    name: 'edit_breakdown',
    title: '改拆分稿',
    description: `改一份还没有确认的拆分稿。可以用 resolve 照问题里给的办法处理，也可以用 operations 直接改，一次最多 50 处，按先后执行，有一处不行就全部不改。编号用 read_breakdown 读到的，after 填 null 是放到最前。operations 里每一项是 {"type": …, 其余字段}：
edit_title title；
add_scene after location；edit_scene sceneId changes{location,time,setting}；split_scene shotId（从它起另成一场）；merge_scene sceneId（和下一场合并）；move_scene sceneId after；remove_scene sceneId；rename_location from to；
add_shot sceneId after paragraphs[]；edit_shot shotId changes{durationMs,size,cameraMove,action,cast[角色编号]}；split_shot shotId paragraph at（在这一段的第几个字拆开）；merge_shot shotId（和下一个合并）；move_shot shotId sceneId after；remove_shot shotId；
place_paragraphs paragraphs[] shotId；unplace_paragraph paragraph shotId；skip_paragraphs paragraphs[] skipped；
add_line shotId paragraph start end characterId；edit_line lineId changes{characterId,tone,offscreen}；move_line lineId shotId；remove_line lineId；
add_character name；rename_character characterId name；choose_look characterId lookId；merge_characters from into；add_alias characterId alias；separate_alias characterId alias；remove_character characterId；
edit_props props[]；dismiss key（看过，不用处理）。`,
    input: z.strictObject({
      breakdownId: z.uuid(),
      version: versionSchema,
      resolve: z
        .array(z.strictObject({ key: z.string(), option: z.int().positive() }))
        .max(50)
        .default([])
        .describe('照问题里给的办法处理：key 是问题的，option 是第几个办法'),
      operations: z.array(z.unknown()).max(50).default([]),
    }),
    destructive: true,
    run: async ({ call }, { breakdownId, version, resolve, operations }) => {
      const before = await call<Breakdown>('GET', `/api/breakdowns/${breakdownId}`);
      const all = [
        ...resolve.flatMap((choice) => operationsOf(before, choice)),
        ...operations.map(parseOperation),
      ];
      if (all.length === 0) {
        throw new ApiError(400, 'invalid_input', 'resolve 和 operations 至少填一个');
      }
      const after = await call<Breakdown>('PATCH', `/api/breakdowns/${breakdownId}`, {
        version,
        saveId: crypto.randomUUID(),
        operations: all,
      });
      const mustFix = after.issues.filter((issue) => issue.blocking).length;
      return {
        text:
          after.issues.length === 0
            ? '改好了，没有要处理的问题了。主人说可以之后，用 confirm_breakdown 确认。'
            : `改好了，还有 ${after.issues.length} 处要看，其中 ${mustFix} 处必须处理。`,
        data: { breakdownId, version: after.version, ...issuePage(after, 1) },
        activity: {
          workId: after.work.id,
          summary: `改了拆分稿“${after.content.title || after.scriptEpisode.scriptName}”：${describeOperations(all)}`,
          target: {
            page: 'script',
            workId: after.work.id,
            scriptEpisodeId: after.scriptEpisode.id,
          },
          undo: [{ kind: 'revert', breakdownId, version: after.version, to: before.version }],
        },
      };
    },
  }),

  writeTool({
    name: 'confirm_breakdown',
    title: '确认剧本',
    description:
      '主人看过拆分稿、说可以之后才能调用。建成正式的一集：场、镜头、台词，还有里面新的角色和地点。确认之后拆分稿不能再改，要改就到镜头里改。',
    input: z.strictObject({
      breakdownId: z.uuid(),
      version: versionSchema,
      again: z
        .boolean()
        .default(false)
        .describe('这一集剧本已经建过一集，主人仍然要再多建一集时才填 true'),
    }),
    needsQuote: true,
    run: async ({ call }, { breakdownId, version, again }) => {
      const draft = await call<Breakdown>('GET', `/api/breakdowns/${breakdownId}`);
      if (draft.confirmed) {
        throw new ApiError(409, 'already_confirmed', '这份拆分稿已经确认过了，那一集已经在作品里');
      }
      const { added, ...episode } = await call<ConfirmedEpisode>(
        'POST',
        `/api/breakdowns/${breakdownId}/confirm`,
        {
          requestId: crypto.randomUUID(),
          version,
          again,
        },
      );
      const settings = await call<WorkSettings>('GET', `/api/works/${draft.work.id}/settings`);
      const shots = episode.scenes.flatMap((scene) => scene.shots);
      const characters = settings.characters.filter(({ id }) => added.characters.includes(id));
      const locations = settings.locations.filter(({ id }) => added.locations.includes(id));
      return {
        text: `建好了第 ${episode.order} 集。${
          characters.length + locations.length > 0
            ? '下一步给新的角色和地点写描述：外貌写进 save_character，地点写进 save_location，写完请主人看。'
            : '用到的角色和地点以前都有了：用 read_settings 看描述和图写全了没有，缺的补上。'
        }`,
        data: {
          episodeId: episode.id,
          scenes: episode.scenes.length,
          shots: shots.length,
          newCharacters: characters.slice(0, 40).map(({ id, name, looks }) => ({
            characterId: id,
            name,
            lookId: looks[0]?.id,
          })),
          newLocations: locations.slice(0, 40).map(({ id, name }) => ({ locationId: id, name })),
        },
        activity: {
          workId: episode.work.id,
          episodeId: episode.id,
          summary: `确认了剧本，建好第 ${episode.order} 集：${episode.scenes.length} 场、${shots.length} 个镜头`,
          target: { page: 'episode', episodeId: episode.id },
          undo: undoConfirm(episode.id, added),
        },
      };
    },
  }),
];

/** 删掉新的一集、没有动过的新角色、造型和地点，并去掉加进已有角色的别名。倒着执行，所以集写在最后。 */
function undoConfirm(episodeId: string, added: ConfirmAdded): UndoDraft[] {
  const created = (what: 'characters' | 'looks' | 'locations') =>
    added[what].map((id): UndoDraft => ({ kind: 'create_if_untouched', what, id }));
  return [
    ...added.aliases.map((one): UndoDraft => ({ kind: 'aliases', ...one })),
    ...created('characters'),
    ...created('looks'),
    ...created('locations'),
    { kind: 'create', what: 'episodes', id: episodeId },
  ];
}

// ---- 分几次交 ----

/** 已经交上来、还没有核对的。只留在内存里，studio 重启之后要从头交。 */
export interface StagedAnswer {
  scriptEpisodeId: string;
  answer: Answer;
}
interface Answer {
  characters: unknown[];
  props: unknown[];
  scenes: unknown[];
  withoutShot: unknown[];
  notDialogue: unknown[];
}
type AnswerPart = {
  mode: 'start' | 'append' | 'replace';
  replaceFrom?: number | undefined;
  replaceTo?: number | undefined;
  scenes: unknown[];
} & { [Field in Exclude<keyof Answer, 'scenes'>]?: unknown[] | undefined };

function stage(staged: ToolContext['staged'], scriptEpisodeId: string, part: AnswerPart): Answer {
  const { mode, scenes } = part;
  const lists = ['characters', 'props', 'withoutShot', 'notDialogue'] as const;
  let answer: Answer;
  if (mode === 'start') {
    answer = { scenes, characters: [], props: [], withoutShot: [], notDialogue: [] };
    for (const field of lists) answer[field] = part[field] ?? [];
  } else {
    const last = staged.current;
    if (last?.scriptEpisodeId !== scriptEpisodeId) {
      const message = '这一集前面交的已经不在了，可能 studio 重新启动过。请用 mode: start 从头交';
      throw new ApiError(409, 'not_ready', message);
    }
    answer = { ...last.answer };
    if (mode === 'append') {
      answer.scenes = [...answer.scenes, ...scenes];
      for (const field of lists) answer[field] = [...answer[field], ...(part[field] ?? [])];
    } else {
      for (const field of lists) answer[field] = part[field] ?? answer[field];
      const { replaceFrom: from, replaceTo: to = from } = part;
      if (from !== undefined && to !== undefined) {
        if (to < from || to > answer.scenes.length) {
          const message = `上次一共交了 ${answer.scenes.length} 场，没有第 ${from} 到 ${to} 场`;
          throw new ApiError(400, 'invalid_input', message);
        }
        answer.scenes = answer.scenes.toSpliced(from - 1, to - from + 1, ...scenes);
      } else if (scenes.length > 0) {
        throw new ApiError(400, 'invalid_input', '换掉几场时，要填 replaceFrom 和 replaceTo');
      }
    }
  }
  staged.current = { scriptEpisodeId, answer };
  return answer;
}

const secondsIn = ({ content }: Breakdown) =>
  Math.round(shotsOf(content).reduce((sum, { durationMs }) => sum + durationMs, 0) / 1000);

// ---- 问题和办法 ----

function describeIssue(issue: BreakdownIssue) {
  return {
    key: issue.key,
    mustFix: issue.blocking,
    problem: cut(`${issue.title}。${issue.detail}`, 400),
    paragraphs: issue.paragraphs.slice(0, 20),
    ...(issue.shotIds.length > 0 ? { shotIds: issue.shotIds.slice(0, 20) } : {}),
    options: issue.options.map((option, index) => ({
      option: index + 1,
      do: 'operations' in option ? option.label : `${option.label}（要自己写 operations）`,
    })),
  };
}

function issuePage({ issues }: Breakdown, from: number) {
  const { items, next } = pageOf(issues.map(describeIssue), from, DATA_MAX_LENGTH - 500);
  return { issues: items, totalIssues: issues.length, next };
}

function operationsOf(
  { issues }: Breakdown,
  { key, option }: { key: string; option: number },
): BreakdownOperation[] {
  const issue = issues.find((one) => one.key === key);
  if (!issue) throw new ApiError(400, 'invalid_input', `没有 ${key} 这个问题，可能已经处理过了`);
  const chosen = issue.options[option - 1];
  if (!chosen) throw new ApiError(400, 'invalid_input', `${key} 没有第 ${option} 个办法`);
  if ('operations' in chosen) return chosen.operations;
  const message = `${key} 的“${chosen.label}”要自己写 operations，编号是 ${chosen.edit.id}`;
  throw new ApiError(400, 'invalid_input', message);
}

function parseOperation(value: unknown, index: number): BreakdownOperation {
  const parsed = breakdownOperationSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new ApiError(400, 'invalid_input', describeProblems(parsed.error, `operations[${index}]`));
}

/** 一场一项、一个镜头一项，按先后，这样很长的一场也能分几次读。 */
function describeShots({ content, paragraphs }: Breakdown) {
  const source = readSource(paragraphs);
  const names = new Map(content.characters.map(({ id, name }) => [id, name]));
  return content.scenes.flatMap(({ id, location, time, setting, shots }) => [
    { sceneId: id, location, time, setting },
    ...shots.map((shot) => ({
      shotId: shot.id,
      seconds: shot.durationMs / 1000,
      size: shot.size,
      cameraMove: shot.cameraMove,
      action: shot.action,
      paragraphs: shot.paragraphs,
      cast: shot.cast.map((one) => names.get(one) ?? one),
      lines: shot.lines.map((line) => ({
        lineId: line.id,
        speaker: line.characterId && (names.get(line.characterId) ?? line.characterId),
        text: lineText(source, line),
        tone: line.tone,
        offscreen: line.offscreen,
      })),
    })),
  ]);
}
