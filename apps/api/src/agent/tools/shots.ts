import { findAbsent } from '@green-fruit/models';
import {
  type ActivityChange,
  AUTO_LINE,
  CAMERA_MOVE_LABELS,
  describeDelivery,
  ENGLISH_SOURCE_LABELS,
  type EnglishSource,
  type EnglishTone,
  type Episode,
  type EpisodeProgress,
  englishSourceOf,
  moveSounds,
  type OpeningPreview,
  type Regrouped,
  type RegroupPreview,
  type Scene,
  type SegmentPreview,
  SHOT_SIZE_LABELS,
  SHOT_STAGE_LABELS,
  SHOT_TEXT_LABELS,
  type Shot,
  type ShotEnglish,
  type ShotJobs,
  SPEECH_PAUSE_MAX_MS,
  SPEECH_PAUSE_MS,
  sceneLabel,
  shotChangesSchema,
  staleSources,
  type WorkSettings,
} from '@green-fruit/shared';
import { z } from 'zod';
import { numbered } from '../../candidate-numbers.ts';
import { ApiError } from '../../errors.ts';
import { withoutOpeningAdvice } from '../../quotes.ts';
import type { Call } from '../call.ts';
import { readSpokenLines, type UndoDraft } from '../undo.ts';
import { lineDeliveryInputSchema, toLineDelivery } from './delivery.ts';
import { edit } from './edit.ts';
import { startsFromOpening } from './pictures.ts';
import {
  cut,
  describeChanges,
  fromSchema,
  pageOf,
  readTool,
  type Tool,
  writeTool,
} from './tool.ts';

const SHOT_LABELS = {
  ...SHOT_TEXT_LABELS,
  durationMs: '时长（毫秒）',
  size: '景别',
  cameraMove: '运镜',
  english: '英文的拍摄说明',
};
const fields = shotChangesSchema.shape;

const versionSchema = z.int().positive();
const afterSchema = z.uuid().nullable().describe('放在哪一个后面，null 是最前面');
const actionSchema = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('add_episode'), workId: z.uuid(), title: z.string().default('') }),
  z.strictObject({
    do: z.literal('edit_episode'),
    episodeId: z.uuid(),
    version: versionSchema,
    title: z.string(),
  }),
  z.strictObject({
    do: z.literal('add_scene'),
    episodeId: z.uuid(),
    locationId: z.uuid(),
    time: z.string().default(''),
    after: afterSchema.optional(),
  }),
  z.strictObject({
    do: z.literal('edit_scene'),
    episodeId: z.uuid(),
    sceneId: z.uuid(),
    version: versionSchema,
    locationId: z.uuid().optional(),
    time: z.string().optional(),
  }),
  z.strictObject({
    do: z.literal('move_scene'),
    episodeId: z.uuid(),
    sceneId: z.uuid(),
    after: afterSchema,
  }),
  z.strictObject({
    do: z.literal('add_shot'),
    sceneId: z.uuid(),
    after: afterSchema.optional(),
  }),
  z.strictObject({ do: z.literal('move_shot'), shotId: z.uuid(), after: afterSchema }),
  z.strictObject({ do: z.literal('merge'), shotIds: z.array(z.uuid()).min(2).max(20) }),
  z.strictObject({ do: z.literal('split'), shotId: z.uuid() }),
]);
type Action = z.infer<typeof actionSchema>;

/** 记录里最多列这么多句。 */
const CHANGES_SHOWN = 40;

/** 选好的开场图：第几张，这一次是不是从它开始，舞台后来变了什么。 */
const describeOpening = ({ number, isUsed, changes, plate }: OpeningPreview) => ({
  ...{ number, isUsed },
  ...(isUsed ? { withPlate: plate.isSent } : {}),
  ...(changes.length > 0 ? { changedSince: changes } : {}),
});

