import {
  type Allowance,
  type Archived,
  type ArchivedWorks,
  ASPECT_RATIOS,
  agentTargetSchema,
  describeRestored,
  describeUnsettled,
  type Home,
  type HomeTodo,
  isLongArchived,
  newWorkInputSchema,
  type Restored,
  type Shot,
  STYLE_TYPES,
  type Stage,
  spentCents,
  styleReminder,
  type Viewing,
  type Work,
  type WorkSummary,
} from '@green-fruit/shared';
import { z } from 'zod';
import { ApiError } from '../../errors.ts';
import type { Call } from '../call.ts';
import { edit } from './edit.ts';
import {
  cut,
  describeChanges,
  fromSchema,
  pageOf,
  readTool,
  type Tool,
  writeTool,
} from './tool.ts';

const TODO_TEXT: Record<Exclude<HomeTodo['kind'], 'job'>, string> = {
  approval: '你提的，等主人在网页上批准',
  breakdown_failed: '剧本没有拆成',
  breakdown: '拆分稿还没有确认',
  failed: '有镜头没有生成成功',
  to_select: '有镜头等着选用候选',
  expired: '有镜头的画面可能过期了',
  unapproved: '镜头用到的造型或地点还没有定稿',
  voices: '有说话的人还没有定稿的标准音，镜头拍不了，由主人在设定页上听过定稿',
};

const describeTodo = (todo: HomeTodo): string => {
  if (todo.kind !== 'job') return TODO_TEXT[todo.kind];
  const { simulated, free } = todo.job;
  if (simulated) return '模拟的生成任务停下来了，没有花钱，由主人在网页上处理';
  return free
    ? '用主人自己机器的生成任务停下来了，不收钱，由主人在网页上处理'
    : '生成任务停下来了，和钱有关，只能由主人在网页上处理';
};

const yuan = (cents: number) => `${(cents / 100).toFixed(2)} 元`;

const WORK_LABELS = {
  name: '名称',
  styleType: '画风类型',
  styleDescription: '画风描述',
};

const fields = newWorkInputSchema.shape;

const TARGETS =
  '打开哪里和要填的编号。work（workId）：作品设置，填预算；script（workId、scriptEpisodeId）：剧本页；settings（workId）：角色和地点；voices（workId）：定标准音；character、look、location（id）；episode（episodeId，可加 shotId）：画布；shot（shotId）：分镜页；previz（shotId）：它的白模；stage（id）：一场的舞台；final（episodeId）：成片页；jobs（workId）：生成记录；approval（id）：等他批准的一份';

/** 剧本页看的是哪一集剧本，只写在地址里。 */
function describeViewing(viewing: Viewing | null) {
  if (!viewing) return null;
  const scriptEpisodeId = /\/script\?episode=([\da-f-]{36})/.exec(viewing.path)?.[1];
  const sceneId = /^\/scenes\/([\da-f-]{36})\/stage/.exec(viewing.path)?.[1];
  return {
    ...viewing,
    ...(scriptEpisodeId ? { scriptEpisodeId } : {}),
    ...(sceneId ? { sceneId } : {}),
  };
}

