import type { Database } from '@green-fruit/db';
import { type CurrentUser, type SignedIn, signInInputSchema } from '@green-fruit/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import type { Pool } from 'pg';
import { currentUser } from '../access.ts';
import type { AppConfig } from '../config.ts';
import { ApiError } from '../errors.ts';
import { checkPassword } from '../passwords.ts';
import { createProxyCheck } from '../proxy.ts';
import { createSignInLimit } from '../sign-in-limit.ts';

export function sessionRoutes(
  app: FastifyInstance,
  {
    db,
    pool,
    config: { appOrigin, needsSignIn },
  }: { db: Kysely<Database>; pool: Pool; config: AppConfig },
) {
  app.get(
    '/api/session',
    async (request): Promise<SignedIn> => ({ ...currentUser(request), needsSignIn }),
  );
  if (!needsSignIn) return;

  const limit = createSignInLimit(pool);
  const checkProxy = createProxyCheck(appOrigin);

  /** 删掉请求带来的旧会话，换成一个全新编号的会话。防止会话固定攻击，同时登录两次也互不影响。 */
  async function replaceSession(request: FastifyRequest) {
    if (request.session.isPersisted()) await request.session.destroy();
    // 空的 Cookie 不会通过签名检查，插件因此新建一个会话。
    await new Promise<void>((resolve, reject) => {
      app.decryptSession('', request, (error) => (error ? reject(error) : resolve()));
    });
  }

  app.post('/api/session', async (request): Promise<CurrentUser> => {
    const { username, password } = signInInputSchema.parse(request.body);
    checkProxy(request);
    await limit.count(username, request.ip);

    const user = await db
      .selectFrom('users')
      .select(['id', 'username', 'role', 'password_hash', 'disabled_at'])
      .where('username', '=', username)
      .executeTakeFirst();
    const passwordMatches = await checkPassword(user?.password_hash ?? null, password);
    if (!user || !passwordMatches || user.disabled_at) {
      request.log.warn({ userId: user?.id }, '登录失败');
      // 不区分账号不存在、密码错误和已停用。
      throw new ApiError(401, 'sign_in_failed', '用户名或密码不正确');
    }
    await limit.forgive(username, request.ip);

    await replaceSession(request);
    request.session.userId = user.id;
    request.session.signedInAt = Date.now();
    await request.session.save();
    return { id: user.id, username: user.username, role: user.role };
  });

  app.delete('/api/session', async (request, reply) => {
    await request.session.destroy();
    return reply.code(204).send();
  });
}
