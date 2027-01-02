import { AsyncLocalStorage } from 'node:async_hooks';
import { findVideoModel } from '@green-fruit/models';
import type { CurrentUser } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.ts';

/** 返回为什么不能这样写，可以就返回 null。 */
type Guard = (body: Record<string, unknown>) => string | null;
const ANY: Guard = () => null;

/** 预算上限只有主人能定；真实的视频模型以后每一次生成都要花钱，或者占着主人的机器，也只有主人能选。 */
const noMoney: Guard = ({ budgetLimitCents, videoModel, fillsSound }) => {
  if (budgetLimitCents !== undefined) {
    return '预算上限只能由主人在网页的作品设置里填，请用 show_owner 带主人去填';
  }
  if (fillsSound === true) {
    return '“拍好自动补现场声”会一直用主人自己的机器，只能由主人在网页的作品设置里打开。要补一次，用 generate 的 sound';
  }
  if (videoModel === undefined) return null;
  const model = findVideoModel(String(videoModel));
  if (model?.simulated) return null;
  const why = model?.free ? '要用主人自己的机器' : '会花钱';
  return `真实的视频模型${why}，作品默认用哪个只能由主人在网页的作品设置里选。只这一次要用，可以在 generate 里填 videoModel${model?.free ? '，不收费' : '，等他批准'}`;
};

/** 平台要求标明是 AI 生成的，要不要去掉由主人自己担着。 */
const keepsLabel: Guard = ({ labeled }) =>
  labeled === false ? '“AI 生成”的标识只能由主人在成片页关掉' : null;

/**
 * agent 能用的接口，全部列在这里，没有列的一律拒绝。加一条之前先想清楚：它会不会花钱，会不会碰到密钥、供应商的
 * 地址、预算、额度、成员，会不会把“状态不明”算成没有扣费。有一样就不能加。
 */
