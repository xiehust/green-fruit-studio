import { createReadStream } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setInterval } from 'node:timers';
import { findUndoable } from '@green-fruit/api/rescript-undo';
import type { Database } from '@green-fruit/db';
import { removeIfUnreferenced } from '@green-fruit/jobs';
import { encodeFrames, inspectAudioVideo, StorageFullError } from '@green-fruit/media';
import { decodeTrack, FPS } from '@green-fruit/previz';
import { drawFrames } from '@green-fruit/previz/node';
import { PREVIZ_SIZES, PREVIZ_VERSIONS_KEPT } from '@green-fruit/shared';
import { type DeleteQueryBuilder, type DeleteResult, sql } from 'kysely';
import { type Context, isDatabaseError, messageOf } from './context.ts';

/** 暂时做不成时，隔多久再试，例如磁盘满了。 */
const RETRY_MS = 60_000;
/** 每次都在同一个地方出错的，试这么多次就不再试。 */
const ATTEMPTS_MAX = 3;
/** 隔多久清一次太久以前的版本。 */
const TIDY_MS = 10 * 60_000;
/** 画的时候隔多久看一次它还是不是正在用的。 */
const RECHECK_MS = 1000;

type Used = Pick<Context, 'db' | 'media' | 'signal'>;

/**
 * 白模存下之后，后台把它画成 MP4，给主人下载，也是发给视频模型的那一份。一次只画一份，画法和网页上放的是同一份
 * 程序。只画正在用的，画到一半被换掉了就停：agent 改十轮，不用画十份。顺便清掉用不着的版本。
 */
