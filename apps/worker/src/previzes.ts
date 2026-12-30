import { createReadStream } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { removeIfUnreferenced } from '@green-fruit/jobs';
import { encodeFrames, inspectAudioVideo, StorageFullError } from '@green-fruit/media';
import { decodeTrack, FPS } from '@green-fruit/previz';
import { drawFrames } from '@green-fruit/previz/node';
import { PREVIZ_SIZES, PREVIZ_VERSIONS_KEPT } from '@green-fruit/shared';
import { sql } from 'kysely';
import { type Context, isDatabaseError, messageOf } from './context.ts';

/** 暂时做不成时，隔多久再试，例如磁盘满了。 */
const RETRY_MS = 60_000;
/** 每次都在同一个地方出错的，试这么多次就不再试。 */
const ATTEMPTS_MAX = 3;
/** 隔多久清一次太久以前的版本。 */
const TIDY_MS = 10 * 60_000;

type Used = Pick<Context, 'db' | 'media' | 'signal'>;

/**
 * 白模存下之后，后台把它画成 MP4，给主人下载，也是发给视频模型的那一份。一次只画一份，画法和网页上放的是同一份
 * 程序。顺便清掉太久以前的版本。
 */
export function createPrevizVideos(context: Used) {
  let working: Promise<void> | null = null;
  let retryAt = 0;
  let tidyAt = 0;
  const work = async () => {
    await renderNext(context);
    if (Date.now() < tidyAt) return;
    tidyAt = Date.now() + TIDY_MS;
    await removeOldVersions(context);
  };
  return {
    /** 有没有画过的就开始画一份。正在画时什么都不做。 */
    next() {
      if (working || Date.now() < retryAt) return;
      working = work()
        .catch((error) => {
          if (context.signal.aborted) return;
          retryAt = Date.now() + RETRY_MS;
          console.error('没有画成白模的视频，稍后再试', messageOf(error));
        })
        .finally(() => {
          working = null;
        });
    },
    finished: async () => {
      await working;
    },
  };
}

async function renderNext(context: Used): Promise<void> {
  const { db, signal } = context;
  const next = await db
    .selectFrom('previzes')
    .select('id')
    .where('video_id', 'is', null)
    .where('attempts', '<', ATTEMPTS_MAX)
    .where('segment_id', 'is not', null)
    // 正在用的先画，后存的先画：主人正在等着看的就是它。
    .orderBy('in_use', 'desc')
    .orderBy('created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!next || signal.aborted) return;
  try {
    await renderPreviz(context, next.id);
  } catch (error) {
    // 停止了、数据库断了、磁盘满了，以后再来，不算试过。
    if (signal.aborted || isDatabaseError(error) || error instanceof StorageFullError) throw error;
    console.error(`白模 ${next.id} 的视频没有画成`, messageOf(error));
    await db
      .updateTable('previzes')
      .set({
        attempts: sql<number>`attempts + 1`,
        problem: `视频没有画成：${messageOf(error).slice(0, 300)}`,
      })
      .where('id', '=', next.id)
      .execute();
  }
}

/** 这一版的视频，还没有画过就现在画。返回文件的编号。 */
export async function renderPreviz({ db, media, signal }: Used, id: string): Promise<string> {
  const previz = await db
    .selectFrom('previzes')
    .innerJoin('works', 'works.id', 'previzes.work_id')
    .select(['previzes.work_id', 'track_id', 'video_id', 'works.aspect_ratio'])
    .where('previzes.id', '=', id)
    .executeTakeFirst();
  if (!previz) throw new Error('这一版白模已经不在了');
  if (previz.video_id) return previz.video_id;
  const directory = await media.createTemporary();
  try {
    const path = join(directory, 'previz.mp4');
    const track = await readFile(media.localPath(previz.track_id));
    const size = PREVIZ_SIZES[previz.aspect_ratio];
    const frames = Array.from({ length: decodeTrack(track).frames }, (_, frame) => ({ frame }));
    await encodeFrames(path, { ...size, fps: FPS }, drawFrames(track, size, frames), signal);
    const info = await inspectAudioVideo(path);
    if (info.contentType !== 'video/mp4') throw new Error('画出来的不是视频');
    const videoId = crypto.randomUUID();
    await media.write(videoId, createReadStream(path));
    const byteSize = (await stat(path)).size;
    await db.transaction().execute(async (trx) => {
      await trx
        .insertInto('media_files')
        .values({
          id: videoId,
          request_id: crypto.randomUUID(),
          work_id: previz.work_id,
          content_type: info.contentType,
          byte_size: byteSize,
          width: info.width,
          height: info.height,
          duration_ms: info.durationMs,
        })
        .execute();
      await trx
        .updateTable('previzes')
        .set({ video_id: videoId, problem: '' })
        .where('id', '=', id)
        .where('video_id', 'is', null)
        .execute();
    });
    const { video_id } = await db
      .selectFrom('previzes')
      .select('video_id')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    // 别处刚好也画好了一份，用先存下的那一份，多出来的由 media:clean 清理。
    return video_id ?? videoId;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** 每一段只留最近的几版。发出去过的视频还有任务引用，文件不会删。 */
async function removeOldVersions({ db, media }: Used): Promise<void> {
  const { rows } = await sql<{ track_id: string; video_id: string | null }>`
    delete from previzes where id in (
      select id from (
        select id, in_use, row_number() over (partition by segment_id order by number desc) as place
        from previzes where segment_id is not null
      ) as ranked
      where place > ${PREVIZ_VERSIONS_KEPT} and not in_use
    ) returning track_id, video_id`.execute(db);
  for (const id of rows.flatMap((row) => [row.track_id, row.video_id ?? []].flat())) {
    // 还有别处引用的删不掉记录，文件也就留着。
    const deleted = await db
      .deleteFrom('media_files')
      .where('id', '=', id)
      .execute()
      .then(
        () => true,
        (error: { code?: string }) => {
          if (error.code === '23503') return false;
          throw error;
        },
      );
    if (deleted) await removeIfUnreferenced(db, media, id);
  }
}
