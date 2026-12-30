import { constants } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, open, readdir, rm } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { sha256Of } from './download.ts';
import { describeBytes, freeBytes, syncDirectory } from './files.ts';
import { Problem } from './problem.ts';

/** 每个文件多大、校验值是多少。路径是相对的，用 / 隔开。 */
export type FileList = Record<string, { bytes: number; sha256: string }>;

/** 正在用着的目录，走到之前可能刚好删掉了。真的少了什么，复制之后核对时会发现。 */
function ignoreMissing(error: NodeJS.ErrnoException): never[] {
  if (error.code === 'ENOENT') return [];
  throw error;
}

/** 目录里全部的文件。遇到不是文件也不是目录的就停下，不能悄悄漏掉。 */
export async function listFiles(root: string, skip: (path: string) => boolean = () => false) {
  const files: string[] = [];
  const directories: string[] = [];
  const visit = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(ignoreMissing)) {
      const path = join(directory, entry.name);
      const name = relative(root, path);
      if (skip(name)) continue;
      if (entry.isDirectory()) {
        directories.push(name);
        await visit(path);
      } else if (entry.isFile()) {
        files.push(name);
      } else {
        throw new Problem(`${path} 不是普通的文件，不能复制`);
      }
    }
  };
  await visit(root);
  return { files: files.toSorted(), directories };
}

export async function sizeOfAll(root: string, files: string[]): Promise<number> {
  let sum = 0;
  for (const file of files) {
    // 正在用着的目录，列出来之后可能刚好删掉了。
    sum += await lstat(join(root, file)).then(
      ({ size }) => size,
      () => 0,
    );
  }
  return sum;
}

/** 复制之前先看放不放得下，留一些余地。 */
export function requireSpace(path: string, bytes: number, what: string): void {
  const free = freeBytes(path);
  const needed = bytes + 200 * 1024 ** 2;
  if (free >= needed) return;
  throw new Problem(
    `磁盘空间不够${what}：要 ${describeBytes(needed)}，只剩 ${describeBytes(free)}。请先腾出一些空间`,
  );
}

interface CopyOptions {
  /** 这些不复制。 */
  skip?: (path: string) => boolean;
  /**
   * 这些写好之后不会再改，可以只多记一个名字，不多占空间。两边不在同一个磁盘时照样复制。
   */
  share?: (path: string) => boolean;
  /** 应该是什么样。原来的和它对不上就停下。 */
  expected?: FileList;
}

/**
 * 把整个目录复制过去，每个文件都重新读一遍，和原来的校验值一样才算。空的目录也要有，PostgreSQL 缺了它们会起
 * 不来。
 */
export async function copyAll(
  from: string,
  to: string,
  { skip, share = () => false, expected }: CopyOptions = {},
): Promise<FileList> {
  const { files, directories } = await listFiles(from, skip);
  if (expected) {
    const missing = Object.keys(expected).find((path) => !files.includes(path));
    if (missing) throw new Problem(`${join(from, missing)} 不见了`);
  }
  await mkdir(to, { recursive: true, mode: 0o700 });
  for (const path of directories) await mkdir(join(to, path), { recursive: true, mode: 0o700 });
  const list: FileList = {};
  const copyOne = async (path: string) => {
    const [source, target] = [join(from, path), join(to, path)];
    const sha256 = await sha256Of(source);
    const { size: bytes } = await lstat(source);
    const wanted = expected?.[path];
    if (expected && !wanted) throw new Problem(`${source} 是多出来的，备份时没有它`);
    if (wanted && wanted.sha256 !== sha256) throw new Problem(`${source} 和备份时不一样，可能坏了`);
    list[path] = { bytes, sha256 };
    if (share(path) && (await tryLink(source, target))) return;
    // 有的磁盘能只复制一个记号，改动时才真的分开。
    await copyFile(source, target, constants.COPYFILE_FICLONE);
    await chmod(target, 0o600);
    await sync(target);
    if ((await sha256Of(target)) !== sha256) {
      throw new Problem(`${target} 复制之后和原来的不一样，磁盘可能有问题`);
    }
  };
  // 几个一起，不然小文件多的时候很慢。
  const waiting = files.values();
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (const path of waiting) await copyOne(path);
    }),
  );
  for (const path of ['.', ...directories]) syncDirectory(join(to, path));
  syncDirectory(dirname(to));
  return list;
}

async function tryLink(source: string, target: string): Promise<boolean> {
  return link(source, target).then(
    () => true,
    () => false,
  );
}

export async function sync(path: string): Promise<void> {
  const file = await open(path, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

export const removeAll = (path: string) =>
  rm(path, { recursive: true, force: true, maxRetries: 5 });