export function createPrevizVideos(context: Used) {
  let working: Promise<void> | null = null;
  let retryAt = 0;
  let tidyAt = 0;
  const work = async () => {
    await renderNext(context);
    if (Date.now() < tidyAt) return;
    tidyAt = Date.now() + TIDY_MS;
    await tidyPrevizes(context);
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
    .where('in_use', '=', true)
    // 后存的先画：主人正在等着看的就是它。
    .orderBy('created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!next || signal.aborted) return;
  const replaced = new AbortController();
  const check = async () => {
    const row = await db
      .selectFrom('previzes')
      .select('in_use')
      .where('id', '=', next.id)
      .executeTakeFirst();
    if (!row?.in_use) replaced.abort();
  };
  // 这一次没有查到的，下一次再查。
  const checking = setInterval(() => void check().catch(() => {}), RECHECK_MS);
  try {
    await renderPreviz({ ...context, signal: AbortSignal.any([signal, replaced.signal]) }, next.id);
  } catch (error) {
    if (replaced.signal.aborted) return;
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
  } finally {
    clearInterval(checking);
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

/** 清掉用不着的：太久以前的草稿，和镜头删掉之后再也接不回来的。 */
export async function tidyPrevizes(context: Pick<Used, 'db' | 'media'>): Promise<void> {
  await removeOldVersions(context);
  await removeDetached(context);
}

/** 一段里的一版，和写它的时候主人说的话。 */
interface Draft {
  id: string;
  in_use: boolean;
  seen: boolean;
  /** 不是 agent 写的没有这两样。 */
  session: string | null;
  quote: string | null;
}
/**
 * 太久以前的草稿，从新到旧给。agent 为了主人一句话可能连着存好几版，那几版只算一版，留最后的：主人每次看到的都是它。没有写
 * 原话的，当作还在照上一句改。
 */
export function pickOldDrafts(versions: readonly Draft[]): string[] {
  const kept = new Set(versions.slice(0, PREVIZ_VERSIONS_KEPT).map(({ id }) => id));
  const finals: string[] = [];
  for (const [index, own] of versions.entries()) {
    const next = versions[index - 1];
    // 后面那一版说的是新的一句话，这一版就是上一句话最后的一版。
    const isFinal =
      !next ||
      own.session === null ||
      next.session !== own.session ||
      (next.quote !== '' && next.quote !== spokenAt(versions, index));
    if (isFinal) finals.push(own.id);
  }
  for (const id of finals.slice(0, PREVIZ_VERSIONS_KEPT)) kept.add(id);
  return versions.flatMap((own) => (kept.has(own.id) || own.in_use || own.seen ? [] : own.id));
}
/** 写这一版时，主人最近说的一句话。 */
function spokenAt(versions: readonly Draft[], index: number): string {
  const { session } = versions[index] ?? {};
  for (const own of versions.slice(index)) {
    if (own.session !== session) break;
    if (own.quote) return own.quote;
  }
  return '';
}

async function removeOldVersions(context: Pick<Used, 'db' | 'media'>): Promise<void> {
  const { db } = context;
  const rows = await db
    .selectFrom('previzes')
    .leftJoin('agent_activities as activity', 'activity.id', 'previzes.request_id')
    .select(['previzes.id', 'previzes.segment_id', 'in_use', 'seen'])
    .select(['activity.session_id as session', 'activity.quote'])
    .where('segment_id', 'in', (eb) =>
      eb
        .selectFrom('previzes')
        .select('segment_id')
        .where('segment_id', 'is not', null)
        .groupBy('segment_id')
        .having((own) => own.fn.countAll(), '>', PREVIZ_VERSIONS_KEPT),
    )
    .orderBy('number', 'desc')
    .execute();
  const old = [...Map.groupBy(rows, (row) => row.segment_id).values()].flatMap(pickOldDrafts);
  await remove(context, old, (query) =>
    // 刚才还不是，现在正好被换上、被带去看的，留着。照着它拍过的、正要拍的也留着，候选
    // 上写着是第几版。提出来等主人批准的还没有任务，所以刚存下的都不清。
    query
      .where('in_use', '=', false)
      .where('seen', '=', false)
      .where('created_at', '<', sql<Date>`now() - interval '2 days'`)
      .where(
        sql<boolean>`not exists (
          select from jobs where jobs.kind = 'video' and jobs.status not in ('failed', 'cancelled')
            and jobs.input -> 'request' ->> 'previzId' = previzes.id::text
        )`,
      ),
  );
}

/**
 * 镜头删掉之后，它的段和白模断开了。换剧本时删掉的，撤销时还要接回来，所以等撤销不了了再清。
 */
async function removeDetached(context: Pick<Used, 'db' | 'media'>): Promise<void> {
  const { db } = context;
  const detached = await db
    .selectFrom('previzes')
    .select(['id', 'work_id'])
    .where('segment_id', 'is', null)
    .execute();
  if (detached.length === 0) return;
  const workIds = [...new Set(detached.map((row) => row.work_id))];
  const episodes = await db
    .selectFrom('rescripts')
    .select('episode_id')
    .distinct()
    .where('work_id', 'in', workIds)
    .where('undone_at', 'is', null)
    .execute();
  const needed = new Set<string>();
  for (const { episode_id } of episodes) {
    for (const { previzes = [] } of await findUndoable(db, episode_id)) {
      for (const { id } of previzes) needed.add(id);
    }
  }
  const over = detached.flatMap(({ id }) => (needed.has(id) ? [] : id));
  await remove(context, over, (query) => query.where('segment_id', 'is', null));
}

/** 删掉这几版和它们的文件。still 是删的那一刻还要是什么样。发出去过的视频还有任务引用，文件不会删。 */
async function remove(
  { db, media }: Pick<Used, 'db' | 'media'>,
  ids: readonly string[],
  still: (query: DeleteQueryBuilder<Database, 'previzes', DeleteResult>) => typeof query,
): Promise<void> {
  if (ids.length === 0) return;
  const rows = await still(
    db
      .deleteFrom('previzes')
      .where('id', 'in', ids)
      // 作品归档了，里面什么都不动，取回来再清。
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('works')
              .select('works.id')
              .whereRef('works.id', '=', 'previzes.work_id')
              .where('works.archived_at', 'is not', null),
          ),
        ),
      ),
  )
    .returning(['track_id', 'video_id'])
    .execute();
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
