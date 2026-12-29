import { ApiError } from './errors.ts';

/**
 * 候选都是新的在前，编号却按生成的先后，和网页上写的一样。主人说“用候选 2”时，两边说的才是同一个。
 */
export const numbered = <T>(candidates: readonly T[]): [number, T][] =>
  candidates.map((candidate, index) => [candidates.length - index, candidate]);

/**
 * 编号和候选要对得上，两样都空着是取消选用。只看编号，有一个晚一点才做好的插进来，后面的就都变了。对不上时让它去问
 * 主人：照原来的编号改选，选到的正好是刚插进来的那个。
 */
export function requireNumber(
  candidates: readonly { jobId: string }[],
  { jobId, number }: { jobId: string | null; number: number | null },
  where: string,
): void {
  if (jobId === null && number === null) return;
  if (jobId === null || number === null) {
    const message = `${where}的 jobId 和 number 要么都填，要么都填 null（取消选用）。没有改`;
    throw new ApiError(400, 'invalid_input', message);
  }
  const now = numbered(candidates).find(([, one]) => one.jobId === jobId)?.[0];
  if (now === number) return;
  const message = now
    ? `${where}的编号对不上，多半是刚又做好了一个，插在中间：你要选的这个现在是候选 ${now}，候选 ${number} 已经是另一个。没有选。先告诉主人多了一个、现在各是几号，问他要哪一个，不要自己改选候选 ${number}`
    : `${where}里没有这个候选`;
  throw new ApiError(409, 'not_ready', message);
}
