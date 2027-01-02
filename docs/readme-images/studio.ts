import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { AgentDoor } from '../../apps/cli/src/agent-door.ts';
import { readResult, type Said } from '../../test/support/agent-result.ts';
import { startH3Image } from '../../test/support/h3-image.ts';
import { startMinimax } from '../../test/support/minimax.ts';
import { startMusicMachine } from '../../test/support/music-machine.ts';
import { freePort } from '../../test/support/ports.ts';
import { postgresEnv, startPostgres } from '../../test/support/postgres.ts';
import { startSandAi } from '../../test/support/sand-ai.ts';
import { FULL_H3, startOmni } from '../../test/support/vllm-omni.ts';
import { speak } from '../../test/support/voice.ts';
import { resample } from './sound.ts';

/**
 * 截图用的一套 studio：自己的临时数据库、媒体目录和端口，用完全部删掉。模型都是测试里那几个假的，只监听本机，不联网，
 * 也不花钱。端口都是现问系统要的，不会碰到正在用的 studio。
 */
export async function openStudio() {
  const directory = await mkdtemp(join(tmpdir(), 'gf-shots-'));
  const closing: (() => Promise<unknown>)[] = [
    () => rm(directory, { recursive: true, force: true }),
  ];
  const close = async () => {
    for (const one of closing.toReversed()) await one();
  };
  try {
    const { connection, stop } = await startPostgres();
    closing.push(stop);
    const keys = { minimax: randomKey('sk-api-'), sandAi: randomKey('sk-sand-') };
    const [minimax, sandAi, h3, drawer, singer, composer] = await Promise.all([
      startMinimax({
        ...{ site: 'cn', key: keys.minimax },
        onSpeak: (durationMs, rate, text) =>
          resample(speak(text.length * 7, { seconds: durationMs / 1000 }), rate, durationMs),
      }),
      startSandAi({ key: keys.sandAi }),
      startOmni({ serves: 'h3' }),
      startH3Image(),
      startMusicMachine('yue2'),
      startMusicMachine('stable-audio'),
    ]);
    h3.state.models = [FULL_H3];
    closing.push(() =>
      Promise.all([minimax, sandAi, h3, drawer, singer, composer].map((one) => one.stop())),
    );

    const [port, door, media] = [
      await freePort(),
      join(directory, 'agent.sock'),
      join(directory, 'media'),
    ];
    await mkdir(media);
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      ...postgresEnv(connection),
      ...sandAi.env,
      ...minimax.env,
      MODEL_ALLOWED_HOSTS: [sandAi.env.MODEL_ALLOWED_HOSTS, minimax.env.MODEL_ALLOWED_HOSTS].join(),
      ...{ PORT: String(port), MEDIA_DIR: media, AGENT_SOCKET: door, SIGN_IN: 'none' },
      SESSION_SECRET: randomBytes(32).toString('hex'),
      SECRETS_KEY: randomBytes(32).toString('hex'),
      SELF_HOSTED_POLL_MS: '300',
    };
    await finish(start(env, ['packages/db/src/migrate-cli.ts']));
    const admin = start(env, ['apps/api/src/cli/create-admin.ts', '--username', 'studio'], 'pipe');
    admin.stdin?.end(randomBytes(16).toString('hex'));
    await finish(admin);
    const services = ['apps/api/src/main.ts', 'apps/worker/src/main.ts'].map((script) =>
      start(env, [script]),
    );
    closing.push(async () => {
      for (const service of services) service.kill('SIGTERM');
      await Promise.all(
        services.map((service) => service.exitCode ?? once(service, 'close').catch(() => {})),
      );
    });
    const url = `http://127.0.0.1:${port}`;
    await untilReady(url);
    const agent = new AgentDoor(door);
    closing.push(async () => agent.close());

    return {
      url,
      keys,
      fakes: { minimax, sandAi, h3, drawer, singer, composer },
      /** 主人在网页上做的。 */
      // biome-ignore lint/suspicious/noExplicitAny: 每个接口回答的内容不同。
      send: async <T = any>(method: string, path: string, body?: object): Promise<T> => {
        const response = await fetch(`${url}${path}`, {
          method,
          headers: { origin: url, ...(body ? { 'content-type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const text = await response.text();
        if (!response.ok) throw new Error(`${method} ${path}：${response.status} ${text}`);
        return JSON.parse(text || 'null');
      },
      /** agent 做的一步，和真的 Claude Code 走同一个门。 */
      // biome-ignore lint/suspicious/noExplicitAny: 每个工具回答的内容不同。
      use: async <T = any>(tool: string, input: object = {}): Promise<Said<T>> => {
        const hello = { name: 'claude-code', version: '2.0.0' };
        const said = readResult<T>(await agent.call(hello, tool, input));
        if (said.isError)
          throw new Error(`${tool} 没有做成：${said.text}${JSON.stringify(said.data)}`);
        return said;
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
export type ShotStudio = Awaited<ReturnType<typeof openStudio>>;

const randomKey = (prefix: string) => `${prefix}${randomBytes(20).toString('hex')}`;

function start(env: NodeJS.ProcessEnv, args: string[], input: 'ignore' | 'pipe' = 'ignore') {
  return spawn(process.execPath, args, { env, stdio: [input, 'ignore', 'inherit'] });
}
async function finish(command: ChildProcess) {
  const [code] = await once(command, 'close');
  if (code !== 0) throw new Error(`命令失败：${command.spawnargs.slice(1).join(' ')}`);
}

async function untilReady(url: string) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const response = await fetch(`${url}/api/health`).catch(() => null);
    if (response?.ok) return;
    await sleep(100);
  }
  throw new Error(`${url} 没有启动`);
}

/** 等到 check 说好了。 */
export async function until(what: string, check: () => Promise<boolean>, seconds = 90) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) {
    if (await check()) return;
  }
  throw new Error(`等了很久：${what}`);
}
