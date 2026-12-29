import { spawn } from 'node:child_process';
import { closeSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describeBytes, FULL_DISK_BYTES, freeBytes } from './files.ts';
import { type Home, PROGRAM_ROOT } from './home.ts';
import { isStudioLocked } from './lock.ts';
import { lastLines, logPath, openLog, readFrom, sizeOf } from './logs.ts';
import { checkSocketPath, hasPostgres } from './postgres.ts';
import { Problem } from './problem.ts';
import { waitForExit } from './processes.ts';
import { passedEnv, readSettings, saveSettings } from './settings.ts';
import { PART_LABELS, readState, type State } from './state.ts';
import { ALREADY_RUNNING, findLeftovers } from './supervisor.ts';

export const isInstalled = (home: Home) => existsSync(home.database) && existsSync(home.secrets);

export function requireInstalled(home: Home): void {
  if (isInstalled(home)) return;
  throw new Problem(`${home.root} 里还没有装好 studio。请先执行 install.sh`);
}

/**
 * 启动，能用了才返回。已经在运行时什么都不做。调用的人要先用 withOperation 排队。
 */
export async function start(
  home: Home,
  { port }: { port?: number | undefined } = {},
): Promise<State> {
  requireInstalled(home);
  checkSocketPath(home);
  if (!hasPostgres(home)) {
    throw new Problem(`${home.tools} 里缺了数据库的程序。执行 gfs setup 会补上，作品不受影响`);
  }
  if (isStudioLocked(home)) {
    const state = await waitUntilSettled(home);
    if (state?.status === 'running') {
      if (port && port !== state.port) {
        throw new Problem(`已经在运行，端口是 ${state.port}。要换端口，先执行 gfs stop`);
      }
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
  const child = spawn(process.execPath, [join(PROGRAM_ROOT, 'apps/cli/src/main.ts'), 'supervise'], {
    cwd: PROGRAM_ROOT,
    env: { ...passedEnv(), GREEN_FRUIT_HOME: home.root },
    // 单独成一组，和这个终端无关：关掉窗口、断开 SSH 都不影响它。
    detached: true,
    stdio: ['ignore', log, log],
  });
  closeSync(log);
  child.unref();
  while (true) {
    const state = readState(home);
    const isNew = state !== null && state.startedAt !== before;
    if (isNew && state.status === 'running') return state;
    const exited = child.exitCode !== null || child.signalCode !== null;
    if (isNew && state.status === 'failed' && exited) throw new Problem(describeProblem(state));
    if (exited) {
      // 刚好有别的办法同时启动了。
      if (child.exitCode === ALREADY_RUNNING) return start(home);
      if (isNew && state.status === 'stopped') throw new Problem('启动到一半，被要求停下了');
      const text = lastLines(readFrom(logPath(home, 'gfs'), logFrom), 5);
      throw new Problem(`没有启动成功。最后的日志是：\n${text}`);
    }
    await sleep(50);
  }
}

/** 正在启动或正在停止时，等它有结果。 */
async function waitUntilSettled(home: Home): Promise<State | null> {
  while (true) {
    const state = readState(home);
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
  { onWait = () => {} }: { onWait?: (seconds: number, state: State | null) => void } = {},
): Promise<boolean> {
  if (!isStudioLocked(home)) {
    // 管理进程没有了，它管的几个可能还在。后台可能还拿着结果，要有数据库才存得下，所以先好好启动，再停。
    if ((await findLeftovers(home, readState(home))).length === 0) return false;
    await start(home);
  }
  const from = Date.now();
  let asked = 0;
  let told = from;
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
    if (Date.now() - told > 5000) {
      told = Date.now();
      onWait(Math.round((told - from) / 1000), state);
    }
    await sleep(50);
  }
  // 锁放开之后，管理进程还要一小会儿才真的退出。
  if (asked) await waitForExit(asked, 5000);
  return true;
}
