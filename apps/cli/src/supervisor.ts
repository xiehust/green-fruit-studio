import { type ChildProcess, spawn } from 'node:child_process';
import { closeSync, existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  createDatabase,
  createPool,
  findUnknownMigrations,
  migrateToLatest,
} from '@green-fruit/db';
import { isWorkerRunning } from '@green-fruit/jobs';
import type { Home } from './home.ts';
import { PROGRAM_ROOT } from './home.ts';
import { readLocal } from './local-web.ts';
import { lockStudio } from './lock.ts';
import { type LogName, logPath, openLog, trimLogs } from './logs.ts';
import { refuseIfMoved } from './moved.ts';
import { Part } from './part.ts';
import { finishUpdate } from './pending.ts';
import { findPort, freePort, isPortTaken } from './ports.ts';
import {
  connectionOf,
  findPostmaster,
  startPostgres,
  stopPostmaster,
  waitUntilReady,
} from './postgres.ts';
import { messageOf, Problem } from './problem.ts';
import { signalTo, startTimeOf, waitForExit } from './processes.ts';
import { isPackaged } from './programs.ts';
import {
  DEFAULT_PORT,
  readSettings,
  saveSettings,
  serviceEnv,
  wantsSpeechModels,
} from './settings.ts';
import {
  type Leftover,
  PART_LABELS,
  type PartName,
  type PartState,
  readState,
  type State,
  servicesIn,
  writeState,
} from './state.ts';
import { ensureSpeechModels, speechDownloadsOf } from './tools.ts';
import { programVersion } from './version.ts';

/** 已经有另一个在运行时的退出码。 */
export const ALREADY_RUNNING = 3;
/** 接口服务和后台任务进程这么久还不能用，就当作没起来。 */
const READY_WITHIN_MS = 60_000;
const API_STOP_MS = 10_000;
const TRIM_LOGS_MS = 60_000;

/**
 * 管理进程：启动数据库、接口服务和后台任务进程，看着它们，直到要求停下。它和终端无关，启动它的窗口关掉也
 * 不受影响。同一个安装目录只会有一个，靠锁保证。
 *
 * check 是更新时只检查能不能用：升级数据库、打开网页，但不启动后台任务进程，所以什么都不会提交；网页用临时的
 * 端口，正开着的网页连不上它，不会在这时改了内容。
 */
