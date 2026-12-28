import type { Database } from '@green-fruit/db';
import type { MediaStore } from '@green-fruit/media';
import type { Kysely } from 'kysely';
import { violatesForeignKey } from './database-errors.ts';

/** 刚写好、还没来得及加记录的文件不能删，所以只处理一天以前的。 */
const MIN_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * 清理两种没用的媒体文件：不再使用、也没有进过定稿或任务的；写入中断后留下的没有记录的文件。
 * 先删记录再删文件，中断后再执行一次即可。
 */
export async function cleanMedia(
  db: Kysely<Database>,
  media: MediaStore,
  { remove, now = new Date() }: { remove: boolean; now?: Date },
) {
  const before = new Date(now.getTime() - MIN_AGE_MS);
  // 先列文件再查记录：查记录时，这些文件的记录要么已经有了，要么不会再有。
  const files = await media.listOlderThan(before);

  const candidates = await db
    .selectFrom('media_files as media')
    .select('media.id')
    .where('media.created_at', '<', before)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('reference_images as image')
            .select('image.media_id')
            .whereRef('image.media_id', '=', 'media.id'),
        ),
      ),
    )
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('approved_reference_images as image')
            .select('image.media_id')
            .whereRef('image.media_id', '=', 'media.id'),
        ),
      ),
    )
    // 任务用过的素材，以及生成的配音和视频，都是花了钱的，一直保留。
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('job_files as file')
            .select('file.media_id')
            .whereRef('file.media_id', '=', 'media.id'),
        ),
      ),
    )
    // 由它处理得到的文件还在时，原图也要留着。
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('media_files as derived')
            .select('derived.id')
            .whereRef('derived.derived_from', '=', 'media.id'),
        ),
      ),
    )
    .execute();
  let unused = 0;
  for (const { id } of candidates) {
    if (remove && !(await deleteRecord(db, id))) continue;
    if (remove) await media.remove(id);
    unused += 1;
  }

  const records = await db.selectFrom('media_files').select('id').execute();
  const known = new Set([...records, ...candidates].map(({ id }) => id));
  const withoutRecord = files.filter((id) => !known.has(id));
  if (remove) for (const id of withoutRecord) await media.remove(id);
  return { unused, withoutRecord: withoutRecord.length };
}

/** 上面没有查到、但仍有外键引用的记录，由数据库拦住，保留不删。 */
async function deleteRecord(db: Kysely<Database>, id: string): Promise<boolean> {
  try {
    await db.deleteFrom('media_files').where('id', '=', id).execute();
    return true;
  } catch (error) {
    if (violatesForeignKey(error)) return false;
    throw error;
  }
}