export const AGENT_ROUTES: ReadonlyMap<string, Guard> = new Map([
  ['GET /api/home', ANY],
  ['GET /api/works', ANY],
  ['POST /api/works', noMoney],
  ['GET /api/works/:id', ANY],
  ['PATCH /api/works/:id', noMoney],
  ['GET /api/works/:id/summary', ANY],
  // 归档和取回来随时能反过来做，要主人说过，由 save_work 检查。删除只有网页有。
  ['GET /api/works/archived', ANY],
  ['POST /api/works/archive', ANY],
  ['POST /api/works/restore', ANY],

  ['GET /api/works/:id/scripts', ANY],
  ['POST /api/works/:id/scripts', ANY],
  ['GET /api/script-episodes/:id', ANY],
  ['POST /api/script-episodes/:id/agent-breakdowns', ANY],
  ['GET /api/breakdowns/:id', ANY],
  ['PATCH /api/breakdowns/:id', ANY],
  ['POST /api/breakdowns/:id/confirm', ANY],

  ['GET /api/voices', ANY],
  ['GET /api/works/:id/settings', ANY],
  ['POST /api/works/:id/characters', ANY],
  ['GET /api/characters/:id', ANY],
  ['PATCH /api/characters/:id', ANY],
  ['POST /api/characters/:id/looks', ANY],
  ['GET /api/looks/:id', ANY],
  ['PATCH /api/looks/:id', ANY],
  ['POST /api/works/:id/locations', ANY],
  ['GET /api/locations/:id', ANY],
  ['PATCH /api/locations/:id', ANY],

  ['GET /api/looks/:id/image-generation', ANY],
  ['GET /api/locations/:id/image-generation', ANY],
  ['POST /api/looks/:id/generated-images', ANY],
  ['POST /api/locations/:id/generated-images', ANY],
  ['POST /api/looks/:id/chosen-images', ANY],
  ['POST /api/locations/:id/chosen-images', ANY],
  ['POST /api/looks/:id/approvals', ANY],
  ['POST /api/locations/:id/approvals', ANY],
  ['GET /api/looks/:id/contact-sheet', ANY],
  ['GET /api/locations/:id/contact-sheet', ANY],

  ['POST /api/works/:id/episodes', ANY],
  ['GET /api/episodes/:id', ANY],
  ['PATCH /api/episodes/:id', ANY],
  ['GET /api/episodes/:id/progress', ANY],
  ['POST /api/episodes/:id/scenes', ANY],
  ['PATCH /api/scenes/:id', ANY],
  ['POST /api/scenes/:id/move', ANY],
  ['POST /api/scenes/:id/shots', ANY],
  ['GET /api/shots/:id', ANY],
  ['PATCH /api/shots/:id', ANY],
  ['POST /api/shots/:id/move', ANY],
  ['GET /api/shots/:id/jobs', ANY],
  ['GET /api/shots/:id/contact-sheet', ANY],
  ['PATCH /api/segments/:id', ANY],
  ['GET /api/segments/:id/preview', ANY],
  // 不花钱。代码在隔离的解释器里跑，见 ADR 0028。
  ['GET /api/segments/:id/previz', ANY],
  ['POST /api/segments/:id/previz', ANY],
  ['POST /api/segments/:id/previz/choice', ANY],
  ['POST /api/segments/:id/previz/seen', ANY],
  ['GET /api/previzes/:id/contact-sheet', ANY],
  // 分好之后会从模拟变成真的花钱的，接口里再拦。
  ['POST /api/segments/regroup/preview', ANY],
  ['POST /api/segments/regroup', ANY],

  // 提交的都经过 submitJobs，收费的没有主人批准在那里拒绝；收费的任务也不能由它取消，见 requireApproved。
  ['POST /api/batches/quote', ANY],
  ['POST /api/batches', ANY],
  // 标准音只能看：做一段、听过定稿都由主人在网页上做，agent 听不到声音。
  ['GET /api/characters/:id/reference-voice', ANY],
  ['POST /api/sounds/quote', ANY],
  ['POST /api/sounds', ANY],
  ['GET /api/batches/:id', ANY],
  ['POST /api/batches/:id/cancel', ANY],
  ['GET /api/works/:id/jobs', ANY],
  ['GET /api/jobs/:id', ANY],
  ['POST /api/jobs/:id/cancel', ANY],

  // 收费的只能提，由主人在网页上批准。批准和不批准的接口只有网页有，这一份里没有登记。
  ['POST /api/approvals', ANY],
  ['GET /api/approvals', ANY],
  ['GET /api/approvals/:id', ANY],
  ['POST /api/approvals/:id/withdraw', ANY],
  ['GET /api/works/:id/held-jobs', ANY],
  // 只看还剩多少。给、改和收回的接口只有网页有。
  ['GET /api/works/:id/allowance', ANY],

  ['POST /api/segments/:id/selection', ANY],
  ['POST /api/lines/:id/selection', ANY],
  ['POST /api/jobs/:id/accept-changes', ANY],

  // 视频只能来自插件读的那一个文件，见 tools/videos.ts。不花钱，只是多一个候选。
  ['POST /api/shots/:id/videos', ANY],
  // 出歌和配乐经过 submitJobs，收费的在那里拒绝；选用、对歌词要主人说过，由工具查。
  ['GET /api/works/:id/music', ANY],
  ['POST /api/works/:id/music/pieces', ANY],
  ['POST /api/works/:id/music/choices', ANY],
  ['POST /api/musics/:id/parts', ANY],
  // MV 照歌切和用哪首歌，都不花钱。换歌要主人说过，由工具查。
  ['GET /api/episodes/:id/song-cut', ANY],
  ['POST /api/episodes/:id/song-cut', ANY],
  ['POST /api/episodes/:id/song', ANY],

  // 音乐只能来自插件读的那一个文件，见 tools/final.ts。导出不花钱。删除音乐，取消、删掉和下载导出的，都由主人在网页上做。
  ['POST /api/works/:id/musics', ANY],
  ['GET /api/episodes/:id/final', ANY],
  ['PATCH /api/episodes/:id/final-cut', keepsLabel],
  ['GET /api/episodes/:id/exports', ANY],
  ['POST /api/episodes/:id/exports', ANY],
]);

/** 主人点“改回去”时，程序替他调用的接口。也是只能用列出来的。 */
export const UNDO_ROUTES: ReadonlyMap<string, Guard> = new Map([
  ['PATCH /api/works/:id', noMoney],
  ['POST /api/works/archive', ANY],
  ['POST /api/works/restore', ANY],
  ['GET /api/characters/:id', ANY],
  ['GET /api/breakdowns/:id', ANY],
  ['POST /api/breakdowns/:id/revert', ANY],
  ...['characters', 'looks', 'locations', 'episodes', 'scenes', 'shots'].flatMap((table) => [
    [`PATCH /api/${table}/:id`, ANY] as const,
    [`DELETE /api/${table}/:id`, ANY] as const,
  ]),
  ['PATCH /api/segments/:id', ANY],
  ['POST /api/segments/:id/previz/choice', ANY],
  ['PATCH /api/episodes/:id/final-cut', ANY],
  ['GET /api/episodes/:id/song-cut', ANY],
  ['POST /api/episodes/:id/song-cut', ANY],
  ['POST /api/episodes/:id/song', ANY],
  ['GET /api/shots/:id/jobs', ANY],
  ['POST /api/scenes/:id/move', ANY],
  ['POST /api/shots/:id/move', ANY],
  ['POST /api/segments/regroup', ANY],
  ['POST /api/segments/:id/selection', ANY],
  ['POST /api/lines/:id/selection', ANY],
]);