export const workTools: Tool[] = [
  readTool({
    name: 'studio_status',
    title: '看现在的情况',
    description:
      '每次做事之前先调用。告诉你主人正在网页上看哪里（他说“这个镜头”“这一集”就是指它）、有什么等着处理、他刚把你做的哪几步改了回去、有没有让你停下。',
    input: z.strictObject({}),
    run: async ({ call, readViewing, recentlyUndone }) => {
      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
      const home = await call<Home>('GET', `/api/home?${new URLSearchParams({ monthStart })}`);
      const todos = home.todos.items.slice(0, 15).map((todo) => ({
        work: todo.work.name,
        workId: todo.work.id,
        what: describeTodo(todo),
        ...(todo.kind === 'approval' ? { approvalId: todo.approvalId } : {}),
        ...('breakdownId' in todo ? { breakdownId: todo.breakdownId } : {}),
        ...('scriptEpisode' in todo ? { scriptEpisodeId: todo.scriptEpisode.id } : {}),
        ...('episode' in todo ? { episodeId: todo.episode.id } : {}),
      }));
      const undone = await recentlyUndone();
      const next =
        home.works.length === 0
          ? `${home.archived > 0 ? '作品都归档了，用 list_works 看是哪几部' : '还没有作品'}。问主人想做什么，再用 save_work 新建一部。`
          : '用 list_works 找到要做的作品，或者直接用主人正在看的那一部，再用 read_work 看它做到哪里。';
      const back =
        undone.length > 0 ? '主人把你做的几步改了回去，见 undoneByOwner，不要照原样再做一次。' : '';
      return {
        text: `${back}${next}`,
        data: {
          ownerIsViewing: describeViewing(readViewing()),
          works: home.works.length,
          todos,
          moreTodos: Math.max(0, home.todos.total - todos.length),
          undoneByOwner: undone.map((summary) => cut(summary, 200)),
        },
      };
    },
  }),

  readTool({
    name: 'list_works',
    title: '列出作品',
    description: '列出全部作品，最近改过的在前。',
    input: z.strictObject({ from: fromSchema }),
    run: async ({ call }, { from }) => {
      const works = await call<Work[]>('GET', '/api/works');
      const { works: archived } = await call<ArchivedWorks>('GET', '/api/works/archived');
      const { items, next } = pageOf(
        works.map(({ id, name, updatedAt }) => ({ workId: id, name, updatedAt })),
        from,
      );
      return {
        text:
          works.length === 0
            ? `${archived.length > 0 ? '作品都归档了' : '还没有作品'}，要做新的就用 save_work 新建。`
            : '用 read_work 看其中一部的详细情况。',
        data: {
          total: works.length,
          works: items,
          next,
          ...(archived.length > 0
            ? {
                archived: pageOf(
                  archived.map(({ id, name }) => ({ workId: id, name })),
                  1,
                  2000,
                ).items,
              }
            : {}),
        },
      };
    },
  }),

  readTool({
    name: 'read_work',
    title: '看一部作品',
    description:
      '看一部作品的画风、预算、剧本每一集拆到哪一步、建好的集。改作品之前先读，拿到 version。',
    input: z.strictObject({ workId: z.uuid() }),
    run: async ({ call }, { workId }) => {
      const work = await call<Work>('GET', `/api/works/${workId}`);
      const summary = await call<WorkSummary>('GET', `/api/works/${workId}/summary`);
      const { allowance } = await call<{ allowance: Allowance | null }>(
        'GET',
        `/api/works/${workId}/allowance`,
      );
      const { limitCents, spending } = summary.budget;
      const steps = [
        ...summary.scripts.map(({ id, order, title, state, episodeId }) => ({
          scriptEpisodeId: id,
          order,
          title,
          state,
          episodeId,
        })),
      ];
      const noBudget =
        limitCents === null
          ? '还没有预算上限，不能生成画面；要填时用 show_owner 带主人去作品设置，你不能填。'
          : '';
      return {
        text: summary.archived
          ? describeArchived(summary.archived)
          : `${nextStepOf(summary)}${noBudget}`,
        data: {
          workId,
          ...(summary.archived ? { archivedAt: summary.archived.at } : {}),
          name: work.name,
          aspectRatio: work.aspectRatio,
          styleType: work.styleType,
          styleDescription: work.styleDescription,
          version: work.version,
          budget: {
            limit: limitCents === null ? null : yuan(limitCents),
            spent: yuan(spentCents(spending.real)),
          },
          // 以内的真实花费不用一份一份地问。
          allowance: allowance && {
            left: yuan(allowance.leftCents),
            total: yuan(allowance.limitCents),
            ownMachine: allowance.includesFree,
            until: allowance.expiresAt,
          },
          approvedReferences: summary.references,
          ...(summary.voices.missing > 0 ? { lackStandardVoice: summary.voices } : {}),
          scriptEpisodes: pageOf(steps, 1, 2500).items,
          moreScriptEpisodes: steps.length - pageOf(steps, 1, 2500).items.length,
          episodes: pageOf(
            summary.episodes.map(({ id, title }, index) => ({
              episodeId: id,
              order: index + 1,
              title,
            })),
            1,
            2000,
          ).items,
        },
      };
    },
  }),

  writeTool({
    name: 'save_work',
    title: '新建或修改作品',
    description:
      '不填 workId 是新建，先问清名称、横屏还是竖屏（建好后不能改）、二维、三维还是真人。填了是修改，version 用 read_work 读，只填要改的。预算上限和真实的视频模型只能由主人在网页上设。归档只填 archived。删除只能由主人在网页的“已归档”里做。',
    input: z.strictObject({
      workId: z.uuid().optional(),
      version: z.int().positive().optional().describe('修改时必填'),
      name: fields.name.optional(),
      aspectRatio: z.enum(ASPECT_RATIOS).optional().describe('新建时必填，9:16 是竖屏'),
      styleType: z.enum(STYLE_TYPES).optional().describe('新建时必填，anime 二维，anime_3d 三维'),
      styleDescription: fields.styleDescription
        .optional()
        .describe('整部作品统一的画风，例如“赛璐璐，夜景多”'),
      archived: z
        .boolean()
        .optional()
        .describe('true 归档，false 取回来；主人说过才行，必填 owner_words'),
    }),
    destructive: true,
    run: async ({ call, quote }, { workId, version, aspectRatio, archived, ...changes }) => {
      if (archived !== undefined) {
        if (!workId || aspectRatio || Object.values(changes).some((one) => one !== undefined)) {
          const message = '归档和取回来要单独做：只填 workId、archived 和 owner_words';
          throw new ApiError(400, 'invalid_input', message);
        }
        return changeArchived(call, { workId, archived, quote });
      }
      if (!workId) {
        const { name, styleType, styleDescription = '' } = changes;
        if (!name || !aspectRatio || !styleType) {
          throw new ApiError(400, 'invalid_input', '新建作品要有 name、aspectRatio 和 styleType');
        }
        const requestId = crypto.randomUUID();
        const body = { requestId, name, aspectRatio, styleType, styleDescription };
        const work = await call<Work>('POST', '/api/works', body);
        return {
          text: `建好了。${remind(work)}下一步用 add_script 存剧本，或者请主人在网页上导入文件。`,
          data: { workId: work.id, version: work.version },
          activity: {
            workId: work.id,
            summary: `新建了作品“${work.name}”`,
            target: { page: 'work', workId: work.id },
            changes: describeChanges(WORK_LABELS, null, { ...work }),
            undo: [{ kind: 'create', what: 'works', id: work.id }],
          },
        };
      }
      if (aspectRatio) throw new ApiError(400, 'invalid_input', '画幅建好之后不能改');
      const { before, after, undo } = await edit<Work>(call, 'works', workId, version, changes);
      return {
        text: `改好了。${remind(after)}`,
        data: { workId, version: after.version },
        activity: {
          workId,
          summary: `改了作品“${after.name}”的设置`,
          target: { page: 'work', workId },
          changes: describeChanges(WORK_LABELS, { ...before }, { ...after }),
          undo: [undo],
        },
      };
    },
  }),

  writeTool({
    name: 'show_owner',
    title: '带主人去看',
    description: '主人的网页上弹出一条“去看”，他点了才打开。要他看候选、填预算、在网页上确认时用。',
    input: z.strictObject({
      target: agentTargetSchema,
      message: z.string().trim().min(1).max(100).describe('一句话说明请主人看什么'),
    }),
    // 按页面分成十种写太长，这里合成一种，收的时候照样逐种核对。
    shown: {
      target: {
        type: 'object',
        description: TARGETS,
        properties: {
          page: { enum: agentTargetSchema.options.map(({ shape }) => shape.page.value) },
          ...Object.fromEntries(
            ['workId', 'scriptEpisodeId', 'episodeId', 'shotId', 'id'].map((field) => [
              field,
              { type: 'string' },
            ]),
          ),
        },
        required: ['page'],
      },
    },
    run: async ({ call }, { target, message }) => {
      const workId = await workOf(call, target);
      if (target.page === 'previz') {
        const { segment } = await call<Shot>('GET', `/api/shots/${target.shotId}`);
        await call('POST', `/api/segments/${segment.id}/previz/seen`);
      }
      return {
        text: '已经弹出来了。主人看过之后会告诉你，不用一直等。',
        activity: { workId, summary: message, target },
      };
    },
  }),
];