export async function supervise(home: Home, { check = false } = {}): Promise<number> {
  const lock = lockStudio(home);
  if (!lock) return ALREADY_RUNNING;
  const before = readState(home);
  const stop = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => stop.abort());
  }
  console.log(
    `${new Date().toISOString()} 启动，版本 ${programVersion()}，管理进程 ${process.pid}`,
  );

  const state: State = {
    status: 'starting',
    version: programVersion(),
    pid: process.pid,
    startedAt: new Date().toISOString(),
    port: readSettings(home).port ?? null,
    portNote: null,
    parts: {},
    // 第一次写下状态就会盖掉上次的，所以先接着记，核对过再去掉不在了的。
    leftovers: servicesIn(before),
    problem: null,
  };
  const publish = () => {
    state.parts = Object.fromEntries(
      [database, api, worker].flatMap((part) => (part.state ? [[part.name, part.state]] : [])),
    );
    try {
      writeState(home, state);
    } catch (error) {
      // 例如磁盘满了。照常运行，只是 status 看到的旧一些。
      console.error('记不下现在的状态', messageOf(error));
    }
  };
  const giveUp = (part: PartName | null, reason: string) => {
    if (state.problem) return;
    state.problem = { part, reason };
    publish();
    stop.abort();
  };

  const node = (script: string, env: NodeJS.ProcessEnv, name: LogName) =>
    withLog(home, name, (log) =>
      spawn(process.execPath, [join(PROGRAM_ROOT, script)], {
        cwd: PROGRAM_ROOT,
        env,
        // 管理进程意外退出时，这条通道会断开，它们知道了就自己停下。
        stdio: ['ignore', log, log, 'ipc'],
      }),
    );
  const part = (name: PartName, launch: Launch, ready: Ready) =>
    new Part({
      name,
      log: logPath(home, name),
      launch,
      waitUntilReady: ready,
      onChange: () => publish(),
      onGiveUp: (reason) => giveUp(name, reason),
    });

  const database = part(
    'database',
    () => withLog(home, 'database', (log) => startPostgres(home, { log })),
    (child) => waitUntilReady(home, child),
  );
  const pool = createPool(connectionOf(home), () => {});
  const db = createDatabase(pool);
  /** 已经在监听的网页服务。 */
  const listening = new WeakSet<ChildProcess>();
  const api = part(
    'api',
    async (signal) => {
      if (!(await isReadyBefore(database, signal))) return null;
      const port = await (check ? temporaryPort(state) : choosePort(home, state));
      const env = serviceEnv(home, port).api;
      // 只检查时数据可能还要换回去，不能让 agent 这时进来改。
      if (check) delete env.AGENT_SOCKET;
      // 网页也一律要登录。更新的命令可能是旧的一版，它看“没有登录读不到作品”才算能用。
      if (check) env.SIGN_IN = 'required';
      state.signIn = env.SIGN_IN !== 'none';
      const child = await node('apps/api/src/main.ts', env, 'api');
      child.once('message', () => listening.add(child));
      return child;
    },
    (child) =>
      within(child, database, async () => {
        // 别的 studio 可能刚好抢先用了这个端口，它也会回答，所以要等自己的那个说已经在听了。
        if (!listening.has(child)) return false;
        return (await readLocal(state.port ?? 0, '/api/health')).status === 200;
      }),
  );
  const worker = part(
    'worker',
    async (signal) => {
      if (!(await isReadyBefore(database, signal))) return null;
      return node('apps/worker/src/main.ts', serviceEnv(home, 0).worker, 'worker');
    },
    (child) => within(child, database, () => isWorkerRunning(db)),
  );

  const trimming = setInterval(() => {
    trimLogs(home).catch((error) => console.error('整理不了日志', messageOf(error)));
  }, TRIM_LOGS_MS);

  try {
    publish();
    // 命令已经看过一次。这里再看，不管是怎样启动的都拦得住。
    refuseIfMoved(home);
    if (!existsSync(home.database)) {
      giveUp('database', `找不到数据库 ${home.database}。可能还没有安装好，请再执行一次安装`);
    } else {
      const leftovers = await askLeftoversToStop(home, state.leftovers ?? []);
      state.leftovers = leftovers.services;
      publish();
      await mkdir(home.media, { recursive: true, mode: 0o700 });
      database.start();
      await Promise.race([database.whenReady(), aborted(stop.signal)]);
      // 上次的后台任务进程可能拿着一份已经花了钱、还没有存下的结果，等数据库好了它才能存完退出。
      if (database.isReady && leftovers.services.length > 0) {
        state.waiting = '上次的后台还在等供应商回答一份已经提交的请求，等它记下来再启动';
        publish();
        await leftovers.finish();
        state.waiting = null;
        state.leftovers = [];
        publish();
      }
      if (!stop.signal.aborted) {
        await refuseNewerDatabase(db);
        const applied = await migrateToLatest(db);
        if (applied.length > 0) console.log(`数据库升级了：${applied.join('、')}`);
        api.start();
        if (!check) worker.start();
        await Promise.race([
          Promise.all([api.whenReady(), check ? undefined : worker.whenReady()]),
          aborted(stop.signal),
        ]);
      }
      if (!stop.signal.aborted) {
        // 更新好的这一版真的用起来了，更新就算做完。从这里起，不管更新的命令还在不在，都不能再自动换回去。
        if (!check) await finishUpdate(home, programVersion());
        state.status = 'running';
        publish();
        console.log(`能用了：http://127.0.0.1:${state.port}`);
        // 上次没有下载成的，在旁边再试一次，不用等它。
        if (!check && isPackaged(home) && wantsSpeechModels(home)) {
          void ensureSpeechModels(home, { directory: speechDownloadsOf(home) });
        }
        await aborted(stop.signal);
      }
    }
  } catch (error) {
    console.error('启动时出错', error);
    giveUp(null, messageOf(error));
  }

  state.status = 'stopping';
  publish();
  console.log('正在停止');
  // 先停后台：它可能要等供应商回答，把结果记进数据库才退出，所以这时数据库还要一直看着，断了也要拉起来。
  await worker.stop('SIGTERM');
  await api.stop('SIGTERM', API_STOP_MS);
  await pool.end().catch(() => {});
  await database.stop('SIGINT');
  clearInterval(trimming);
  state.status = state.problem ? 'failed' : 'stopped';
  publish();
  console.log(state.problem ? `停下了：${state.problem.reason}` : '已经停止');
  // 一直拿着锁，到这个进程退出时由系统放开，别的命令看到放开了就是真的停了。
  process.on('exit', () => lock.release());
  return 0;
}

