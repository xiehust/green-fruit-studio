import { existsSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { removeAll } from './copy.ts';
import { readIfExists, replaceFile, syncDirectory } from './files.ts';
import type { Home } from './home.ts';
import { Problem } from './problem.ts';

/** 一份程序：在 programs 里叫什么，用哪个 Node 执行，后者写成相对安装目录的路径。 */
const programSchema = z.object({ version: z.string(), node: z.string() });
export type Program = z.infer<typeof programSchema>;

const pendingSchema = z.discriminatedUnion('kind', [
  /** incoming 已经准备好，要换成正式的数据。现在的挪到 aside。 */
  z.object({
    kind: z.literal('swap'),
    aside: z.string(),
    /** 换好之后，挪开的那一份还留不留。 */
    keepAside: z.boolean(),
    /** 不用 incoming，直接把这一份挪过来当作数据，不用再占一份空间。 */
    from: z.string().optional(),
  }),
  /**
   * 正在更新。changing：可能已经换了程序、升级了数据库，但后台没有启动过。starting：新版的后台可能已经启动，
   * 可能提交过任务。
   */
  z.object({
    kind: z.literal('update'),
    step: z.enum(['changing', 'starting']),
    from: programSchema,
    to: programSchema,
    backup: z.string(),
    /** 已经决定换回来，正在换。中断之后接着换，不再试新的一版。 */
    undoing: z.boolean().optional(),
  }),
]);
export type Pending = z.infer<typeof pendingSchema>;
type Swap = Omit<Extract<Pending, { kind: 'swap' }>, 'kind'>;
export type PendingUpdate = Extract<Pending, { kind: 'update' }>;

/** 上次做到一半的事。要能被新旧两版程序都读懂，所以只能加可选的内容，不能改掉原来的。 */
export function readPending(home: Home): Pending | null {
  const content = readIfExists(home.pending);
  if (content === null) return null;
  try {
    return pendingSchema.parse(JSON.parse(content));
  } catch {
    throw new Problem(
      `${home.pending} 的内容看不懂，不知道上次做到哪一步，所以不能接着做。数据都还在，请把 gfs logs 的内容和这个文件发给给你安装包的人`,
    );
  }
}

export const writePending = (home: Home, pending: Pending) =>
  replaceFile(home.pending, `${JSON.stringify(pending, null, 2)}\n`);

export async function clearPending(home: Home): Promise<void> {
  await rm(home.pending, { force: true });
  syncDirectory(home.root);
}

/** 由管理进程在全部能用之后调用。不是正在更新到这一版的，什么都不做。 */
export async function finishUpdate(home: Home, version: string): Promise<void> {
  const pending = readPending(home);
  if (pending?.kind !== 'update' || pending.step !== 'starting') return;
  if (pending.to.version === version) await clearPending(home);
}

/**
 * 把准备好的一份换成正式的数据。先记下要做什么再改名，改名之间断电也能接着做完，不会没有数据，也不会两份混在
 * 一起。调用的人要保证没有在运行。
 */
export async function swapData(home: Home, swap: Swap): Promise<void> {
  writePending(home, { kind: 'swap', ...swap });
  await finishSwap(home, swap);
}

export async function finishSwap(home: Home, { aside, keepAside, from }: Swap): Promise<void> {
  if (from !== undefined && existsSync(from)) {
    await removeAll(home.incoming);
    await rename(from, home.incoming);
    syncDirectory(dirname(from));
    syncDirectory(home.root);
  }
  // incoming 还在，就是还没有换完；data 不在，就是刚挪开、还没有换进来。
  if (existsSync(home.incoming)) {
    if (existsSync(home.data)) await rename(home.data, aside);
    syncDirectory(home.root);
    await rename(home.incoming, home.data);
    // 挪过来的是备份时，里面还有它的说明。
    await rm(join(home.data, 'backup.json'), { force: true });
    syncDirectory(home.root);
  }
  if (!keepAside) await removeAll(aside);
  await clearPending(home);
}

/** 给挪开的数据、备份起名字用，例如 20261229-153012，按本地时间。已经有了就在后面加数字。 */
export function stampOf(time = new Date()): string {
  const two = (value: number) => String(value).padStart(2, '0');
  const day = `${time.getFullYear()}${two(time.getMonth() + 1)}${two(time.getDate())}`;
  return `${day}-${two(time.getHours())}${two(time.getMinutes())}${two(time.getSeconds())}`;
}

export function freshPath(path: string): string {
  for (let number = 1; ; number += 1) {
    const candidate = number === 1 ? path : `${path}-${number}`;
    if (!existsSync(candidate)) return candidate;
  }
}
