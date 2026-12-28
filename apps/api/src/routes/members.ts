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
    if (id === currentUser(request).id) {
      throw new ApiError(409, 'cannot_disable_self', '不能停用自己的账号');
    }
    return db.transaction().execute(async (trx) => {
      const user = await trx
        .updateTable('users')
        // 重复停用时保留第一次的时间。
        .set({ disabled_at: sql<Date>`coalesce(disabled_at, now())` })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst();
      if (!user) throw new ApiError(404, 'not_found', '没有这个账号');
      await trx.deleteFrom('sessions').where('user_id', '=', id).execute();
      return toAccount(user);
    });
  });
}
