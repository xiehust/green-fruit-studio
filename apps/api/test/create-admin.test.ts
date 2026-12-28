import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createDatabase } from '@green-fruit/db';
import { afterAll, expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';
import { postgresEnv } from '../../../test/support/postgres.ts';
import { checkPassword } from '../src/passwords.ts';

const { connection, pool } = await createTestDatabase();
const db = createDatabase(pool);
afterAll(() => db.destroy());

async function createAdmin(username: string, password: string) {
  const cli = spawn(
    process.execPath,
    ['apps/api/src/cli/create-admin.ts', '--username', username],
    {
      env: { PATH: process.env.PATH, ...postgresEnv(connection) },
    },
  );
  let output = '';
  cli.stdout.on('data', (chunk) => (output += chunk));
  cli.stderr.on('data', (chunk) => (output += chunk));
  cli.stdin.end(`${password}\n`);
  const [code] = await once(cli, 'close');
  return { code, output };
}

test('用命令行创建管理员，密码不输出，重名和弱密码被拒绝', async () => {
  const password = 'first admin passphrase';
  const created = await createAdmin('boss', password);
  expect(created).toEqual({ code: 0, output: '已创建管理员 boss\n' });

  expect((await createAdmin('boss', 'another long passphrase')).code).toBe(1);
  expect((await createAdmin('weak', 'short')).code).toBe(1);

  const users = await db.selectFrom('users').selectAll().execute();
  expect(users).toHaveLength(1);
  expect(users[0]).toMatchObject({ username: 'boss', role: 'admin', disabled_at: null });
  expect(await checkPassword(users[0]?.password_hash ?? null, password)).toBe(true);
});
