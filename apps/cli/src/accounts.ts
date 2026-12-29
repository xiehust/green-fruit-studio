import { createInterface } from 'node:readline/promises';
import { createAccount, resetPassword } from '@green-fruit/api/accounts';
import { readPassword } from '@green-fruit/api/password';
import { createDatabase, createPool, type Database } from '@green-fruit/db';
import { newPasswordSchema, usernameSchema } from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import type pg from 'pg';
import type { Home } from './home.ts';
import { isStudioLocked, lockStudio } from './lock.ts';
import { connectionOf, withPostgres } from './postgres.ts';
import { isAborted, Problem } from './problem.ts';
import { requireInstalled } from './start.ts';
import { readState } from './state.ts';
import { findServices } from './supervisor.ts';

export async function withKysely<T>(
  config: pg.PoolConfig,
  action: (db: Kysely<Database>) => Promise<T>,
): Promise<T> {
  const db = createDatabase(createPool(config, () => {}));
  try {
    return await action(db);
  } finally {
    await db.destroy();
  }
}

/** 连上数据库做一件事。没有在运行时，临时启动数据库，做完停下。 */
export async function withDatabase<T>(
  home: Home,
  action: (db: Kysely<Database>) => Promise<T>,
): Promise<T> {
  requireInstalled(home);
  if (isStudioLocked(home)) return withKysely(connectionOf(home), action);
  await refuseLeftovers(home);
  const lock = lockStudio(home);
  if (!lock) return withKysely(connectionOf(home), action);
  try {
    return await withPostgres(home, {}, (config) => withKysely(config, action));
  } finally {
    lock.release();
  }
}

/** 后台任务进程可能还拿着没有存下的结果，不能把数据库停掉。只剩数据库的不要紧，用之前会停好。 */
export async function refuseLeftovers(home: Home): Promise<void> {
  if ((await findServices(readState(home))).length === 0) return;
  throw new Problem('上次的进程还在收尾。请先执行 gfs start，再试一次');
}

async function askUsername(given: string | undefined): Promise<string> {
  let username = given;
  while (true) {
    if (username === undefined) {
      if (!process.stdin.isTTY) throw new Problem('请用 --username 写明用户名');
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      username = await terminal.question('用户名（2 到 32 个字母、数字或 . _ -）：');
      terminal.close();
    }
    const checked = usernameSchema.safeParse(username.trim());
    if (checked.success) return checked.data;
    const problem = checked.error.issues[0]?.message ?? '用户名不对';
    if (given !== undefined) throw new Problem(problem);
    console.log(problem);
    username = undefined;
  }
}

async function askNewPassword(): Promise<string> {
  while (true) {
    let problem: string | undefined;
    try {
      const checked = newPasswordSchema.safeParse(await readPassword({ repeat: true }));
      if (checked.success) return checked.data;
      problem = checked.error.issues[0]?.message;
    } catch (error) {
      if (isAborted(error)) throw error;
      problem = error instanceof Error ? error.message : String(error);
    }
    if (!process.stdin.isTTY) throw new Problem(problem ?? '密码不对');
    console.log(`${problem}。请重新输入`);
  }
}

/** 还没有账号时，建第一个管理员。已经有了就不问。 */
export async function ensureAccount(
  db: Kysely<Database>,
  username: string | undefined,
): Promise<void> {
  const existing = await db.selectFrom('users').select('id').limit(1).executeTakeFirst();
  if (existing) return;
  console.log('\n给自己设一个登录网页用的账号。');
  const name = await askUsername(username);
  const password = await askNewPassword();
  await createAccount(db, { username: name, password, role: 'admin' });
  console.log(`账号 ${name} 建好了。忘了密码时执行 gfs password`);
}

/** 重设密码。只有一个账号时不用写用户名。原来登录着的都要重新登录。 */
export async function changePassword(home: Home, username: string | undefined): Promise<string> {
  return withDatabase(home, async (db) => {
    const users = await db.selectFrom('users').select('username').orderBy('created_at').execute();
    const names = users.map((user) => user.username);
    const name = username ?? (names.length === 1 ? names[0] : undefined);
    if (!name)
      throw new Problem(
        `请写明是哪个账号，例如 gfs password ${names[0]}。现在有：${names.join('、')}`,
      );
    if (!names.includes(name))
      throw new Problem(`没有叫 ${name} 的账号。现在有：${names.join('、')}`);
    console.log(`重设 ${name} 的密码。`);
    await resetPassword(db, name, await askNewPassword());
    return name;
  });
}