export const shotTools: Tool[] = [
  readTool({
    name: 'read_episode',
    title: '看一集',
    description:
      '按先后列出一集的场和镜头：编号、动作、出场的人、做到哪一步、为什么还不能生成。主人说的“镜头 3”是 number，调用别的工具要用 shotId。',
    input: z.strictObject({
      episodeId: z.uuid(),
      withLines: z.boolean().default(false).describe('改成只列台词：谁说、原文、语气、现在怎么念'),
      from: fromSchema,
    }),
    run: async ({ call }, { episodeId, withLines, from }) => {
      const episode = await call<Episode>('GET', `/api/episodes/${episodeId}`);
      if (withLines) return listLines(call, episode, from);
      const progress = await call<EpisodeProgress>('GET', `/api/episodes/${episodeId}/progress`);
      const stages = new Map(progress.shots.map((shot) => [shot.shotId, shot]));
      const shots = episode.scenes.flatMap((scene) => scene.shots);
      const mates = Map.groupBy(shots, (shot) => shot.segmentId);
      const all = episode.scenes.flatMap((scene, index) => [
        {
          sceneId: scene.id,
          version: scene.version,
          scene: sceneLabel(index + 1, scene.location.name, scene.time),
          locationId: scene.locationId,
        },
        ...scene.shots.map((shot) => {
          const stage = stages.get(shot.id);
          const together = mates.get(shot.segmentId) ?? [];
          return {
            shotId: shot.id,
            number: shot.number,
            seconds: shot.durationMs / 1000,
            size: shot.size && SHOT_SIZE_LABELS[shot.size],
            action: cut(shot.action, 80),
            cast: shot.cast,
            lines: shot.lineCount,
            state: stage ? SHOT_STAGE_LABELS[stage.stage] : '',
            ...(stage && stage.reasons.length > 0
              ? { why: stage.reasons.slice(0, 3).map((reason) => cut(reason, 80)) }
              : {}),
            candidates: stage?.candidates ?? 0,
            ...(together.length > 1 ? { mergedWith: together.map(({ number }) => number) } : {}),
          };
        }),
      ]);
      const { items, next } = pageOf(all, from);
      const count = (stage: string) => progress.shots.filter((one) => one.stage === stage).length;
      return {
        text: [
          next && `后面还有，接着用 from: ${next} 读。`,
          progress.budgetLimitCents === null &&
            '还没有预算上限，不能生成：用 show_owner 带主人去作品设置填。',
          count('to_select') > 0 &&
            `${count('to_select')} 个镜头有候选等着选：用 view_candidates 看，推荐一个，主人同意之后用 choose_candidate。`,
          shots.length > 0 &&
            progress.shots.every((shot) => shot.hasSelection) &&
            '每个镜头都选用了，接着用 read_final 做成片。',
          '看一个镜头用 read_shot，生成之前先用 quote 报价。',
        ]
          .filter(Boolean)
          .join(''),
        data: {
          workId: episode.work.id,
          episodeId,
          title: episode.title,
          version: episode.version,
          shots: shots.length,
          selected: progress.shots.filter((shot) => shot.hasSelection).length,
          items,
          next,
        },
      };
    },
  }),

  readTool({
    name: 'read_shot',
    title: '看一个镜头',
    description:
      '看一个镜头的全部内容和 version、每句台词的配音、有哪些候选和它们过期没有、现在会发出去的提示词，不能生成的原因 problems，和生成之前要留意的 notes。改镜头和选候选之前先读。',
    input: z.strictObject({ shotId: z.uuid() }),
    run: async ({ call }, { shotId }) => {
      const shot = await call<Shot>('GET', `/api/shots/${shotId}`);
      const jobs = await call<ShotJobs>('GET', `/api/shots/${shotId}/jobs`);
      const preview = await call<SegmentPreview>('GET', `/api/segments/${shot.segment.id}/preview`);
      const names = await readNames(call, shot.work.id);
      const speech = new Map(jobs.lines.map((line) => [line.lineId, line]));
      const notes = [
        ...(preview.opening?.isUsed ? [startsFromOpening(String(shot.number))] : []),
        ...withoutOpeningAdvice(preview.notes).map((note) => cut(note, 200)),
      ];
      return {
        text:
          preview.problems.length > 0
            ? '还不能生成，见 problems。改镜头用 edit_shot，补角色和地点用 save_character、save_location，定稿用 approve_reference。'
            : jobs.candidates.length > 0
              ? '用 view_candidates 看候选的画面，再推荐给主人。要改内容用 edit_shot。'
              : '可以生成了，先用 quote 报价。要改内容用 edit_shot。',
        data: {
          shotId,
          number: shot.number,
          workId: shot.work.id,
          episodeId: shot.episode.id,
          scene: shot.scene.label,
          version: shot.version,
          seconds: shot.durationMs / 1000,
          size: shot.size,
          cameraMove: shot.cameraMove,
          ...Object.fromEntries(
            Object.keys(SHOT_TEXT_LABELS).map((field) => [field, shot[field as 'action']]),
          ),
          ...(shot.english || preview.readsEnglish
            ? { english: shot.english && withoutSource(shot.english) }
            : {}),
          ...(shot.english && staleOf(shot).length > 0
            ? { englishStale: `写好之后改过${staleOf(shot).join('、')}，要重写 english` }
            : {}),
          ...(preview.readsEnglish && hasUnknownCamera(shot)
            ? { englishCheck: '以前写的：size 和 cameraMove 现在不会再加，看看 english 里写了没有' }
            : {}),
          cast: shot.cast.map((member) => ({
            ...member,
            name: names.get(member.characterId),
            look: names.get(member.lookId),
          })),
          lines: shot.lines.map(({ id, characterId, text, tone, offscreen, pauseMs, delivery }) => {
            const own = speech.get(id);
            return {
              lineId: id,
              characterId,
              speaker: names.get(characterId),
              text,
              tone,
              offscreen,
              pause: pauseMs / 1000,
              delivery: describeDelivery(delivery, text) || '自动',
              speech: preview.speaking?.isUsed
                ? '照标准音说，不用配音'
                : own?.pending
                  ? '正在生成'
                  : own?.take
                    ? '有配音'
                    : (own?.problem ?? '还没有配音'),
              takes: numbered(own?.takes ?? [])
                .slice(0, 4)
                .toReversed()
                .map(([number, take]) => ({
                  number,
                  jobId: take.jobId,
                  voice: take.voice,
                  inUse: take.jobId === own?.currentId,
                  expired: take.expired,
                })),
            };
          }),
          segment: {
            segmentId: shot.segment.id,
            version: shot.segment.version,
            blocking: shot.segment.blocking,
            shots: shot.segment.shots.map(({ number }) => number),
          },
          candidates: numbered(jobs.candidates)
            .slice(0, 8)
            .toReversed()
            .map(([number, candidate]) => ({
              number,
              jobId: candidate.jobId,
              model: candidate.modelLabel,
              simulated: candidate.simulated,
              selected: candidate.jobId === jobs.selection?.jobId,
              ...(candidate.soundNotes.length > 0 ? { sound: candidate.soundNotes } : {}),
              ...(candidate.expired
                ? { expiredBecause: candidate.changes.slice(0, 4).map(({ what }) => cut(what, 80)) }
                : {}),
            })),
          moreCandidates: Math.max(0, jobs.candidates.length - 8),
          ...(preview.opening ? { opening: describeOpening(preview.opening) } : {}),
          problems: preview.problems.map((problem) => cut(problem, 200)),
          ...(notes.length > 0 ? { notes: notes.slice(0, 6) } : {}),
          videoModel: preview.modelLabel,
          prompt: preview.request && cut(preview.request.prompt, 1500),
        },
      };
    },
  }),

  writeTool({
    name: 'edit_shot',
    title: '改一个镜头',
    description: `改画面、出场的人、台词和站位，只填要改的，没有填的不变。动作写看得见的，用角色的称呼。改台词的字、加台词要主人说过，并填 owner_words；已经有配音的台词不能去掉，请主人在网页上删。运镜里 pan、tilt 是原地摇，truck、pedestal 是整个平移、升降，arc 是环绕。`,
    input: z.strictObject({
      shotId: z.uuid(),
      version: versionSchema.optional().describe('read_shot 读到的，改下面这些时必填'),
      durationMs: fields.durationMs,
      size: fields.size,
      cameraMove: fields.cameraMove,
      action: fields.action,
      cameraPosition: fields.cameraPosition,
      lens: fields.lens,
      composition: fields.composition,
      eyeline: fields.eyeline,
      focus: fields.focus,
      english: z
        .strictObject({
          text: z.string().optional(),
          sound: z.string(),
          tones: z
            .array(z.strictObject({ lineId: z.uuid(), tone: z.string().min(1) }))
            .min(1)
            .optional(),
        })
        .nullable()
        .optional()
        .describe(
          '给自部署 H3 看的英文，先写好中文再写。text 写全动作（几秒做什么，从这个镜头开头算）、站位、光线、景别和镜头怎样动（写了就只照它，size 和 cameraMove 不再加），sound 写要有的声音，tones 写每句的语气，照标准音拍、重说台词时用；只写这两样就不填 text。提到的人要在 cast 里，或者这个镜头有他的画外音；只有称呼能用中文，不要引号和对白。整段没有台词、每个镜头都有，才拍得出声音；中文改了要重写',
        ),
      cast: fields.cast.describe('完整的一份'),
      lines: z
        .array(
          z.strictObject({
            lineId: z.uuid().optional().describe('新加的不填'),
            characterId: z.uuid(),
            text: z.string(),
            tone: z.string().default(''),
            offscreen: z.boolean().default(false),
            pause: z
              .number()
              .min(0)
              .max(SPEECH_PAUSE_MAX_MS / 1000)
              .optional()
              .describe('说之前停几秒，一位小数。平常 0.3，要等一拍的写长一点。不填的不变'),
          }),
        )
        .optional()
        .describe('完整的一份，按说话的先后'),
      blocking: z
        .strictObject({ version: versionSchema.describe('segment 里的 version'), text: z.string() })
        .optional()
        .describe('这一段开头谁在左、谁在右、朝向和间距'),
    }),
    destructive: true,
    run: async ({ call, quote }, { shotId, version, blocking, lines, english, ...rest }) => {
      const before = await call<Shot>('GET', `/api/shots/${shotId}`);
      const newLines = lines?.map(({ lineId = crypto.randomUUID(), pause, ...line }) => {
        const old = before.lines.find(({ id }) => id === lineId);
        const { delivery } = old ?? { delivery: AUTO_LINE };
        const sounds = moveSounds(old?.text ?? '', line.text, delivery.sounds);
        return {
          id: lineId,
          ...line,
          pauseMs:
            pause === undefined ? (old?.pauseMs ?? SPEECH_PAUSE_MS) : Math.round(pause * 10) * 100,
          delivery: { ...delivery, sounds },
        };
      });
      if (newLines) await requireLineRules(call, before, newLines, quote);
      // 照改好之后的中文记下，这一次一起改的动作和站位也算在里面。
      const source = englishSourceOf(
        { ...before, ...defined(rest) },
        { time: before.scene.time, blocking: blocking?.text ?? before.segment.blocking },
      );
      const content = {
        ...rest,
        english: english && withSource(english, before, source),
        lines: newLines,
      };
      const hasOther =
        blocking !== undefined ||
        newLines !== undefined ||
        Object.values(rest).some((value) => value !== undefined);
      /** 有台词的镜头，只改了要有的声音和语气。 */
      const onlyHeard =
        english != null && english.text === undefined && !hasOther && before.lines.length > 0;
      const readExpired = async () =>
        (await call<ShotJobs>('GET', `/api/shots/${shotId}/jobs`)).candidates.flatMap(
          ({ jobId, expired }) => (expired ? [jobId] : []),
        );
      const expiredBefore = onlyHeard ? await readExpired() : [];
      const undo: UndoDraft[] = [];
      const settings = await readSettings(call, before.work.id);
      const names = namesIn(settings);
      let changes: ReturnType<typeof describeChanges> = [];
      if (Object.values(content).some((value) => value !== undefined)) {
        const edited = await edit<Shot>(call, 'shots', shotId, version, content);
        undo.push(edited.undo);
        changes = describeChanges(
          { ...SHOT_LABELS, cast: '出场', lines: '台词' },
          toWords(edited.before, names),
          toWords(edited.after, names),
        );
      }
      if (blocking) {
        const { segment } = before;
        const saveId = crypto.randomUUID();
        await call('PATCH', `/api/segments/${segment.id}`, {
          version: blocking.version,
          saveId,
          blocking: blocking.text,
        });
        undo.push({
          kind: 'edit',
          what: 'segments',
          id: segment.id,
          saveId,
          before: { blocking: segment.blocking },
          beforeSaveId: segment.saveId,
        });
        changes.push(
          ...describeChanges(
            { blocking: '开场站位' },
            { blocking: segment.blocking },
            { blocking: blocking.text },
          ),
        );
      }
      if (undo.length === 0) throw new ApiError(400, 'invalid_input', '没有要修改的内容');
      const after = await call<Shot>('GET', `/api/shots/${shotId}`);
      // 名字是作品里的，只放进 data。
      const notInCast =
        english || rest.cast || newLines
          ? findAbsent(after.english?.text ?? '', {
              cast: after.cast.map(({ characterId }) => characterId),
              lines: after.lines,
              names: settings.characters.flatMap(({ id, name, aliases }) =>
                [name, ...aliases].map((one) => ({ name: one, characterId: id, current: true })),
              ),
            })
          : [];
      // 锁着配音拍的用不上写的声音和语气；照标准音直接拍的用得上。
      const isExpired =
        onlyHeard && (await readExpired()).some((jobId) => !expiredBefore.includes(jobId));
      return {
        text: [
          '改好了。',
          notInCast.length > 0 &&
            'english 提到了没有在这个镜头出场的角色，见 notInCast：在画面里的，先加进 cast；不在画面里的，改写成不提名字，不要加进 cast。',
          staleOf(after).length > 0 &&
            '英文的拍摄说明和现在的中文对不上了，不会拿去拍，要重写 english。',
          onlyHeard && !isExpired
            ? '只改了声音和语气，拍好的视频没有因此过期。要补声音，用 quote 的 sound 看。'
            : onlyHeard
              ? '照标准音拍的，声音和语气是拍的时候用的，改了之后拍好的可能过期。只想换语气，不用重拍画面：请主人在候选里点“没影响，继续用”，再用 generate 的 sound: revoice_all 重说。'
              : '原来的候选可能过期了，用 read_shot 看；要重新生成先用 quote 报价。',
        ]
          .filter(Boolean)
          .join(''),
        data: {
          ...{ shotId, version: after.version, segmentVersion: after.segment.version },
          ...(notInCast.length > 0 ? { notInCast } : {}),
        },
        activity: {
          workId: after.work.id,
          episodeId: after.episode.id,
          summary: `改了镜头 ${after.number} 的${[...new Set(changes.map(({ label }) => label.replace('（毫秒）', '')))].join('、') || '内容'}`,
          target: { page: 'shot', shotId },
          changes,
          undo,
        },
      };
    },
  }),

  writeTool({
    name: 'set_delivery',
    title: '定台词怎么念',
    description:
      '一次给很多句台词定怎么念，只影响真的配音。speed 语速、volume 音量是平常的几倍，pitch 音高是高低几档。写到的每一句整份换掉，没有填的是自动。先用 read_episode 的 withLines 读。',
    input: z.strictObject({ lines: z.array(lineDeliveryInputSchema).min(1).max(150) }),
    destructive: true,
    run: async ({ call }, { lines }) => {
      const undo: UndoDraft[] = [];
      const changes: ActivityChange[] = [];
      let shot: Shot | undefined;
      for (const [shotId, own] of Map.groupBy(lines, (line) => line.shotId)) {
        const before = await call<Shot>('GET', `/api/shots/${shotId}`);
        const wanted = new Map(own.map((line) => [line.lineId, line]));
        const next = before.lines.map((line) => {
          const input = wanted.get(line.id);
          wanted.delete(line.id);
          return input ? { ...line, delivery: toLineDelivery(line.text, input) } : line;
        });
        if (wanted.size > 0) {
          const missing = [...wanted.keys()].join('、');
          throw new ApiError(404, 'not_found', `镜头 ${before.number} 里没有这句台词：${missing}`);
        }
        const edited = await edit<Shot>(call, 'shots', shotId, before.version, { lines: next });
        undo.push(edited.undo);
        shot ??= edited.after;
        for (const [index, { text, delivery }] of edited.after.lines.entries()) {
          const old = describeDelivery(before.lines[index]?.delivery ?? AUTO_LINE, text) || '自动';
          const now = describeDelivery(delivery, text) || '自动';
          if (old === now) continue;
          const label = `镜头 ${before.number}“${cut(text, 20)}”怎么念`;
          changes.push({ label, before: old, after: now });
        }
      }
      return {
        text: '定好了。只重配这几句：quote 填这一集，speech: true、video: false、remakeExpired: true，把句数和金额告诉主人。用模拟声音的和主人自己录的不受影响。',
        data: { lines: lines.length, changed: changes.length },
        activity: {
          workId: shot?.work.id ?? null,
          episodeId: shot?.episode.id ?? null,
          summary: `定了 ${lines.length} 句台词怎么念`,
          ...(shot ? { target: { page: 'shot', shotId: shot.id } } : {}),
          changes: changes.slice(0, CHANGES_SHOWN),
          undo,
        },
      };
    },
  }),

  writeTool({
    name: 'arrange_shots',
    title: '加、挪、合、拆',
    description: `一次可以做几件，按先后执行，一起成功或者一起不做。actions 里每一项是 {"do": …, 其余字段}：
add_episode workId title；edit_episode episodeId version title；
add_scene episodeId locationId time after；edit_scene episodeId sceneId version locationId time；move_scene episodeId sceneId after；
add_shot sceneId after（新的是空的，再用 edit_shot 填）；move_shot shotId after（只能在同一场里挪）；
merge shotIds（挨着的几个镜头合成一段，一起生成，更便宜、更连贯，但一处不满意要整段重做）；split shotId（把它所在的一段拆开）。
after 是放在哪一个后面，null 是最前面，不写就加在最后。不能删除，要删请主人在网页上删。`,
    input: z.strictObject({ actions: z.array(z.unknown()).min(1).max(20) }),
    destructive: true,
    run: async ({ call }, { actions }) => {
      const parsed = actions.map((action, index): Action => {
        const result = actionSchema.safeParse(action);
        if (result.success) return result.data;
        throw new ApiError(400, 'invalid_input', describeActionProblem(result.error, index));
      });
      const done: Done[] = [];
      for (const action of parsed) done.push(await perform(call, action));
      const [first] = done;
      return {
        text: `做好了。${done.flatMap(({ notes = [] }) => notes).join('；')}`,
        data: { results: done.map(({ data }) => data) },
        activity: {
          workId: first?.workId ?? null,
          episodeId: done.find((one) => one.episodeId)?.episodeId ?? null,
          summary: [...new Set(done.map(({ summary }) => summary))].join('；'),
          ...(first?.episodeId ? { target: { page: 'episode', episodeId: first.episodeId } } : {}),
          undo: done.flatMap(({ undo }) => undo),
        },
      };
    },
  }),
];

