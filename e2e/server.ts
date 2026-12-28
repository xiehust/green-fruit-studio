import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { postgresEnv, startPostgres } from '../test/support/postgres.ts';

/**
 * 端到端测试用的 studio：临时数据库、临时媒体目录，加真实的服务进程。
 * 迁移和创建管理员用的就是 README 里的命令，界面用 npm run build 的产物。
 */
const stopRequested = new Promise<void>((resolve) => {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => resolve());
});

const { connection, stop } = await startPostgres();
const mediaDirectory = await mkdtemp(join(tmpdir(), 'green-fruit-media-'));
const env = {
  PATH: process.env.PATH,
  ...postgresEnv(connection),
  PORT: process.env.E2E_PORT,
  SESSION_SECRET: randomBytes(32).toString('hex'),
  MEDIA_DIR: mediaDirectory,
};

async function runCommand(args: string[], input = '') {
  const command = spawn(process.execPath, args, { env, stdio: ['pipe', 'inherit', 'inherit'] });
  command.stdin.end(input);
  const [code] = await once(command, 'close');
  if (code !== 0) throw new Error(`命令失败：${args.join(' ')}`);
}

try {
  await runCommand(['packages/db/src/migrate-cli.ts']);
  await runCommand(
    ['apps/api/src/cli/create-admin.ts', '--username', 'admin'],
    process.env.E2E_ADMIN_PASSWORD,
  );
  const api = spawn(process.execPath, ['apps/api/src/main.ts'], {
    env,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const exited = once(api, 'close');
  await Promise.race([stopRequested, exited]);
  api.kill('SIGTERM');
  await exited;
} finally {
  await stop();
  await rm(mediaDirectory, { recursive: true });
}