type Launch = (signal: AbortSignal) => Promise<ChildProcess | null>;
type Ready = (child: ChildProcess) => Promise<void>;

/** 打开日志交给新的进程，自己不用一直开着。 */
async function withLog<T>(home: Home, name: LogName, use: (log: number) => T | Promise<T>) {
  const log = await openLog(home, name);
  try {
    return await use(log);
  } finally {
    closeSync(log);
  }
}

/** 等它能用。先中断了就返回 false。 */
async function isReadyBefore(part: Part, signal: AbortSignal): Promise<boolean> {
  await Promise.race([part.whenReady(), aborted(signal)]);
  return !signal.aborted;
}

/** 用旧程序打开被新程序升级过的数据库，会读错、写坏。 */
async function refuseNewerDatabase(db: ReturnType<typeof createDatabase>): Promise<void> {
  const unknown = await findUnknownMigrations(db);
  if (unknown.length === 0) return;
  throw new Problem(
    `数据库比这份程序新，里面有它不认识的改动（${unknown.join('、')}）。请换成更新的程序，数据没有动过`,
  );
}

function aborted(signal: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  if (signal.aborted) resolve();
  signal.addEventListener('abort', () => resolve(), { once: true });
  return promise;
}

/** 反复检查，直到能用，或者它退出了。数据库断开的时间不算，那不是它的问题。 */
async function within(
  child: ChildProcess,
  database: Part,
  check: () => Promise<boolean>,
): Promise<void> {
  let waited = 0;
  while (child.exitCode === null && child.signalCode === null) {
    if (await check().catch(() => false)) return;
    await sleep(100);
    if (database.isReady) waited += 100;
    if (waited > READY_WITHIN_MS) throw new Error(`${READY_WITHIN_MS / 1000} 秒还不能用`);
  }
}

/** 用上次记住的端口。被别的程序占了就换一个，记下来，并说清楚。 */
async function choosePort(home: Home, state: State): Promise<number> {
  const settings = readSettings(home);
  const wanted = settings.port ?? DEFAULT_PORT;
  const port = (await isPortTaken(wanted)) ? await findPort(wanted + 1) : wanted;
  if (port !== wanted) {
    state.portNote = `${wanted} 端口被别的程序占着，换成了 ${port}，以后一直用它`;
    console.log(state.portNote);
  }
  if (port !== settings.port) saveSettings(home, { ...settings, port });
  state.port = port;
  return port;
}

async function temporaryPort(state: State): Promise<number> {
  state.port = await freePort();
  return state.port;
}

/** 上次记下的这个进程还在不在。编号会重复使用，所以还要核对开始时间。 */
export async function isStillThere(part: PartState | undefined): Promise<boolean> {
  return Boolean(part?.identity && (await startTimeOf(part.pid)) === part.identity);
}

/** 管理进程被强行结束之后，还留在那里的网页服务和后台任务进程。 */
export async function findServices(state: State | null): Promise<number[]> {
  const found: number[] = [];
  for (const service of servicesIn(state)) {
    if (await isStillThere(service)) found.push(service.pid);
  }
  return found;
}

/** 同上，加上数据库。 */
export async function findLeftovers(home: Home, state: State | null): Promise<number[]> {
  const found = await findServices(state);
  const postmaster = existsSync(home.database) ? await findPostmaster(home.database) : null;
  return postmaster ? [...found, postmaster] : found;
}

/**
 * 管理进程上次被强行结束时，它管的几个可能还在。请它们停下，数据库马上停好、由我们重新启动；另外两个等数据
 * 库好了再等它们退出，因为后台任务进程可能要先把结果存进去。
 */
async function askLeftoversToStop(home: Home, before: readonly Leftover[]) {
  const services: Leftover[] = [];
  for (const service of before) {
    if (!(await isStillThere(service))) continue;
    console.log(`上次的${PART_LABELS[service.name]}（${service.pid}）还在，请它先停下`);
    signalTo(service.pid, 'SIGTERM');
    services.push(service);
  }
  const postmaster = await findPostmaster(home.database);
  if (postmaster) {
    console.log(`上次的数据库（${postmaster}）还在，先停好`);
    await stopPostmaster(postmaster);
  }
  return {
    services,
    async finish() {
      for (const { name, pid } of services) {
        // 后台任务进程一直等；网页服务手上没有不能丢的，太久就强行结束。
        const exited = await waitForExit(pid, name === 'api' ? API_STOP_MS : undefined);
        if (exited) continue;
        signalTo(pid, 'SIGKILL');
        await waitForExit(pid);
      }
    },
  };
}
