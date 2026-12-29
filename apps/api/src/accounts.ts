import type { Database, UsersTable } from '@green-fruit/db';
import type { Account, Role } from '@green-fruit/shared';
import type { Kysely, Selectable } from 'kysely';
import { hashPassword } from './passwords.ts';

export function toAccount(user: Selectable<UsersTable>): Account {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.created_at.toISOString(),
    disabledAt: user.disabled_at?.toISOString() ?? null,
  };
}

/** 用户名已被使用时返回 null。 */
export async function createAccount(
  db: Kysely<Database>,
  { username, password, role }: { username: string; password: string; role: Role },
): Promise<Account | null> {
  const user = await db
    .insertInto('users')
    .values({ username, role, password_hash: await hashPassword(password) })
    .onConflict((conflict) => conflict.column('username').doNothing())
    .returningAll()
    .executeTakeFirst();
  return user ? toAccount(user) : null;
}

/**
 * 忘了密码时，在服务器上用命令行重设。原来登录着的全部退出，之前输错的次数也清掉，否则可能还要等一刻钟才能登录。
 */
export async function resetPassword(
  db: Kysely<Database>,
  username: string,
  password: string,
): Promise<void> {
  const password_hash = await hashPassword(password);
  await db.transaction().execute(async (trx) => {
    const user = await trx
      .updateTable('users')
      .set({ password_hash })
      .where('username', '=', username)
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx.deleteFrom('sessions').where('user_id', '=', user.id).execute();
    await trx.deleteFrom('sign_in_attempts').execute();
  });
}
