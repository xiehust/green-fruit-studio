import type { Database } from '@green-fruit/db';
import { findUnreferenced, removeIfUnreferenced } from '@green-fruit/jobs';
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
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('musics as music')
            .select('music.media_id')
            .whereRef('music.media_id', '=', 'media.id'),
        ),
      ),
    )
    // 导出好的成片，和正在导出的要用的。
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('exports as own')
            .select('own.media_id')
            .whereRef('own.media_id', '=', 'media.id'),
        ),
      ),
    )
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('export_files as file')
            .select('file.media_id')
            .whereRef('file.media_id', '=', 'media.id'),
        ),
      ),
    )
    // 从视频里取出来的声音，预演和成片要放。
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('heard_voices as heard')
            .select('heard.sound_id')
            .whereRef('heard.sound_id', '=', 'media.id'),
        ),
      ),
    )
    // 从歌里分出来的人声和伴奏。
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('song_details as song')
            .select('song.media_id')
            .where((eb) =>
              eb.or([
                eb('song.vocals_id', '=', eb.ref('media.id')),
                eb('song.accompaniment_id', '=', eb.ref('media.id')),
              ]),
            ),
        ),
      ),
    )
    // 角色的标准音，和照它重说之后接成的。
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('reference_voices as voice')
            .select('voice.id')
            .whereRef('voice.media_id', '=', 'media.id'),
        ),
      ),
    )
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('revoicings as revoiced')
            .select('revoiced.id')
            .whereRef('revoiced.media_id', '=', 'media.id'),
        ),
      ),
    )
    // 白模和画好的视频。
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('previzes as previz')
            .select('previz.id')
            .where((eb) =>
              eb.or([
                eb('previz.track_id', '=', eb.ref('media.id')),
                eb('previz.video_id', '=', eb.ref('media.id')),
              ]),
            ),
        ),
      ),
    )
    .execute();
  let unused = 0;
  for (const { id } of candidates) {
    if (remove && !(await deleteRecord(db, id))) continue;
    if (remove) await removeIfUnreferenced(db, media, id);
    unused += 1;
  }

  // 没有通过检查、先留下的文件也有记录，对应的结果可能已经取不回来了，不能删。
  const counted = new Set(candidates.map(({ id }) => id));
  const unreferenced = await findUnreferenced(
    db,
    files.filter((id) => !counted.has(id)),
  );
  let withoutRecord = 0;
  for (const id of unreferenced) {
    if (remove && !(await removeIfUnreferenced(db, media, id))) continue;
    withoutRecord += 1;
  }
  return { unused, withoutRecord };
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
