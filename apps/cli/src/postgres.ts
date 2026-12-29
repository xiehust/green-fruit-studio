import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, realpath, rename, rm } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';
import { readIfExists, replaceFile } from './files.ts';
import type { Home } from './home.ts';
import { messageOf, Problem } from './problem.ts';
import { directoryOfProcess, isAlive, signalTo, waitForExit } from './processes.ts';
import { directoryOf } from './tools.ts';
import { isUninterrupted } from './uninterrupted.ts';

const run = promisify(execFile);

export const DATABASE_USER = 'green_fruit';
export const DATABASE = 'green_fruit';
/**
 * 按字节排序，和系统装了什么语言包无关。Mac 的老版本没有叫 C.UTF-8 的系统语言，所以用 PostgreSQL 自带的那
 * 一种。
 */
export const LOCALE_OPTIONS = [
  '--encoding=UTF8',
  '--locale=C',
  '--locale-provider=builtin',
  '--builtin-locale=C.UTF-8',
];
/** 只用来给 socket 起名字，不会真的监听这个端口。 */
const SOCKET = 5432;
/** studio 正在运行时，另外打开一份数据用这一个，两个 socket 才不会撞上。 */
export const SPARE_SOCKET = 5433;
const socketName = (socket: number) => `.s.PGSQL.${socket}`;

/** 系统规定 socket 的路径最多这么多字节，一个汉字算三个。 */
const SOCKET_PATH_MAX = process.platform === 'darwin' ? 103 : 107;

/** 安装目录太深时，数据库起不来。要在建数据库之前就说。 */
export function checkSocketPath(home: Home): void {
  const length = Buffer.byteLength(join(home.run, socketName(SOCKET)));
  if (length <= SOCKET_PATH_MAX) return;
  throw new Problem(
    `安装目录的路径太长：${home.root}。数据库要在里面放一个文件，系统规定它的完整路径最多 ${SOCKET_PATH_MAX} 个字节（一个汉字算 3 个），现在是 ${length} 个。请换一个短一些的目录，例如执行 export GREEN_FRUIT_HOME="$HOME/gf"，再做一次`,
  );
}

export const connectionOf = (home: Home, socket = SOCKET): pg.PoolConfig => ({
  host: home.run,
  port: socket,
  user: DATABASE_USER,
  database: DATABASE,
});

const binOf = (home: Home, name: 'postgres' | 'initdb') =>
  join(directoryOf(home, 'postgres'), 'bin', name);

interface ServerOptions {
  directory?: string;
  socket?: number;
  log?: number | 'ignore';
}
export const hasPostgres = (home: Home) => existsSync(binOf(home, 'postgres'));

/** 只给它需要的。语言和时区写死，不跟着用户的系统走。 */
const postgresEnv = () => ({ PATH: process.env.PATH, LC_ALL: 'C', TZ: 'UTC' });

/** 写进配置的列表里：外面加双引号，里面的双引号写两个，这样路径里有空格和逗号也行。 */
const quoteInList = (path: string) => `"${path.replaceAll('"', '""')}"`;

function spawnPostgres(
  home: Home,
  { directory, socket, log }: Required<ServerOptions>,
): ChildProcess {
  const settings = {
    port: String(socket),
    // 不开端口，只有本用户能连的 Unix socket。
    listen_addresses: '',
    unix_socket_directories: quoteInList(home.run),
    unix_socket_permissions: '0700',
    timezone: 'UTC',
    log_timezone: 'UTC',
    // 写得多的时候日志默认能涨到 1 GB，个人用不着。
    max_wal_size: '256MB',
  };
  return spawn(
    binOf(home, 'postgres'),
    [
      ...['-D', directory],
      ...Object.entries(settings).flatMap(([name, value]) => ['-c', `${name}=${value}`]),
    ],
    // 单独一组：按 Ctrl+C、关掉窗口时信号不会直接发给它，由启动它的程序好好停下它。
    { env: postgresEnv(), stdio: ['ignore', log, log], detached: true },
  );
}

/**
 * 正在用这个数据目录的 PostgreSQL 主进程，没有就是 null。postmaster.pid 里的编号在电脑重启之后可能正好
 * 被别的程序占着，所以还要看它是不是就在这个目录里工作：PostgreSQL 启动后总是待在自己的数据目录。
 */
export async function findPostmaster(directory: string): Promise<number | null> {
  const pid = Number(readIfExists(join(directory, 'postmaster.pid'))?.split('\n')[0]);
  if (!Number.isInteger(pid) || pid <= 1 || !isAlive(pid)) return null;
  const [here, there] = await Promise.all([realpath(directory), directoryOfProcess(pid)]);
  return there === here ? pid : null;
}

/** 等结束，再等它的子进程放开共享内存。 */
export async function stopPostmaster(pid: number): Promise<void> {
  // fast：断开所有连接，写好检查点再退出。
  signalTo(pid, 'SIGINT');
  await waitForExit(pid);
}

/**
 * 电脑重启之后，上次留下的编号可能正好被别的程序占着，PostgreSQL 看到那个进程还在，就不肯启动。这时把第一
 * 行换成我们自己的编号：PostgreSQL 知道父进程不会是另一个主进程，就当作过期的。
 *
 * 不能直接删掉这个文件。主进程被强行结束时，它的子进程可能还在写数据；文件里记着共享内存的编号，PostgreSQL
 * 靠它看出还有子进程没有结束，这时会拒绝启动，过一会儿再试就好。调用的人要拿着锁。
 */
