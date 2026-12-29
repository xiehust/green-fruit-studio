/** 可以直接给人看的问题：写明是什么、该怎么办。其余的错误都当成程序的毛病，会带上细节。 */
export class Problem extends Error {}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** 在提问时按了 Ctrl+C。 */
export const isAborted = (error: unknown) => error instanceof Error && error.name === 'AbortError';

/** 磁盘满了。数据库的错误码是 53100，它的程序只写一句英文。 */
export function isDiskFull(error: unknown): boolean {
  const { code } = error as { code?: unknown };
  return (
    code === 'ENOSPC' ||
    code === 'EDQUOT' ||
    code === '53100' ||
    /No space left on device|Disk quota exceeded/.test(messageOf(error))
  );
}

export const isForbidden = (error: unknown) =>
  ['EACCES', 'EPERM'].includes(String((error as { code?: unknown }).code));
