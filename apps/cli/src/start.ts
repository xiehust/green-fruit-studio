import { spawn } from 'node:child_process';
import { closeSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describeBytes, FULL_DISK_BYTES, freeBytes } from './files.ts';
import { type Home, PROGRAM_ROOT } from './home.ts';
import { readLocal } from './local-web.ts';
import { isStudioLocked, lockStudio } from './lock.ts';
import { lastLines, logPath, openLog, readFrom, sizeOf } from './logs.ts';
import { refuseIfMoved } from './moved.ts';
import { checkSocketPath, hasPostgres } from './postgres.ts';
import { messageOf, Problem } from './problem.ts';
import { isAlive, waitForExit } from './processes.ts';
import { passedEnv, readSettings, saveSettings } from './settings.ts';
import { PART_LABELS, readState, type State } from './state.ts';
import { ALREADY_RUNNING, findLeftovers } from './supervisor.ts';

/** 换数据的途中断电时，data 可能暂时不在，但记着要接着做什么。 */
export const isInstalled = (home: Home) =>
  (existsSync(home.database) && existsSync(home.secrets)) || existsSync(home.pending);

export function requireInstalled(home: Home): void {
  if (isInstalled(home)) return;
  throw new Problem(`${home.root} 里还没有装好 studio。请先执行 install.sh`);
}

/** 用哪一份程序启动。 */
export interface Launcher {
  /** 程序的目录，例如 programs/<版本>。 */
  root: string;
  node: string;
}
const THIS: Launcher = { root: PROGRAM_ROOT, node: process.execPath };

/**
 * 启动，能用了才返回。已经在运行时什么都不做。调用的人要先用 withOperation 排队。
 */
export async function start(
  home: Home,
  {
    port,
    onWait = () => {},
    launcher = THIS,
    check = false,
  }: {
    port?: number | undefined;
    onWait?: OnWait;
    launcher?: Launcher;
    /** 只检查能不能用：不启动后台，网页用一个临时的端口。更新时用。 */
    check?: boolean;
  } = {},
): Promise<State> {
  requireInstalled(home);
  refuseIfMoved(home);
  checkSocketPath(home);
  if (!hasPostgres(home)) {
    throw new Problem(`${home.tools} 里缺了数据库的程序。执行 gfs setup 会补上，作品不受影响`);
  }
  if (isStudioLocked(home)) {
    const state = await waitUntilSettled(home, onWait);
    if (state?.status === 'running') {
      if (port && port !== state.port) {
        throw new Problem(`已经在运行，端口是 ${state.port}。要换端口，先执行 gfs stop`);
      }
      if (state.port && !(await isWebHealthy(state.port, 15_000))) throw new Problem(UNHEALTHY);
      return state;
    }
  }
  const free = freeBytes(home.root);
  if (free < FULL_DISK_BYTES) {
    throw new Problem(
      `磁盘快满了，只剩 ${describeBytes(free)}，启动不了。请先腾出一些空间，再执行 gfs start。作品都还在`,
    );
  }
  if (port) saveSettings(home, { ...readSettings(home), port });

  const before = readState(home)?.startedAt;
  const log = await openLog(home, 'gfs');
  const logFrom = sizeOf(logPath(home, 'gfs'));
  const main = join(launcher.root, 'apps/cli/src/main.ts');
  const child = spawn(launcher.node, [main, 'supervise', ...(check ? ['--check'] : [])], {
    cwd: launcher.root,
    env: { ...passedEnv(), GREEN_FRUIT_HOME: home.root },
    // 单独成一组，和这个终端无关：关掉窗口、断开 SSH 都不影响它。
    detached: true,
    stdio: ['ignore', log, log],
  });
  closeSync(log);
  child.unref();
  const tell = everyFewSeconds(onWait);
  while (true) {
    const state = readState(home);
    tell(state?.waiting ?? '还没有启动好');
    const isNew = state !== null && state.startedAt !== before;
    if (isNew && state.status === 'running') return state;
    const exited = child.exitCode !== null || child.signalCode !== null;
    if (isNew && state.status === 'failed' && exited) throw new Problem(describeProblem(state));
    if (exited) {
      // 刚好有别的办法同时启动了。
      if (child.exitCode === ALREADY_RUNNING) return start(home, { launcher, check });
      if (isNew && state.status === 'stopped') throw new Problem('启动到一半，被要求停下了');
      const text = lastLines(readFrom(logPath(home, 'gfs'), logFrom), 5);
      throw new Problem(`没有启动成功。最后的日志是：\n${text}`);
    }
    await sleep(50);
  }
}

/**
 * 停下做一件事，原来在运行的，做完再启动，做坏了也一样。做的时候拿着锁，谁也启动不了。返回做好的结果，和现在
 * 有没有在运行。undo：做好之后却启动不了时怎样换回来，换好再启动。
 */
export async function whileStopped<T>(
  home: Home,
  action: () => Promise<T>,
  options?: Parameters<typeof stop>[1],
  undo?: () => Promise<void>,
): Promise<{ result: T; state: State | null }> {
  const wasRunning = await stop(home, options);
  let result: T;
  try {
    result = await whileLocked(home, action);
  } catch (error) {
    if (!wasRunning) throw error;
    await start(home).catch((problem) => {
      throw new Problem(`${messageOf(error)}\n现在也启动不了：${messageOf(problem)}`, {
        cause: error,
      });
    });
    throw error;
  }
  if (!wasRunning) return { result, state: null };
  try {
    return { result, state: await start(home) };
  } catch (error) {
    if (!undo) throw error;
    await stop(home);
    await whileLocked(home, undo);
    await start(home);
    throw new Problem(`启动不了，已经换回原来的，正在运行。原因：${messageOf(error)}`, {
      cause: error,
    });
  }
}

