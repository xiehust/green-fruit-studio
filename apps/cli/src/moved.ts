import { rm } from 'node:fs/promises';
import { z } from 'zod';
import { readIfExists, replaceFile, syncDirectory } from './files.ts';
import type { Home } from './home.ts';
import { Problem } from './problem.ts';

/*
 * 搬到别的电脑之后，这一套要停在那里：两边都开着会各改各的，还会各花各的钱。所以做好要搬走的那一份就记下来，之后
 * 不能直接启动，要主人写明还是用这一套。
 */

const movedSchema = z.object({
  at: z.iso.datetime(),
  /** 搬走的那一份放在哪里。 */
  backup: z.string(),
});
export type Moved = z.infer<typeof movedSchema>;

export const STAY = '--use-this-one';

export function readMoved(home: Home): Moved | null {
  const content = readIfExists(home.moved);
  if (content === null) return null;
  try {
    return movedSchema.parse(JSON.parse(content));
  } catch {
    // 有这个文件就是搬走了，读不出是什么时候也一样。
    return { at: new Date(0).toISOString(), backup: '' };
  }
}

export const markMoved = (home: Home, moved: Moved) =>
  replaceFile(home.moved, `${JSON.stringify(moved, null, 2)}\n`);

export async function clearMoved(home: Home): Promise<void> {
  await rm(home.moved, { force: true });
  syncDirectory(home.root);
}

/** 会启动它、或者往里面放新内容的，都先调用。 */
export function refuseIfMoved(home: Home): void {
  if (!readMoved(home)) return;
  throw new Problem(
    `这一套已经搬到别的电脑去了，所以没有启动。请用新电脑上的那一套。两边都用，会各改各的，也会各花各的钱。

没有搬成、还是要用这一套的，由主人自己决定（agent 要先问过主人）：
  gfs start ${STAY}`,
  );
}
