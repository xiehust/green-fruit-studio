import type { Database } from '@green-fruit/db';
import { type CurrentUser, signInInputSchema } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import type { Pool } from 'pg';
import { currentUser } from '../access.ts';
import { ApiError } from '../errors.ts';
import { checkPassword } from '../passwords.ts';
import { createSignInLimit } from '../sign-in-limit.ts';

export function sessionRoutes(
  app: FastifyInstance,
  { db, pool }: { db: Kysely<Database>; pool: Pool },
) {
  const limit = createSignInLimit(pool);

  app.post('/api/session', async (request): Promise<CurrentUser> => {
    const { username, password } = signInInputSchema.parse(request.body);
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

    request.session.userId = user.id;
    request.session.signedInAt = Date.now();
    // 登录后换一个新的会话编号，防止会话固定攻击。
    await request.session.regenerate(['userId', 'signedInAt']);
    return { id: user.id, username: user.username, role: user.role };
  });

  app.get('/api/session', async (request): Promise<CurrentUser> => currentUser(request));

  app.delete('/api/session', async (request, reply) => {
    await request.session.destroy();
    return reply.code(204).send();
  });
}
