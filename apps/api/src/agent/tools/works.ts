import {
  type Allowance,
  ASPECT_RATIO_LABELS,
  ASPECT_RATIOS,
  agentTargetSchema,
  type Home,
  type HomeTodo,
  newWorkInputSchema,
  type Shot,
  STYLE_TYPE_LABELS,
  STYLE_TYPES,
  spentCents,
  type Viewing,
  type Work,
  type WorkSummary,
} from '@green-fruit/shared';
import { z } from 'zod';
import { ApiError } from '../../errors.ts';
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
  '打开哪里，page 和要填的编号。work（workId）：作品设置，填预算也在这里；script（workId、scriptEpisodeId）：剧本页；settings（workId）：全部角色和地点；character、look、location（id）：其中一个；episode（episodeId，可以加 shotId）：一集的画布；shot（shotId）：分镜页；previz（shotId）：它的白模；final（episodeId）：成片页，看和下载；jobs（workId）：生成记录；approval（id）：等他批准的一份';

/** 剧本页看的是哪一集剧本，只写在地址里。 */
function describeViewing(viewing: Viewing | null) {
  const scriptEpisodeId = viewing && /\/script\?episode=([\da-f-]{36})/.exec(viewing.path)?.[1];
  return scriptEpisodeId ? { ...viewing, scriptEpisodeId } : viewing;
}

export const workTools: Tool[] = [
  readTool({
    name: 'studio_status',
    title: '看现在的情况',
    description:
      '每次开始做事之前先调用。告诉你主人正在网页上看哪里（主人说“这个镜头”“这一集”时就是指它）、有什么等着处理、主人刚把你做的哪几步改了回去，以及有没有让你停下。',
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
          ? '还没有作品。问主人想做什么，再用 save_work 新建一部。'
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
      const { items, next } = pageOf(
        works.map(({ id, name, updatedAt }) => ({ workId: id, name, updatedAt })),
        from,
      );
      return {
        text:
          works.length === 0
            ? '还没有作品，用 save_work 新建。'
            : '用 read_work 看其中一部的详细情况。',
        data: { total: works.length, works: items, next },
      };
    },
  }),

  readTool({
    name: 'read_work',
    title: '看一部作品',
    description:
      '看一部作品的画风、预算、剧本里每一集拆到哪一步、已经建好的集。改作品之前也要先读，拿到 version。',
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
      const next = nextStepOf(summary);
      return {
        text: `${next}${limitCents === null ? '还没有预算上限，不能生成画面；要填时用 show_owner 带主人去作品设置，你不能填。' : ''}`,
        data: {
          workId,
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
      '不填 workId 是新建，要先问清楚名称、横屏还是竖屏（建好后不能改）、动漫还是真人。填了 workId 是修改，version 用 read_work 读到的，只填要改的。预算上限和真实的视频模型只能由主人在网页上设。',
    input: z.strictObject({
      workId: z.uuid().optional(),
      version: z.int().positive().optional().describe('修改时必填'),
      name: fields.name.optional(),
      aspectRatio: z
        .enum(ASPECT_RATIOS)
        .optional()
        .describe(
          `新建时必填：${Object.entries(ASPECT_RATIO_LABELS)
            .map(([value, label]) => `${value}（${label}）`)
            .join('、')}`,
        ),
      styleType: z
        .enum(STYLE_TYPES)
        .optional()
        .describe(
          `新建时必填：${Object.entries(STYLE_TYPE_LABELS)
            .map(([value, label]) => `${value}（${label}）`)
            .join('、')}`,
        ),
      styleDescription: fields.styleDescription
        .optional()
        .describe('整部作品统一的画风，例如“二维赛璐璐，线条干净，低饱和的夜景”'),
    }),
    destructive: true,
    run: async ({ call }, { workId, version, aspectRatio, ...changes }) => {
      if (!workId) {
        const { name, styleType, styleDescription = '' } = changes;
        if (!name || !aspectRatio || !styleType) {
          throw new ApiError(400, 'invalid_input', '新建作品要有 name、aspectRatio 和 styleType');
        }
        const requestId = crypto.randomUUID();
        const body = { requestId, name, aspectRatio, styleType, styleDescription };
        const work = await call<Work>('POST', '/api/works', body);
        return {
          text: '建好了。下一步用 add_script 存剧本，或者请主人在网页上导入文件。',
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
        text: '改好了。',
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
    description:
      '主人的网页上弹出一条“去看”，点了才会打开，不会替主人换页。要主人看候选、填预算、在网页上确认时用。',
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
        additionalProperties: false,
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

/** 这个地方真的在，并且属于哪部作品。 */
async function workOf(
  call: Parameters<Tool['run']>[0]['call'],
  target: z.infer<typeof agentTargetSchema>,
): Promise<string> {
  if ('workId' in target) return (await call<Work>('GET', `/api/works/${target.workId}`)).id;
  const url =
    target.page === 'episode' || target.page === 'final'
      ? `/api/episodes/${target.episodeId}`
      : target.page === 'shot' || target.page === 'previz'
        ? `/api/shots/${target.shotId}`
        : `/api/${target.page}s/${target.id}`;
  // 角色、造型、地点和等批准的一份，返回的内容里都有属于哪部作品。
  return (await call<{ work: { id: string } }>('GET', url)).work.id;
}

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
