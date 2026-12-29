import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { postgresEnv, startPostgres } from '../test/support/postgres.ts';
import { startE2eSandAi } from './sand-ai.ts';
import { allowedHosts, startTextProviders } from './text-providers.ts';

/**
 * 端到端测试用的 studio：临时数据库、临时媒体目录，加真实的接口服务和后台任务进程。
 * 迁移和创建管理员用的就是 README 里的命令，界面用 npm run build 的产物。文字模型和视频模型的供应商
 * 都是假的，不联网也不花钱，见 text-providers.ts 和 sand-ai.ts。
 */
const stopRequested = new Promise<void>((resolve) => {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => resolve());
});

const { connection, stop } = await startPostgres();
const sandAi = await startE2eSandAi();
const stopTextProviders = await startTextProviders();
const mediaDirectory = await mkdtemp(join(tmpdir(), 'green-fruit-media-'));
const env = {
  PATH: process.env.PATH,
  ...postgresEnv(connection),
  PORT: process.env.E2E_PORT,
  SESSION_SECRET: randomBytes(32).toString('hex'),
  MEDIA_DIR: mediaDirectory,
  // 让模拟供应商快一点，但仍然看得到中间的状态。
  SIMULATED_STEP_MS: '1000',
  SECRETS_KEY: randomBytes(32).toString('hex'),
  ...sandAi.env,
  MODEL_ALLOWED_HOSTS: `${allowedHosts()},${sandAi.host}`,
  E2E_PORT: process.env.E2E_PORT,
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
  const services = ['e2e/api.ts', 'apps/worker/src/main.ts'].map((script) => {
    const service = spawn(process.execPath, [script], {
      env,
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    return { service, exited: once(service, 'close') };
  });
  await Promise.race([stopRequested, ...services.map(({ exited }) => exited)]);
  for (const { service } of services) service.kill('SIGTERM');
  await Promise.all(services.map(({ exited }) => exited));
} finally {
  await stop();
  await sandAi.stop();
  await stopTextProviders();
  await rm(mediaDirectory, { recursive: true });
}