/** 一集的全部台词，按先后，用来通着看怎么念。 */
async function listLines(call: Call, episode: Episode, from: number) {
  const names = await readNames(call, episode.work.id);
  const all = [];
  for (const { id, lineCount } of episode.scenes.flatMap(({ shots }) => shots)) {
    if (lineCount === 0) continue;
    const shot = await call<Shot>('GET', `/api/shots/${id}`);
    all.push({
      shotId: id,
      number: shot.number,
      action: cut(shot.action, 60),
      lines: shot.lines.map((line) => ({
        lineId: line.id,
        speaker: names.get(line.characterId),
        text: line.text,
        tone: line.tone,
        delivery: describeDelivery(line.delivery, line.text) || '自动',
      })),
    });
  }
  const { items, next } = pageOf(all, from);
  return {
    text: `${next ? `后面还有，接着用 from: ${next} 读。` : ''}通着看一遍再用 set_delivery 定怎么念。`,
    data: { workId: episode.work.id, episodeId: episode.id, items, next },
  };
}

const describeActionProblem = (error: z.ZodError, index: number) =>
  `actions[${index}]：${error.issues.map(({ path, message }) => [path.join('.'), message].filter(Boolean).join(' ')).join('；')}`;

const readSettings = (call: Call, workId: string) =>
  call<WorkSettings>('GET', `/api/works/${workId}/settings`);

