import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { readIfExists, replaceFile } from './files.ts';
import type { Home } from './home.ts';

export interface Lock {
  release(): void;
}

/** SQLite 说“已经有人锁住”时的错误号。 */
const BUSY = 5;

/**
 * 拿一把锁，已经有人拿着时返回 null。
 *
 * 用 SQLite 的文件锁：它就是系统的文件锁，拿着的程序无论怎么结束，系统都会马上放开，不用去猜留下的编号
 * 还算不算数。Node.js 没有直接用文件锁的办法，Linux 的 flock 命令 Mac 上又没有。
 */
function take(path: string): Lock | null {
  const file = new DatabaseSync(path, { timeout: 0 });
  try {
    // 平时会先写一个日志文件，磁盘满了就拿不到锁，也就停不下来。这里只用它的锁，什么都不用写。
    file.exec('pragma journal_mode = memory');
    file.exec('begin exclusive');
    return { release: () => file.close() };
  } catch (error) {
    file.close();
    if ((error as { errcode?: number }).errcode === BUSY) return null;
    throw error;
  }
}

/** 管理进程从启动到结束一直拿着。拿得到，就说明没有在运行。 */
export function lockStudio(home: Home): Lock | null {
  mkdirSync(home.run, { recursive: true, mode: 0o700 });
  return take(join(home.run, 'studio.lock'));
}

export function isStudioLocked(home: Home): boolean {
  const lock = lockStudio(home);
  lock?.release();
  return lock === null;
}

/**
 * 会改变状态的命令一次只做一个，例如启动和更新。别的窗口正在做时等它做完，不会各做一半。
 */
export async function withOperation<T>(
  home: Home,
  what: string,
  action: () => Promise<T>,
  { say = console.log }: { say?: (text: string) => void } = {},
): Promise<T> {
  mkdirSync(home.run, { recursive: true, mode: 0o700 });
  const name = join(home.run, 'operation.txt');
  let lock = take(join(home.run, 'operation.lock'));
  if (!lock) say(`另一个窗口正在${readIfExists(name) ?? '操作'}，等它做完`);
  while (!lock) {
    await sleep(200);
    lock = take(join(home.run, 'operation.lock'));
  }
  try {
    try {
      replaceFile(name, what);
    } catch {
      // 磁盘满了。只是别的窗口看不到在做什么。
    }
    return await action();
  } finally {
    lock.release();
  }
}