/**
 * 主人批准之后，程序照着那一份调用的接口。每一次发什么在提出来时就由服务器写定，agent 改不了；用的就是主人自己点
 * 付费按钮时的那几个接口，核对报价、预算和防重复都在里面。
 */
export const APPROVAL_ROUTES: ReadonlyMap<string, Guard> = new Map([
  ['POST /api/batches', ANY],
  ['POST /api/sounds', ANY],
  ['POST /api/looks/:id/generated-images', ANY],
  ['POST /api/locations/:id/generated-images', ANY],
  ['POST /api/jobs/:id/cancel', ANY],
  ['POST /api/works/:id/held-jobs/confirm', ANY],
]);
const ROUTES_OF = { agent: AGENT_ROUTES, undo: UNDO_ROUTES, approval: APPROVAL_ROUTES };

/** 这一次是谁在调用。agent 用主人的账号写，但记着是哪一步。 */
export type Caller =
  | {
      kind: 'agent';
      user: CurrentUser;
      activityId: string;
      client: string;
      /** 主人让它停下时就响，要算很久的靠它马上停。只读的不管。 */
      signal?: AbortSignal;
    }
  /** 主人点了“改回去”。 */
  | { kind: 'undo'; user: CurrentUser }
  /** 主人批准了一份，照着它提交。user 是批准的人。 */
  | {
      kind: 'approval';
      user: CurrentUser;
      approvalId: string;
      activityId: string;
      client: string;
    };

declare module 'fastify' {
  interface FastifyInstance {
    /** 登记了哪些接口。只有 agent 用的那一份有，测试拿它逐条核对名单。 */
    registeredRoutes: ReadonlySet<string>;
  }
  interface FastifyRequest {
    /** 是 agent 的哪一步，照着主人批准的哪一份。主人自己的请求为 null。 */
    agent: { activityId: string; client: string; approvalId: string | null } | null;
    /** agent 的这一步要停下时就响。 */
    stopSignal?: AbortSignal | undefined;
  }
}

const callers = new AsyncLocalStorage<Caller>();
/** 里面的请求都算是这个人发的。 */
export const callAs = <T>(caller: Caller, action: () => Promise<T>): Promise<T> =>
  // inject 要等到有人等它才真的发出，所以在里面就等，不能把它带到外面去。
  callers.run(caller, async () => await action());

/** 记下之后登记的每一条接口，测试照着它逐条检查，新加的不会漏掉。 */
export function noteRoutes(app: FastifyInstance) {
  const registered = new Set<string>();
  app.addHook('onRoute', ({ method, url }) => {
    for (const one of [method].flat()) registered.add(`${one} ${url}`);
  });
  app.decorate('registeredRoutes', registered);
}

/**
 * 只在进程里面用的那一份接口的检查。它不监听任何地址，是谁由调用它的程序写明，请求里写什么都改不了；没有写明的、
 * 没有列出来的，一律拒绝。
 */
export function addAgentGate(app: FastifyInstance) {
  noteRoutes(app);
  app.decorateRequest('user', null);
  app.decorateRequest('agent', null);
  app.decorateRequest('stopSignal', undefined);
  app.addHook('preHandler', async (request) => {
    const caller = callers.getStore();
    const route = `${request.method} ${request.routeOptions.url}`;
    const guard = caller && ROUTES_OF[caller.kind].get(route);
    if (!guard) {
      throw new ApiError(403, 'forbidden', '这件事 agent 不能做，请主人在网页上做');
    }
    const problem = guard((request.body ?? {}) as Record<string, unknown>);
    if (problem) throw new ApiError(403, 'forbidden', problem);
    request.user = caller.user;
    if (caller.kind !== 'undo') {
      const { activityId, client } = caller;
      const approvalId = caller.kind === 'approval' ? caller.approvalId : null;
      request.agent = { activityId, client, approvalId };
      if (caller.kind === 'agent') request.stopSignal = caller.signal;
    }
  });
}