/** 角色和造型的编号对应的名字。 */
export const readNames = async (call: Call, workId: string): Promise<Map<string, string>> =>
  namesIn(await readSettings(call, workId));

function namesIn({ characters, locations }: WorkSettings): Map<string, string> {
  return new Map([
    ...characters.flatMap((character) => [
      [character.id, character.name] as const,
      ...character.looks.map((look) => [look.id, look.name] as const),
    ]),
    ...locations.map((location) => [location.id, location.name] as const),
  ]);
}

/** 台词是主人的，字不能由 agent 自己改；录好的配音跟着台词走，删了接不回来。 */
async function requireLineRules(
  call: Call,
  before: Shot,
  lines: readonly { id: string; text: string }[],
  quote: string,
): Promise<void> {
  const removed = before.lines.filter(({ id }) => lines.every((line) => line.id !== id));
  if (removed.length > 0) {
    const spoken = await readSpokenLines(call, before.id);
    const recorded = removed.filter(({ id }) => spoken.includes(id));
    if (recorded.length > 0) {
      const which = recorded.map(({ text }) => `“${cut(text, 20)}”`).join('、');
      throw new ApiError(
        409,
        'in_use',
        `${which}已经有配音或者正在生成，删了就接不回来，请主人在网页上删`,
      );
    }
  }
  const rewritten = lines.some(
    ({ id, text }) => before.lines.find((line) => line.id === id)?.text !== text,
  );
  if ((rewritten || removed.length > 0) && quote === '') {
    const message = '改、加、去掉台词要主人说过才行。先问主人，再把他的原话填进 owner_words';
    throw new ApiError(400, 'invalid_input', message);
  }
}