const remind = ({ styleType, styleDescription }: Work) => {
  const reminder = styleReminder(styleType, styleDescription);
  return reminder && `${reminder}：styleType 填 anime_3d。先问主人要哪一种。`;
};

/** 归档，或者取回来。都能改回去，但是会影响主人看到什么、还交不交，所以要他说过。 */
async function changeArchived(
  call: Call,
  { workId, archived, quote }: { workId: string; archived: boolean; quote: string },
) {
  if (!/[\p{L}\p{N}]/u.test(quote)) {
    const message = '归档和取回来要主人拍板。先问主人，再把他的原话填进 owner_words';
    throw new ApiError(400, 'invalid_input', message);
  }
  const { name, archivedAt } = await call<Work>('GET', `/api/works/${workId}`);
  if ((archivedAt !== null) === archived) {
    return { text: archived ? '本来就归档了。' : '本来就没有归档。', activity: null };
  }
  const body = { workIds: [workId] };
  const activity = {
    workId,
    summary: archived ? `归档了作品“${name}”` : `把作品“${name}”从归档里取回来了`,
    target: { page: 'work' as const, workId },
    undo: [{ kind: 'archive' as const, workId, archived: !archived }],
  };
  if (!archived) {
    const restored = await call<Restored>('POST', '/api/works/restore', body);
    return { text: ['取回来了', ...describeRestored(restored)].join('。'), activity };
  }
  const { works } = await call<{ works: { archived: Archived }[] }>(
    'POST',
    '/api/works/archive',
    body,
  );
  const left = works.flatMap((work) => describeUnsettled(work.archived.unsettled));
  const text = '归档好了，内容都在，只能看不能改。把下面的也告诉主人';
  return { text: left.length > 0 ? [text, ...left].join('。') : '归档好了。', activity };
}

