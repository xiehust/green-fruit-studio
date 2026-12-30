import type { Database } from '@green-fruit/db';
import type { CurrentUser } from '@green-fruit/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Kysely, sql } from 'kysely';
import { readOwner } from './accounts.ts';
import { noteRoutes } from './agent/gate.ts';
import { ApiError } from './errors.ts';
import { isFromOwnPage, whyNotLocal } from './own-page.ts';

/**
 * 不登录就能访问的路由，全部列在这里。其余一律要求登录；设成不用登录时，见 own-page.ts。
 * 界面文件里没有任何数据，数据都要通过登录后的接口读取。
 */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  'GET /api/health', // 健康检查，只返回是否可用
  'POST /api/session', // 登录
  'GET /*', // 界面的静态文件，登录页也在其中
]);

/** 登录一次保持这么久，到时必须重新登录，即使一直在用。 */
export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

declare module 'fastify' {
  interface FastifyRequest {
    /** 当前登录的人。公开路由上为 null，其他地方用 currentUser() 读取。 */
    user: CurrentUser | null;
    /** 这一次登录的编号。不用登录时，所有的网页都算同一次。 */
    sessionId: string;
  }
  interface FastifyContextConfig {
    /** 只有管理员能访问。不写就是登录的人都能访问。 */
    adminOnly?: boolean;
  }
  interface Session {
    userId?: string;
    signedInAt?: number;
  }
}

export function currentUser(request: FastifyRequest): CurrentUser {
  if (!request.user) throw new Error('这个路由没有经过登录检查');
  return request.user;
}

export function addAccessControl(
  app: FastifyInstance,
  { db, appOrigin, needsSignIn }: AccessOptions,
): Access {
  noteRoutes(app);
  app.decorateRequest('user', null);
  app.decorateRequest('sessionId', '');
  app.decorateRequest('agent', null);

  app.addHook('onRequest', async (request) => {
    const problem = needsSignIn ? null : whyNotLocal(request);
    if (problem) {
      throw new ApiError(403, 'bad_origin', `${problem}。请在这台电脑的浏览器里打开 ${appOrigin}`);
    }
    // 跨站请求防护：浏览器发出的写请求一定带 Origin，对不上或没有都拒绝。登录也包括在内。
    if (!SAFE_METHODS.has(request.method) && !isFromOwnPage(request.headers, appOrigin)) {
      throw new ApiError(
        403,
        'bad_origin',
        `打开的地址不对，没有执行。请改用 ${appOrigin} 打开 studio`,
      );
    }

    if (PUBLIC_ROUTES.has(`${request.method} ${request.routeOptions.url}`)) return;

    if (needsSignIn) {
      request.user = await findSignedInUser(db, request);
      if (!request.user) throw new ApiError(401, 'not_signed_in', '请先登录');
      request.sessionId = request.session.sessionId;
    } else {
      request.user = await readOwner(db);
      request.sessionId = EVERYONE;
    }
    if (request.routeOptions.config.adminOnly && request.user.role !== 'admin') {
      throw new ApiError(403, 'forbidden', '只有管理员可以这样做');
    }
  });

  return {
    readSignedIn: needsSignIn
      ? (sessionIds) => readSignedIn(db, sessionIds)
      : async (sessionIds) => {
          const owner = await readOwner(db);
          return new Map(sessionIds.map((id) => [id, owner]));
        },
  };
}

/** 不用登录时，所有网页共用的那个编号。 */
const EVERYONE = 'no-sign-in';

interface AccessOptions {
  db: Kysely<Database>;
  appOrigin: string;
  needsSignIn: boolean;
}
export interface Access {
  /**
   * 一直开着的连接只在打开时经过检查，之后靠它再查。返回还有效的登录和是谁，规则和打开时一样：退出了、太久没有
   * 操作、登录满了时间和账号停用了的，都不在里面。
   */
  readSignedIn(sessionIds: string[]): Promise<Map<string, CurrentUser>>;
}

/** 每次请求都查账号，所以停用和角色变化立即生效。 */
async function findSignedInUser(db: Kysely<Database>, request: FastifyRequest) {
  const { userId, signedInAt } = request.session;
  if (!userId || !signedInAt || Date.now() - signedInAt > SESSION_MAX_AGE_MS) return null;
  const user = await db
    .selectFrom('users')
    .select(['id', 'username', 'role'])
    .where('id', '=', userId)
    .where('disabled_at', 'is', null)
    .executeTakeFirst();
  return user ?? null;
}

async function readSignedIn(
  db: Kysely<Database>,
  sessionIds: string[],
): Promise<Map<string, CurrentUser>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('sessions')
    .innerJoin('users', 'users.id', 'sessions.user_id')
    .select(['sessions.id as session_id', 'sessions.data', 'users.id', 'username', 'role'])
    .where('sessions.id', 'in', sessionIds)
    .where('expires_at', '>', sql<Date>`now()`)
    .where('disabled_at', 'is', null)
    .execute();
  return new Map(
    rows.flatMap(({ session_id, data, ...user }) => {
      const signedInAt = Number(data.signedInAt);
      return Date.now() - signedInAt <= SESSION_MAX_AGE_MS ? [[session_id, user] as const] : [];
    }),
  );
}