/** 只改声音和语气的，原来写的英文和它照着的中文都不动；没有写语气的，留着原来的。 */
function withSource(
  {
    text,
    sound,
    tones,
  }: Pick<ShotEnglish, 'sound'> & { text?: string | undefined; tones?: EnglishTone[] | undefined },
  { english: old }: Shot,
  source: EnglishSource,
): ShotEnglish {
  const kept = tones ?? old?.tones;
  const rest = { sound, ...(kept ? { tones: kept } : {}) };
  return text === undefined && old?.text
    ? { text: old.text, ...rest, source: old.source }
    : { text: text ?? '', ...rest, source };
}
const withoutSource = ({ source: _, ...rest }: ShotEnglish) => rest;

/** 写好英文之后，中文又改了哪几样。没有写英文的为空。 */
const staleOf = (shot: Shot): string[] =>
  shot.english
    ? staleSources(
        shot.english,
        englishSourceOf(shot, { time: shot.scene.time, blocking: shot.segment.blocking }),
        { isFirst: shot.segment.shots[0]?.id === shot.id },
      ).map((field) => ENGLISH_SOURCE_LABELS[field])
    : [];
/** 早先写的英文没有记景别和运镜，这个镜头又选了：可能没有写进英文里。 */
const hasUnknownCamera = ({ english, size, cameraMove }: Shot): boolean =>
  english !== null &&
  english.text !== '' &&
  ((size !== null && english.source.size === undefined) ||
    (cameraMove !== null && english.source.cameraMove === undefined));

