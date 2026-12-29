import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { copyFile, mkdir, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Home } from './home.ts';
import { Problem } from './problem.ts';

export const LOG_NAMES = ['gfs', 'database', 'api', 'worker'] as const;
export type LogName = (typeof LOG_NAMES)[number];

export const logPath = (home: Home, name: LogName) => join(home.logs, `${name}.log`);

/** 接在后面写。进程直接写进文件，管理进程自己退出时，它们还能接着写。 */
export async function openLog(home: Home, name: LogName): Promise<number> {
  await mkdir(home.logs, { recursive: true, mode: 0o700 });
  return openSync(logPath(home, name), 'a', 0o600);
}

export function sizeOf(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
}

const LOG_MAX_BYTES = 10 * 1024 * 1024;

/** 太长时留一份旧的，再从头写。都是接在后面写的，清空之后会从头开始。 */
export async function trimLogs(home: Home): Promise<void> {
  for (const name of LOG_NAMES) {
    const path = logPath(home, name);
    if (sizeOf(path) < LOG_MAX_BYTES) continue;
    await copyFile(path, `${path}.old`);
    await truncate(path);
  }
}

/** 从 from 开始的内容，最多读最后 max 个字节。 */
export function readFrom(path: string, from: number, max = 64 * 1024): string {
  const size = sizeOf(path);
  const start = Math.max(size < from ? 0 : from, size - max);
  if (size <= start) return '';
  const file = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(size - start);
    return buffer.toString('utf8', 0, readSync(file, buffer, 0, buffer.length, start));
  } finally {
    closeSync(file);
  }
}

export const lastLines = (text: string, count: number) =>
  text.trimEnd().split('\n').filter(Boolean).slice(-count).join('\n');

/** 显示日志。follow 时一直显示新的，直到按 Ctrl+C。 */
export async function showLogs(
  home: Home,
  names: readonly LogName[],
  { follow, say = console.log }: { follow: boolean; say?: (text: string) => void },
): Promise<void> {
  const shown = new Map<LogName, number>();
  for (const name of names) {
    const path = logPath(home, name);
    shown.set(name, sizeOf(path));
    const text = lastLines(readFrom(path, 0), names.length === 1 ? 200 : 30);
    say(`── ${name}（${path}）\n${text || '还没有内容'}\n`);
  }
  while (follow) {
    await sleep(500);
    for (const name of names) {
      const path = logPath(home, name);
      const text = readFrom(path, shown.get(name) ?? 0);
      shown.set(name, sizeOf(path));
      if (text)
        say(names.length === 1 ? text.trimEnd() : text.trimEnd().replace(/^/gm, `${name}  `));
    }
  }
}

export function logNamesOf(words: readonly string[]): readonly LogName[] {
  if (words.length === 0) return LOG_NAMES;
  return words.map((word) => {
    const found = LOG_NAMES.find((name) => name === word);
    if (!found) throw new Problem(`没有叫 ${word} 的日志。可以看的有：${LOG_NAMES.join('、')}`);
    return found;
  });
}
