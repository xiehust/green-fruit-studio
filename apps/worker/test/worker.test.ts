import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import { createTestDatabase } from '../../../test/support/database.ts';
import { postgresEnv } from '../../../test/support/postgres.ts';

const { connection, pool } = await createTestDatabase();
await pool.end();

function startWorker(env: Record<string, string>) {
  const worker = spawn(process.execPath, ['apps/worker/src/main.ts'], {
    env: { PATH: process.env.PATH, ...env },
  });
  let output = '';
  const started = new Promise<void>((resolve) => {
    const collect = (chunk: Buffer) => {
      output += chunk;
      if (output.includes('后台任务进程已启动')) resolve();
    };
    worker.stdout.on('data', collect);
    worker.stderr.on('data', collect);
  });
  return { worker, started, exited: once(worker, 'close'), output: () => output };
}

test('连上数据库后持续运行，收到 SIGTERM 后正常退出', async () => {
  const { worker, started, exited, output } = startWorker(postgresEnv(connection));
  await started;
  expect(worker.exitCode).toBeNull();
  worker.kill('SIGTERM');
  expect(await exited).toEqual([0, null]);
  expect(output()).toContain('后台任务进程已退出');
});

test('连不上数据库时以错误退出，且不输出密码', async () => {
  const env = { ...postgresEnv(connection), PGPASSWORD: 'wrong-password-value' };
  const { exited, output } = startWorker(env);
  expect((await exited)[0]).toBe(1);
  expect(output()).not.toContain('wrong-password-value');
});