const defined = <T extends object>(given: T) =>
  Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)) as Partial<{
    [Key in keyof T]: Exclude<T[Key], undefined>;
  }>;

const toWords = (shot: Shot, names: Map<string, string>): Record<string, unknown> => ({
  ...shot,
  english:
    shot.english &&
    [
      shot.english.text || '（没有写画面）',
      `声音：${shot.english.sound || '（没有写）'}`,
      ...(shot.english.tones?.length ? [`写了 ${shot.english.tones.length} 句的语气`] : []),
    ].join('\n'),
  size: shot.size && SHOT_SIZE_LABELS[shot.size],
  cameraMove: shot.cameraMove && CAMERA_MOVE_LABELS[shot.cameraMove],
  cast: shot.cast.map(
    ({ characterId, lookId }) => `${names.get(characterId) ?? ''}·${names.get(lookId) ?? ''}`,
  ),
  lines: shot.lines
    .map(({ characterId, tone, text, offscreen, pauseMs, delivery }) => {
      const how = describeDelivery(delivery, text);
      const notes = [
        tone,
        offscreen && '画外音',
        pauseMs !== SPEECH_PAUSE_MS && `先停 ${pauseMs / 1000} 秒`,
        how && `念的时候${how}`,
      ]
        .filter(Boolean)
        .join('，');
      return `${names.get(characterId) ?? ''}${notes && `（${notes}）`}：${text}`;
    })
    .join('\n'),
});

