import { createHash } from 'node:crypto';

/**
 * 从内容算出一个编号，同样的内容总是同一个，所以同一个文件再交一次，得到的是已经有的那一份。写成第 8 版的 UUID，那一版
 * 就是留给自己算的。
 */
export function idOf(content: string): string {
  const hex = createHash('sha256').update(content).digest('hex');
  const parts = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
  ];
  return [...parts, hex.slice(20, 32)].join('-');
}
