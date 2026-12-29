import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import type { Home } from '../../apps/cli/src/home.ts';
import { connectionOf } from '../../apps/cli/src/postgres.ts';
import { readSettings } from '../../apps/cli/src/settings.ts';
import { readState } from '../../apps/cli/src/state.ts';
import { PASSWORD } from './password.ts';

const MAIN = resolve(import.meta.dirname, '../../apps/cli/src/main.ts');

export interface Outcome {
  code: number | null;
  /** 正常输出和错误输出，按先后。 */
  output: string;
}
interface GfsOptions {
  input?: string;
  env?: NodeJS.ProcessEnv;
  program?: string;
  /** 输入一直开着，像还没有输完。 */
  keepOpen?: boolean;
}

/** 像在终端里一样执行一条 gfs 命令。不继承这个终端的 SSH 设置，免得输出跟着变。 */
export function startGfs(
  root: string,
  args: string[],
  { input = '', env = {}, program = MAIN, keepOpen = false }: GfsOptions = {},
) {
  const child = spawn(process.execPath, [program, ...args], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GREEN_FRUIT_HOME: root, ...env },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
    });
  }
  child.stdin.on('error', () => {});
  if (!keepOpen) child.stdin.end(input);
  const finished: Promise<Outcome> = once(child, 'close').then(([code]) => ({ code, output }));
  return { child, finished, output: () => output };
}
export const gfs = (root: string, args: string[], options?: GfsOptions): Promise<Outcome> =>
  startGfs(root, args, options).finished;

/** 执行一条应该成功的命令，返回它的输出。 */
export async function gfsOk(root: string, args: string[], options?: GfsOptions): Promise<string> {
  const { code, output } = await gfs(root, args, options);
  if (code !== 0) throw new Error(`gfs ${args.join(' ')} 失败了：${output}`);
  return output;
}

/** 这个安装目录的全部进程：在里面工作的，或者环境变量、参数里写着它的。 */
export function processesOf(root: string): { pid: number; command: string }[] {
  const read = (path: string) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return '';
    }
  };
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)
    .flatMap((name) => {
      let cwd = '';
      try {
        cwd = readlinkSync(`/proc/${name}/cwd`);
      } catch {}
      const command = read(`/proc/${name}/cmdline`).replaceAll('\0', ' ').trim();
      // 已经结束、还没有被收走的，命令是空的。
      if (!command) return [];
      const isOurs =
        cwd.startsWith(`${root}/`) ||
        command.includes(root) ||
        read(`/proc/${name}/environ`).includes(root);
      return isOurs ? [{ pid: Number(name), command }] : [];
    });
}

export const kill = (pid: number, signal: NodeJS.Signals = 'SIGKILL') => {
  try {
    process.kill(pid, signal);
  } catch {}
};

/** 正在运行的那几个进程的编号。 */
export function pidsOf(home: Home) {
  const state = readState(home);
  return {
    gfs: state?.pid ?? 0,
    database: state?.parts.database?.pid ?? 0,
    api: state?.parts.api?.pid ?? 0,
    worker: state?.parts.worker?.pid ?? 0,
  };
}

/** 直接问数据库。要在运行时用。 */
export async function query<T extends pg.QueryResultRow>(home: Home, sql: string): Promise<T[]> {
  const client = new pg.Client(connectionOf(home));
  client.on('error', () => {});
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** 像浏览器一样，经过网络向装好的那一份发请求。和 startStudio 里的 browser 用法一样。 */
export function browserOf(home: Home) {
  const cookies = new Map<string, string>();
  async function send(
    method: Method,
    url: string,
    { body, headers }: { body?: unknown; headers?: Record<string, string> } = {},
  ) {
    const origin = `http://127.0.0.1:${readSettings(home).port}`;
    const isRaw = body instanceof Uint8Array;
    const response = await fetch(`${origin}${url}`, {
      method,
      headers: {
        origin,
        cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        ...(body === undefined || isRaw ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: isRaw ? (body as BodyInit) : JSON.stringify(body) }),
    });
    for (const line of response.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (value) cookies.set(name, value);
      else cookies.delete(name);
    }
    const content = await response.text();
    return {
      statusCode: response.status,
      body: content,
      headers: Object.fromEntries(response.headers),
      json: <T>() => JSON.parse(content) as T,
    };
  }
  const signIn = (username = 'owner', password = PASSWORD) =>
    send('POST', '/api/session', { body: { username, password } });
  return { cookies, send, signIn };
}