/** 已经停下了，拿着锁做一件事，做的时候谁也启动不了。 */
export async function whileLocked<T>(home: Home, action: () => Promise<T>): Promise<T> {
  const lock = lockStudio(home);
  if (!lock) throw new Problem('刚停下，又被启动了。请再试一次');
  try {
    return await action();
  } finally {
    lock.release();
  }
}

/** 等的时候每隔几秒说一次在等什么。 */
export type OnWait = (what: string, seconds: number) => void;

function everyFewSeconds(onWait: OnWait): (what: string) => void {
  const from = Date.now();
  let told = from;
  return (what) => {
    if (Date.now() - told < 5000) return;
    told = Date.now();
    onWait(what, Math.round((told - from) / 1000));
  };
}

/** 管理进程还拿着锁，却没有留下编号，或者留下的已经不对。 */
export const isLost = (state: State | null) => !state || !isAlive(state.pid);
export const describeLost = (home: Home) =>
  `还在运行，但是找不到它的编号，可能 ${home.state} 被删掉了。请执行 pkill -TERM -f "cli/src/main.ts supervise"，等它停好，再试一次。这一条会把你这个用户的几份 studio 都停下，数据不受影响`;

/** 刚启动、刚要停的那一会儿也可能对不上，所以过 10 秒才算。 */
function watchForLost(home: Home) {
  let since = Date.now();
  return {
    check(state: State | null) {
      if (!isLost(state)) since = Date.now();
      if (Date.now() - since > 10_000) throw new Problem(describeLost(home));
    },
  };
}

/**
 * 正在运行的那一套网页能不能用。数据库的 socket 被删掉之类的时候，几个进程都在，网页却打不开。刚好在重新拉起
 * 来的，多等一会儿。
 */
export async function isWebHealthy(port: number, waitMs = 0): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  while (true) {
    const answer = await readLocal(port, '/api/health').catch(() => null);
    if (answer?.status === 200) return true;
    if (Date.now() > deadline) return false;
    await sleep(500);
  }
}
export const UNHEALTHY = '在运行，但是网页打不开。请先执行 gfs stop，再执行 gfs start。作品都还在';

/** 停的时候在等什么，照后台自己说的写，它没有说就不猜。 */
export function describeStopping(home: Home): string {
  const log = readFrom(logPath(home, 'worker'), 0);
  const said = log.slice(Math.max(0, log.lastIndexOf('后台任务进程已启动')));
  if (/个请求在等供应商的结果/.test(said)) {
    return '后台在等供应商回答一份已经提交的请求，记下来才停，免得漏记已经花掉的钱';
  }
  if (/个结果已经拿到，但数据库连不上/.test(said)) {
    return '后台拿到了结果，还没有存进数据库，存好才停';
  }
  return '还没有全部停好';
}

/** 正在启动或正在停止时，等它有结果。 */
async function waitUntilSettled(home: Home, onWait: OnWait): Promise<State | null> {
  const tell = everyFewSeconds(onWait);
  const lost = watchForLost(home);
  while (true) {
    const state = readState(home);
    lost.check(state);
    tell(
      state?.waiting ?? (state?.status === 'stopping' ? describeStopping(home) : '还没有启动好'),
    );
    if (!isStudioLocked(home)) return null;
    if (state?.status === 'running') return state;
    await sleep(100);
  }
}

export function describeProblem({ problem }: Pick<State, 'problem'>): string {
  if (!problem) return '停下了，没有留下原因';
  return problem.part
    ? `${PART_LABELS[problem.part]}起不来，所以全部停下了。${problem.reason}`
    : `没有启动成功：${problem.reason}`;
}

/**
 * 停下，全部退出了才返回。后台任务进程可能正在等供应商回答一份已经花了钱的请求，要等它记下来，所以没有时间
 * 限制；onWait 每隔几秒说一次在等什么。原来就没有在运行时返回 false。
 */
export async function stop(
  home: Home,
  { onWait = () => {} }: { onWait?: OnWait } = {},
): Promise<boolean> {
  if (!isStudioLocked(home)) {
    // 管理进程没有了，它管的几个可能还在。后台可能还拿着结果，要有数据库才存得下，所以先好好启动，再停。
    if ((await findLeftovers(home, readState(home))).length === 0) return false;
    await start(home, { onWait });
  }
  const tell = everyFewSeconds(onWait);
  let asked = 0;
  const lost = watchForLost(home);
  while (isStudioLocked(home)) {
    const state = readState(home);
    if (state && state.pid !== asked) {
      asked = state.pid;
      try {
        process.kill(state.pid, 'SIGTERM');
      } catch (error) {
        // 刚好自己退出了。
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
    lost.check(state);
    tell(describeStopping(home));
    await sleep(50);
  }
  // 锁放开之后，管理进程还要一小会儿才真的退出。
  if (asked) await waitForExit(asked, 5000);
  return true;
}