// ---- 加、挪、合、拆 ----

interface Done {
  workId: string;
  episodeId: string | null;
  summary: string;
  data: object;
  notes?: string[];
  undo: UndoDraft[];
}

async function perform(call: Call, action: Action): Promise<Done> {
  const requestId = crypto.randomUUID();
  switch (action.do) {
    case 'add_episode': {
      const { workId, title } = action;
      const episode = await call<Episode>('POST', `/api/works/${workId}/episodes`, {
        requestId,
        title,
      });
      return {
        workId,
        episodeId: episode.id,
        summary: `加了第 ${episode.order} 集`,
        data: { episodeId: episode.id },
        undo: [{ kind: 'create', what: 'episodes', id: episode.id }],
      };
    }
    case 'edit_episode': {
      const { episodeId, version, title } = action;
      const { after, undo } = await edit<Episode>(call, 'episodes', episodeId, version, { title });
      return {
        workId: after.work.id,
        episodeId,
        summary: `把第 ${after.order} 集的标题改成“${title}”`,
        data: { episodeId, version: after.version },
        undo: [undo],
      };
    }
    case 'add_scene': {
      const { episodeId, locationId, time, after } = action;
      const episode = await call<Episode>('GET', `/api/episodes/${episodeId}`);
      const scene = await call<Scene>('POST', `/api/episodes/${episodeId}/scenes`, {
        requestId,
        locationId,
        time,
      });
      if (after !== undefined) await call('POST', `/api/scenes/${scene.id}/move`, { after });
      return {
        workId: episode.work.id,
        episodeId,
        summary: `在第 ${episode.order} 集加了一场“${scene.location.name}”`,
        data: { sceneId: scene.id, version: scene.version },
        undo: [{ kind: 'create', what: 'scenes', id: scene.id }],
      };
    }
    case 'edit_scene': {
      const { episodeId, sceneId, version, locationId, time } = action;
      const { episode, scene: before } = await findSceneIn(call, episodeId, sceneId);
      const saveId = crypto.randomUUID();
      const changes = {
        ...(locationId === undefined ? {} : { locationId }),
        ...(time === undefined ? {} : { time }),
      };
      const scene = await call<Scene>('PATCH', `/api/scenes/${sceneId}`, {
        version,
        saveId,
        ...changes,
      });
      const old = { locationId: before.locationId, time: before.time };
      return {
        workId: episode.work.id,
        episodeId: episode.id,
        summary: `改了场“${scene.location.name}”`,
        data: { sceneId, version: scene.version },
        undo: [
          {
            kind: 'edit',
            what: 'scenes',
            id: sceneId,
            saveId,
            before: Object.fromEntries(Object.entries(old).filter(([field]) => field in changes)),
            beforeSaveId: before.saveId,
          },
        ],
      };
    }
    case 'move_scene': {
      const { episodeId, sceneId, after } = action;
      const { episode } = await findSceneIn(call, episodeId, sceneId);
      const back = previousOf(episode.scenes, sceneId);
      await call('POST', `/api/scenes/${sceneId}/move`, { after });
      return {
        workId: episode.work.id,
        episodeId: episode.id,
        summary: '挪了一场的先后',
        data: { sceneId, after },
        undo: [{ kind: 'move', what: 'scenes', id: sceneId, after, back }],
      };
    }
    case 'add_shot': {
      const { sceneId, after } = action;
      const shot = await call<Shot>('POST', `/api/scenes/${sceneId}/shots`, { requestId });
      if (after !== undefined) await call('POST', `/api/shots/${shot.id}/move`, { after });
      return {
        workId: shot.work.id,
        episodeId: shot.episode.id,
        summary: `加了镜头 ${shot.number}`,
        data: { shotId: shot.id, number: shot.number, version: shot.version },
        undo: [{ kind: 'create', what: 'shots', id: shot.id }],
      };
    }
    case 'move_shot': {
      const { shotId, after } = action;
      const shot = await call<Shot>('GET', `/api/shots/${shotId}`);
      const { scene } = await findSceneIn(call, shot.episode.id, shot.scene.id);
      const back = previousOf(scene.shots, shotId);
      await call('POST', `/api/shots/${shotId}/move`, { after });
      return {
        workId: shot.work.id,
        episodeId: shot.episode.id,
        summary: `挪了镜头 ${shot.number} 的先后`,
        data: { shotId, after },
        undo: [{ kind: 'move', what: 'shots', id: shotId, after, back }],
      };
    }
    case 'merge':
    case 'split':
      return regroup(call, action);
  }
}

