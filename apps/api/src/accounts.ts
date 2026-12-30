import type { Database, UsersTable } from '@green-fruit/db';
import type { Account, CurrentUser, Role } from '@green-fruit/shared';
import type { Kysely, Selectable } from 'kysely';
import { ApiError } from './errors.ts';
import { hashPassword, NO_PASSWORD } from './passwords.ts';

export function toAccount(user: Selectable<UsersTable>): Account {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.created_at.toISOString(),
    disabledAt: user.disabled_at?.toISOString() ?? null,
  };
}

/**
 * 主人：最早的那个还在用的管理员。agent 用这个账号写；网页不用登录时，打开的也是这个账号。
 */
export async function readOwner(db: Kysely<Database>): Promise<CurrentUser> {
  const owner = await db
    .selectFrom('users')
    .select(['id', 'username', 'role'])
    .where('role', '=', 'admin')
    .where('disabled_at', 'is', null)
    .orderBy('created_at')
    .executeTakeFirst();
  if (!owner) throw new ApiError(409, 'not_ready', 'studio 里还没有主人的账号');
  return owner;
}

/** 有没有设过密码。安装时选了不用登录的没有。 */
export async function hasPassword(db: Kysely<Database>, userId: string): Promise<boolean> {
  const { password_hash } = await db
    .selectFrom('users')
    .select('password_hash')
    .where('id', '=', userId)
    .executeTakeFirstOrThrow();
  return password_hash !== NO_PASSWORD;
}

/** 用户名已被使用时返回 null。password 为 null 时没有密码，登录不了，要先设一个。 */
export async function createAccount(
  db: Kysely<Database>,
  { username, password, role }: { username: string; password: string | null; role: Role },
): Promise<Account | null> {
  const user = await db
    .insertInto('users')
    .values({
      username,
      role,
      password_hash: password === null ? NO_PASSWORD : await hashPassword(password),
    })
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
