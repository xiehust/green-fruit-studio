import { execFile } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // 只有 ESRCH 表示没有这个进程。没有权限时，进程是在的，只是别人的。
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * 进程的开始时间，没有这个进程时返回 null。编号会重复使用，编号加上开始时间才认得出是不是同一个。
 *
 * Linux 上读内核记的，精确到百分之一秒，从开机算起，所以要加上这次开机的编号。Mac 上只有 ps 写的，精确到秒。
 */
export async function startTimeOf(pid: number): Promise<string | null> {
  if (process.platform === 'linux') {
    const [stat, boot] = await Promise.all([
      readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null),
      readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
    ]);
    // 第二项是程序的名字，里面可能有空格和括号，所以从最后一个括号往后数。开始时间是第 22 项。
    const ticks = stat?.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    return ticks ? `${boot.trim()} ${ticks}` : null;
  }
  const options = { env: { PATH: process.env.PATH, LC_ALL: 'C', TZ: 'UTC' } };
  const { stdout } = await run('ps', ['-o', 'lstart=', '-p', String(pid)], options).catch(() => ({
    stdout: '',
  }));
  return stdout.trim() || null;
}

/** 进程现在的目录。不是自己的进程，或者查不到时返回 null。 */
export async function directoryOfProcess(pid: number): Promise<string | null> {
  if (process.platform === 'linux') {
    return realpath(`/proc/${pid}/cwd`).catch(() => null);
  }
  const { stdout } = await run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']).catch(() => ({
    stdout: '',
  }));
  return /^n(.+)$/m.exec(stdout)?.[1] ?? null;
}

/** 等它结束。到时间还没有结束就返回 false。 */
export async function waitForExit(pid: number, timeoutMs = Number.POSITIVE_INFINITY) {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid)) {
    if (Date.now() > deadline) return false;
    await sleep(50);
  }
  return true;
}

export function signalTo(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}
