import type { Database } from '@green-fruit/db';
import { type Account, newMemberInputSchema } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';
import { type Kysely, sql } from 'kysely';
import { z } from 'zod';
import { currentUser } from '../access.ts';
import { createAccount, toAccount } from '../accounts.ts';
import { ApiError } from '../errors.ts';

const paramsSchema = z.object({ id: z.uuid() });
const adminOnly = { config: { adminOnly: true } };

export function memberRoutes(app: FastifyInstance, { db }: { db: Kysely<Database> }) {
  app.get('/api/members', adminOnly, async (): Promise<Account[]> => {
    const users = await db.selectFrom('users').selectAll().orderBy('created_at').execute();
    return users.map(toAccount);
  });

  app.post('/api/members', adminOnly, async (request, reply): Promise<Account> => {
    const { username, password } = newMemberInputSchema.parse(request.body);
    const account = await createAccount(db, { username, password, role: 'member' });
    if (!account) throw new ApiError(409, 'username_taken', '这个用户名已经有人使用');
    reply.code(201);
    return account;
  });

  app.post('/api/members/:id/disable', adminOnly, async (request): Promise<Account> => {
    const { id } = paramsSchema.parse(request.params);
    return db.transaction().execute(async (trx) => {
      // 锁住所有启用的管理员，让同时进行的停用一个一个来。发起的人自己必须还在其中，
      // 而且不能停用自己，所以总会留下至少一个管理员。
      const admins = await trx
        .selectFrom('users')
        .select('id')
        .where('role', '=', 'admin')
        .where('disabled_at', 'is', null)
        .orderBy('id')
        .forNoKeyUpdate()
        .execute();
      const self = currentUser(request).id;
      if (!admins.some((admin) => admin.id === self)) {
        throw new ApiError(401, 'not_signed_in', '你的账号刚被停用');
      }

      const user = await trx
        .updateTable('users')
        // 重复停用时保留第一次的时间。
        .set({ disabled_at: sql<Date>`coalesce(disabled_at, now())` })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      if (!user) throw new ApiError(404, 'not_found', '没有这个账号');
      // 用数据库返回的编号比较，因为同一个 uuid 可以有大小写不同的写法。抛出后整个事务撤销。
      if (user.id === self) {
        throw new ApiError(409, 'cannot_disable_self', '不能停用自己的账号');
      }
      await trx.deleteFrom('sessions').where('user_id', '=', user.id).execute();
      return toAccount(user);
    });
  });
}