async function disownLockFiles(
  home: Home,
  { directory, socket }: Pick<Required<ServerOptions>, 'directory' | 'socket'>,
): Promise<void> {
  const running = await findPostmaster(directory);
  if (running) throw new Problem(`这个数据库已经有一个进程在用了（编号 ${running}）`);
  for (const path of [
    join(directory, 'postmaster.pid'),
    join(home.run, `${socketName(socket)}.lock`),
  ]) {
    const [first, ...rest] = readIfExists(path)?.split('\n') ?? [];
    if (first === undefined || !isAlive(Math.abs(Number(first)))) continue;
    replaceFile(path, [String(process.pid), ...rest].join('\n'));
  }
}

/** 只认本机的 socket，由系统核对是不是同一个用户，不用密码。换了用户名也能用，所以每次启动都写。 */
function writeAccessRules(directory: string): void {
  const user = userInfo().username.replaceAll('"', '""');
  replaceFile(join(directory, 'pg_hba.conf'), 'local all all peer map=owner\n');
  replaceFile(join(directory, 'pg_ident.conf'), `owner "${user}" ${DATABASE_USER}\n`);
}

/** 启动数据库进程，不等它准备好。 */
export async function startPostgres(
  home: Home,
  { directory = home.database, socket = SOCKET, log = 'ignore' }: ServerOptions = {},
): Promise<ChildProcess> {
  checkSocketPath(home);
  await mkdir(home.run, { recursive: true, mode: 0o700 });
  await disownLockFiles(home, { directory, socket });
  writeAccessRules(directory);
  return spawnPostgres(home, { directory, socket, log });
}

/** 断电之后要先恢复，数据多时可能要几分钟，所以只要进程还在就一直等。它先退出了也返回。 */
export async function waitUntilReady(
  home: Home,
  child: ChildProcess,
  { database = DATABASE, socket = SOCKET }: { database?: string; socket?: number } = {},
): Promise<void> {
  while (child.exitCode === null && child.signalCode === null) {
    const client = new pg.Client({
      ...connectionOf(home, socket),
      database,
      connectionTimeoutMillis: 5000,
    });
    client.on('error', () => {});
    try {
      await client.connect();
      await client.query('select 1');
      return;
    } catch {
      await sleep(50);
    } finally {
      await client.end().catch(() => {});
    }
  }
}

/**
 * 建好一个空的数据库。先建在旁边，全部做好才改成正式的名字，所以有这个目录就说明是完整的。
 */
export async function createCluster(home: Home, socket = SOCKET): Promise<void> {
  if (existsSync(home.database)) return;
  checkSocketPath(home);
  const unfinished = `${home.database}.unfinished`;
  // 上次被强行结束时，它可能还开着。
  await stopOrphan(unfinished);
  await rm(unfinished, { recursive: true, force: true });
  await mkdir(home.data, { recursive: true, mode: 0o700 });
  await run(
    binOf(home, 'initdb'),
    [
      ...['-D', unfinished, '-U', DATABASE_USER],
      ...LOCALE_OPTIONS,
      ...['--auth-local=peer', '--auth-host=reject'],
    ],
    { env: postgresEnv() },
  ).catch((error: Error & { stderr?: string }) => {
    throw new Problem(`建不了数据库：${(error.stderr || error.message).trim().slice(-600)}`);
  });
  await withPostgres(
    home,
    { directory: unfinished, database: 'postgres', socket },
    async (config) => {
      const client = new pg.Client(config);
      await client.connect();
      try {
        await client.query(`create database ${DATABASE}`);
      } finally {
        await client.end();
      }
    },
  );
  await rename(unfinished, home.database);
}

/** 调用的人拿着锁，所以还开着的一定是上次被强行结束时留下的，没有人在用。 */
export async function stopOrphan(directory: string): Promise<void> {
  const left = await findPostmaster(directory);
  if (left) await stopPostmaster(left);
}

const LEAVING = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

/**
 * 临时启动数据库做一件事，做完停下。做到一半要退出时，例如关掉窗口，也先停好数据库。调用的人要拿着锁，保证没有
 * 别的在用。
 */
export async function withPostgres<T>(
  home: Home,
  {
    directory = home.database,
    database = DATABASE,
    socket = SOCKET,
  }: { directory?: string; database?: string; socket?: number },
  action: (config: pg.PoolConfig) => Promise<T>,
): Promise<T> {
  let problem = '';
  await stopOrphan(directory);
  const child = await startPostgres(home, { directory, socket });
  child.on('error', (error) => {
    problem = messageOf(error);
  });
  const exited = once(child, 'exit').catch(() => {});
  const leave = (signal: keyof typeof LEAVING) => {
    // 正在换数据或程序，要做完，见 uninterrupted。
    if (isUninterrupted()) return;
    if (child.pid) signalTo(child.pid, 'SIGINT');
    exited.finally(() => process.exit(LEAVING[signal]));
  };
  const signals = Object.keys(LEAVING) as (keyof typeof LEAVING)[];
  for (const signal of signals) process.on(signal, leave);
  // 关掉窗口时，常常先读不到输入而出错退出，轮不到上面的。这时来不及等它，但它收到之后会自己停好。
  const letGo = () => {
    if (child.pid) signalTo(child.pid, 'SIGINT');
  };
  process.on('exit', letGo);
  try {
    await waitUntilReady(home, child, { database, socket });
    if (child.exitCode !== null || child.signalCode !== null || problem) {
      throw new Problem(`数据库没有启动成功${problem ? `：${problem}` : ''}`);
    }
    return await action({ ...connectionOf(home, socket), database });
  } finally {
    if (child.pid) signalTo(child.pid, 'SIGINT');
    await exited;
    for (const signal of signals) process.off(signal, leave);
    process.off('exit', letGo);
  }
}
