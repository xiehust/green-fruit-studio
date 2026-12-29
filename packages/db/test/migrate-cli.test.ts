import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';
import { addressOf, postgresEnv } from '../../../test/support/postgres.ts';

function migrate(env: Record<string, string>) {
  const child = spawn(process.execPath, ['packages/db/src/migrate-cli.ts'], {
    env: { PATH: process.env.PATH, ...env },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk: Buffer) => {
      output += chunk;
    });
  }
  return { output: () => output, exited: once(child, 'close').then(([code]) => code) };
}

test('数据库还在启动时会等它，好了就接着迁移；一直起不来就说明原因', async () => {
  const { connection, pool } = await createTestDatabase({ migrated: false });
  await pool.end();
  // 像刚启动的容器：端口已经打开，但连上就断，过一会儿才真的能用。
  let ready = false;
  const proxy = createServer((client) => {
    if (!ready) return client.destroy();
    const server = connect(addressOf(connection));
    client.pipe(server).pipe(client);
    for (const socket of [client, server]) socket.on('error', () => {});
  }).listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const { port } = proxy.address() as { port: number };
  const env = postgresEnv({ ...connection, host: '127.0.0.1', port });

  const hopeless = migrate({ ...env, DB_WAIT_MS: '1200' });
  expect(await hopeless.exited).toBe(1);
  expect(hopeless.output()).toContain('连不上数据库，请确认它已经启动');

  const waiting = migrate(env);
  await expect.poll(waiting.output, { timeout: 10_000 }).toContain('正在等它启动');
  ready = true;
  expect(await waiting.exited).toBe(0);
  expect(waiting.output()).toContain('已执行迁移：0001_accounts_and_works');
  proxy.close();
});

test('密码不对时马上说明，不白等，也不输出密码', async () => {
  const { connection, pool } = await createTestDatabase({ migrated: false });
  await pool.end();
  const started = Date.now();
  const failed = migrate({ ...postgresEnv(connection), PGPASSWORD: 'wrong-password-value' });
  expect(await failed.exited).toBe(1);
  expect(Date.now() - started).toBeLessThan(10_000);
  expect(failed.output()).toContain('连接参数正确');
  expect(failed.output()).not.toContain('wrong-password-value');
});
