import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';

/** 整个换掉一个小文件：要么是旧的，要么是新的，断电也不会只剩一半。只有自己能读，要能执行的写 0o700。 */
export function replaceFile(path: string, content: string, mode = 0o600): void {
  const unfinished = `${path}.${randomUUID()}`;
  try {
    const file = openSync(unfinished, 'wx', mode);
    try {
      writeFileSync(file, content);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(unfinished, path);
  } catch (error) {
    rmSync(unfinished, { force: true });
    throw error;
  }
  syncDirectory(dirname(path));
}

/** 改名和新建都记在目录里，目录也要落盘。 */
export function syncDirectory(path: string): void {
  const directory = openSync(path, 'r');
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}

/** 文件不存在时返回 null，别的错误照样抛出。 */
export function readIfExists(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** 这个目录所在的磁盘还能写多少字节。 */
export function freeBytes(path: string): number {
  const { bavail, bsize } = statfsSync(path);
  return bavail * bsize;
}

/** 剩下的比这还少，数据库就启动不了：它一次要占 16 MB 来记日志。 */
export const FULL_DISK_BYTES = 40 * 1024 ** 2;

/**
 * 在原来的位置上改写，不占新的空间。磁盘满了还要留下原因时用它。写到一半断电会坏，所以只能用在丢了也不
 * 要紧的文件上。
 */
export function overwriteFile(path: string, content: string): void {
  const bytes = Buffer.from(content);
  const file = openSync(path, 'r+');
  try {
    const padding = Buffer.alloc(Math.max(0, statSync(path).size - bytes.length), ' ');
    writeSync(file, Buffer.concat([bytes, padding]), 0, undefined, 0);
  } finally {
    closeSync(file);
  }
}

/** 磁盘剩下的比这还少，就提醒。 */
export const LOW_DISK_BYTES = 2 * 1024 ** 3;

export function describeBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.ceil(bytes / 1024 ** 2)} MB`;
}