/** 这个地方真的在，并且属于哪部作品。 */
async function workOf(
  call: Parameters<Tool['run']>[0]['call'],
  target: z.infer<typeof agentTargetSchema>,
): Promise<string> {
  if ('workId' in target) return (await call<Work>('GET', `/api/works/${target.workId}`)).id;
  if (target.page === 'stage') {
    return (await call<Stage>('GET', `/api/scenes/${target.id}/stage`)).workId;
  }
  const url =
    target.page === 'episode' || target.page === 'final'
      ? `/api/episodes/${target.episodeId}`
      : target.page === 'shot' || target.page === 'previz'
        ? `/api/shots/${target.shotId}`
        : `/api/${target.page}s/${target.id}`;
  // 角色、造型、地点和等批准的一份，返回的内容里都有属于哪部作品。
  return (await call<{ work: { id: string } }>('GET', url)).work.id;
}

/** 归档的作品还有什么没完，要照实告诉主人。只能看，由 service.ts 写在前面。 */
const describeArchived = ({ at, unsettled }: Archived): string =>
  describeUnsettled(unsettled, { isOld: isLongArchived(at, Date.now()) }).join('。');

function nextStepOf({ scripts, episodes }: WorkSummary): string {
  const draft = scripts.find(({ state }) => state === 'draft');
  if (draft)
    return '有一集拆好了还没有确认：用 read_script 找到它的拆分稿，再用 read_breakdown 看。';
  if (scripts.some(({ state }) => state === 'new' || state === 'failed')) {
    return '有剧本还没有拆：用 read_script 读原文，再用 submit_breakdown 交拆好的结果。';
  }
  if (scripts.length === 0 && episodes.length === 0) {
    return '还没有剧本：用 add_script 存进来，或者请主人在网页上导入文件。';
  }
  return '剧本都确认了：用 read_settings 看角色和地点写全了没有。';
}