const previousOf = (list: readonly { id: string }[], id: string): string | null =>
  list[list.findIndex((one) => one.id === id) - 1]?.id ?? null;

/** 场没有单独读取的接口，从它所在的一集里找。 */
async function findSceneIn(
  call: Call,
  episodeId: string,
  sceneId: string,
): Promise<{ episode: Episode; scene: Scene }> {
  const episode = await call<Episode>('GET', `/api/episodes/${episodeId}`);
  const scene = episode.scenes.find((one) => one.id === sceneId);
  if (!scene) throw new ApiError(404, 'not_found', '这一集里没有这一场');
  return { episode, scene };
}

async function regroup(
  call: Call,
  action: Extract<Action, { do: 'merge' | 'split' }>,
): Promise<Done> {
  const wanted = action.do === 'merge' ? action.shotIds : [action.shotId];
  const shot = await call<Shot>('GET', `/api/shots/${wanted[0]}`);
  const { episode, scene } = await findSceneIn(call, shot.episode.id, shot.scene.id);
  if (wanted.some((id) => scene.shots.every((one) => one.id !== id))) {
    throw new ApiError(400, 'invalid_input', '只能合并同一场里的镜头');
  }
  const segments = [
    ...new Set(scene.shots.filter(({ id }) => wanted.includes(id)).map((one) => one.segmentId)),
  ];
  const before = segments.map((segment) =>
    scene.shots.filter(({ segmentId }) => segmentId === segment).map(({ id }) => id),
  );
  const groups = action.do === 'merge' ? [before.flat()] : before.flat().map((id) => [id]);
  const input = { segments, groups };
  const preview = await call<RegroupPreview>('POST', '/api/segments/regroup/preview', input);
  if (preview.problems.length > 0) {
    const reasons = preview.problems.map(({ text }) => text).join('；');
    throw new ApiError(409, 'not_ready', `不能这样分：${reasons}`);
  }
  const result = await call<Regrouped>('POST', '/api/segments/regroup', input);
  const numbers = scene.shots
    .filter(({ id }) => before.flat().includes(id))
    .map((one) => one.number);
  return {
    workId: episode.work.id,
    episodeId: episode.id,
    summary:
      action.do === 'merge'
        ? `把镜头 ${numbers.join('、')} 合成一段`
        : `把镜头 ${numbers.join('、')} 拆开`,
    data: { segments: result.segments.map(({ shots }) => shots.map(({ number }) => number)) },
    notes: [...preview.costs, ...preview.gains],
    undo: [{ kind: 'regroup', segments: result.segments.map(({ id }) => id), groups: before }],
  };
}
