import { AsyncLocalStorage } from 'node:async_hooks';
import { findVideoModel } from '@green-fruit/models';
import type { CurrentUser } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.ts';

/** 返回为什么不能这样写，可以就返回 null。 */
type Guard = (body: Record<string, unknown>) => string | null;
const ANY: Guard = () => null;

/** 预算上限只有主人能定；真的视频模型会让以后每一次生成都花钱，也只有主人能选。 */
const noMoney: Guard = ({ budgetLimitCents, videoModel }) => {
  if (budgetLimitCents !== undefined) {
    return '预算上限只能由主人在网页的作品设置里填，请用 show_owner 带主人去填';
  }
  const isFree = videoModel === undefined || findVideoModel(String(videoModel))?.simulated === true;
  return isFree ? null : '真实的视频模型会花钱，只能由主人在网页的作品设置里选';
};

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

  ['GET /api/episodes/:id', ANY],
  ['GET /api/shots/:id', ANY],
]);

/** 主人点“改回去”时，程序替他调用的接口。也是只能用列出来的。 */
export const UNDO_ROUTES: ReadonlyMap<string, Guard> = new Map([
  ['GET /api/works/:id', ANY],
  ['GET /api/characters/:id', ANY],
  ['GET /api/looks/:id', ANY],
  ['GET /api/locations/:id', ANY],
  ['GET /api/breakdowns/:id', ANY],
  ['PATCH /api/works/:id', noMoney],
  ['POST /api/breakdowns/:id/revert', ANY],
  ['PATCH /api/characters/:id', ANY],
  ['PATCH /api/looks/:id', ANY],
  ['PATCH /api/locations/:id', ANY],
  ['DELETE /api/characters/:id', ANY],
  ['DELETE /api/looks/:id', ANY],
  ['DELETE /api/locations/:id', ANY],
  ['DELETE /api/episodes/:id', ANY],
  ['DELETE /api/scenes/:id', ANY],
  ['DELETE /api/shots/:id', ANY],
]);

/** 这一次是谁在调用。agent 用主人的账号写，但记着是哪一步。 */
export type Caller =
  | { kind: 'agent'; user: CurrentUser; activityId: string; client: string }
  /** 主人点了“改回去”。 */
  | { kind: 'undo'; user: CurrentUser };

declare module 'fastify' {
  interface FastifyInstance {
    /** 登记了哪些接口。只有 agent 用的那一份有，测试拿它逐条核对名单。 */
    registeredRoutes: ReadonlySet<string>;
  }
  interface FastifyRequest {
    /** 是 agent 的哪一步。主人自己的请求为 null。 */
    agent: { activityId: string; client: string } | null;
  }
}

const callers = new AsyncLocalStorage<Caller>();
/** 里面的请求都算是这个人发的。 */
export const callAs = <T>(caller: Caller, action: () => Promise<T>): Promise<T> =>
  // inject 要等到有人等它才真的发出，所以在里面就等，不能把它带到外面去。
  callers.run(caller, async () => await action());

/**
 * 只在进程里面用的那一份接口的检查。它不监听任何地址，是谁由调用它的程序写明，请求里写什么都改不了；没有写明的、
 * 没有列出来的，一律拒绝。
 */
export function addAgentGate(app: FastifyInstance) {
  const registered = new Set<string>();
  app.addHook('onRoute', ({ method, url }) => {
    for (const one of [method].flat()) registered.add(`${one} ${url}`);
  });
  app.decorate('registeredRoutes', registered);
  app.decorateRequest('user', null);
  app.decorateRequest('agent', null);
  app.addHook('preHandler', async (request) => {
    const caller = callers.getStore();
    const routes = caller?.kind === 'undo' ? UNDO_ROUTES : AGENT_ROUTES;
    const guard = routes.get(`${request.method} ${request.routeOptions.url}`);
    if (!caller || !guard) {
      throw new ApiError(403, 'forbidden', '这件事 agent 不能做，请主人在网页上做');
    }
    const problem = guard((request.body ?? {}) as Record<string, unknown>);
    if (problem) throw new ApiError(403, 'forbidden', problem);
    request.user = caller.user;
    if (caller.kind === 'agent') {
      request.agent = { activityId: caller.activityId, client: caller.client };
    }
  });
}
