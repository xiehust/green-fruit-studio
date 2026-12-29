import { ApiError } from './errors.ts';

/**
 * 候选都是新的在前，编号却按生成的先后，和网页上写的一样。主人说“用候选 2”时，两边说的才是同一个。
 */
export const numbered = <T>(candidates: readonly T[]): [number, T][] =>
  candidates.map((candidate, index) => [candidates.length - index, candidate]);

/** 编号和候选要对得上：只看编号，有一个晚一点才做好的插进来，后面的就都变了。 */
export function requireNumber(
  candidates: readonly { jobId: string }[],
  { jobId, number }: { jobId: string; number: number | null },
  where: string,
): void {
  const found = numbered(candidates).find(([, one]) => one.jobId === jobId);
  if (found?.[0] === number) return;
  const message = found
    ? `${where}里，这个 jobId 现在是候选 ${found[0]}，不是候选 ${number ?? '（没有填）'}。重新看一遍，和主人说的编号对上再选`
    : `${where}里没有这个候选`;
  throw new ApiError(409, 'not_ready', message);
}
