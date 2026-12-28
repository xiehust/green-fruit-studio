import { isNameTaken, nameTaken } from './database-errors.ts';
import type { ApiError } from './errors.ts';

/**
 * 按请求编号新建，重试时返回第一次建好的那一个。
 * insert 要带 on conflict (request_id) do nothing，已经建过时返回 undefined。
 */
export async function createOnce<Row>(
  what: string,
  insert: () => Promise<Row | undefined>,
  findExisting: () => Promise<Row | undefined>,
  explainNameTaken: () => Promise<ApiError> = async () => nameTaken(what),
): Promise<{ row: Row; created: boolean }> {
  let nameProblem: unknown;
  const inserted = await insert().catch((error) => {
    // 同一个请求同时到达两次时，后到的可能先撞上同名约束，所以还要看是不是自己建的。
    if (!isNameTaken(error)) throw error;
    nameProblem = error;
    return undefined;
  });
  if (inserted) return { row: inserted, created: true };
  const existing = await findExisting();
  if (existing) return { row: existing, created: false };
  if (nameProblem) throw await explainNameTaken();
  throw new Error(`新建${what}没有写入，也找不到已有的记录`);
}
