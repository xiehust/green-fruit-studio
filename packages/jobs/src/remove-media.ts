import type { Database } from '@green-fruit/db';
import type { MediaStore } from '@green-fruit/media';
import { type Kysely, sql } from 'kysely';

/**
 * 这些文件里，没有任何记录引用的。文件只会被两张表直接引用：media_files 和 received_results，
 * 其他表都通过外键引用 media_files。
 *
 * 必须在同一条查询里核对两张表。人确认“能用”时，引用会从一张表移到另一张，分两次读可能两次都看不到。
 */
export async function findUnreferenced(db: Kysely<Database>, ids: string[]): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`
    select file.id from unnest(${ids}::uuid[]) as file (id)
    where not exists (select from media_files where media_files.id = file.id)
      and not exists (select from received_results where received_results.media_id = file.id)
  `.execute(db);
  return rows.map(({ id }) => id);
}

/**
 * 删除媒体文件的唯一入口：删之前马上核对，有记录引用就不删，查不出来时报错，也不删。
 * 多留一个文件，以后还能清理；删错了，付过钱的结果就找不回来。
 */
export async function removeIfUnreferenced(
  db: Kysely<Database>,
  media: MediaStore,
  id: string,
): Promise<boolean> {
  const [unreferenced] = await findUnreferenced(db, [id]);
  if (!unreferenced) return false;
  await media.remove(id);
  return true;
}
