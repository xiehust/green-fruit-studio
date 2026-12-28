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
