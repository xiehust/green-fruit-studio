import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPool } from '@green-fruit/db';
import { startMinimax } from '../test/support/minimax.ts';
import { postgresEnv, startPostgres } from '../test/support/postgres.ts';
import { startImageProvider } from './image-provider.ts';
import { startE2eSandAi } from './sand-ai.ts';
import {
  AGENT,
  AGENT_DOOR,
  AGENT_SOCKET,
  IMAGE_PROVIDER_PORT,
  IMAGES,
  MAIN,
  OPEN,
  PICKING,
  SPEECH_KEY,
  SPEECH_PROVIDER_PORT,
  SPLITTING_PROVIDER_PORT,
  STUDIOS,
} from './studios.ts';
import { allowedHosts, startTextProviders } from './text-providers.ts';

/**
 * 端到端测试用的几套 studio（studios.ts），各有自己的数据库、媒体目录、接口服务和后台任务进程，共用一个
 * 临时的 PostgreSQL 容器。都在测试之前启动：中途启动容器会改变本机的网络，浏览器正在打开的页面会失败。
 * 迁移和创建管理员用的就是 README 里的命令，界面用 npm run build 的产物。文字模型和视频模型的供应商都是
 * 假的，不联网也不花钱，见 text-providers.ts 和 sand-ai.ts。
 */
const stopRequested = new Promise<void>((resolve) => {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => resolve());
});

const { connection, stop } = await startPostgres();
const sandAi = await startE2eSandAi();
const stopTextProviders = await startTextProviders();
const imageProvider = await startImageProvider();
const minimax = await startMinimax({ site: 'cn', key: SPEECH_KEY, port: SPEECH_PROVIDER_PORT });
const mediaRoot = await mkdtemp(join(tmpdir(), 'green-fruit-media-'));

// 上次被强行中断时可能留下。
await rm(AGENT_DOOR, { recursive: true, force: true });
await mkdir(AGENT_DOOR, { mode: 0o700 });

type Studio = (typeof STUDIOS)[number];
const envOf = ({ name, port }: Studio): NodeJS.ProcessEnv & { MEDIA_DIR: string } => ({
  PATH: process.env.PATH,
  ...postgresEnv({ ...connection, database: name }),
  PORT: String(port),
  SESSION_SECRET: randomBytes(32).toString('hex'),
  MEDIA_DIR: join(mediaRoot, name),
  // 让模拟供应商快一点，但仍然看得到中间的状态。
  SIMULATED_STEP_MS: '1000',
  SECRETS_KEY: randomBytes(32).toString('hex'),
  ...sandAi.env,
  ...minimax.env,
  MODEL_ALLOWED_HOSTS: [
    ...[allowedHosts(), `127.0.0.1:${SPLITTING_PROVIDER_PORT}`],
    ...[sandAi.host, minimax.env.MODEL_ALLOWED_HOSTS],
  ].join(','),
  E2E_PORT: process.env.E2E_PORT,
  // 自部署的查得快一些，没有进展时也不用等平常那么久。
  SELF_HOSTED_POLL_MS: '300',
  SELF_HOSTED_GIVE_UP_MS: '60000',
  ...([IMAGES.name, PICKING.name].includes(name)
    ? { E2E_BEDROCK: `http://127.0.0.1:${IMAGE_PROVIDER_PORT}` }
    : {}),
  ...(name === AGENT.name ? { AGENT_SOCKET } : {}),
  ...(name === OPEN.name ? { SIGN_IN: 'none' } : {}),
});
type Env = ReturnType<typeof envOf>;

async function runCommand(env: Env, args: string[], input = '') {
  const command = spawn(process.execPath, args, { env, stdio: ['pipe', 'inherit', 'inherit'] });
  command.stdin.end(input);
  const [code] = await once(command, 'close');
  if (code !== 0) throw new Error(`命令失败：${args.join(' ')}`);
}

async function prepare(studio: Studio): Promise<Env> {
  const env = envOf(studio);
  await mkdir(env.MEDIA_DIR);
  await runCommand(env, ['packages/db/src/migrate-cli.ts']);
  await runCommand(
    env,
    ['apps/api/src/cli/create-admin.ts', '--username', 'admin'],
    process.env.E2E_ADMIN_PASSWORD,
  );
  return env;
}

const services: { service: ChildProcess; exited: Promise<unknown> }[] = [];
const start = (env: Env) => {
  for (const script of ['e2e/api.ts', 'e2e/worker.ts']) {
    const service = spawn(process.execPath, [script], {
      env,
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    services.push({ service, exited: once(service, 'close') });
  }
};
async function untilReady({ url }: Studio) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const response = await fetch(`${url}/api/health`).catch(() => null);
    if (response?.ok) return;
    await sleep(100);
  }
  throw new Error(`${url} 没有启动`);
}

try {
  const admin = createPool(connection, () => {});
  for (const { name } of STUDIOS) await admin.query(`create database ${name}`);
  await admin.end();
  const envs = await Promise.all(STUDIOS.map(prepare));
  // Playwright 只等主要的那一套，所以它最后启动。
  const others = STUDIOS.filter((studio) => studio !== MAIN);
  for (const [index, env] of envs.entries()) if (STUDIOS[index] !== MAIN) start(env);
  await Promise.all(others.map(untilReady));
  start(envs[STUDIOS.indexOf(MAIN)] as Env);
  await Promise.race([stopRequested, ...services.map(({ exited }) => exited)]);
} finally {
  for (const { service } of services) service.kill('SIGTERM');
  await Promise.all(services.map(({ exited }) => exited));
  await stop();
  await sandAi.stop();
  await stopTextProviders();
  await imageProvider.stop();
  await minimax.stop();
  await rm(mediaRoot, { recursive: true });
  await rm(AGENT_DOOR, { recursive: true, force: true });
}
