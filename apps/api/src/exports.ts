import type { Database } from '@green-fruit/db';
import { isWorkerRunning } from '@green-fruit/jobs';
import type { MediaStore } from '@green-fruit/media';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  compareExports,
  type EpisodeExports,
  type ExportKind,
  type ExportPlan,
  type ExportShot,
  type FinalExport,
  type FinalView,
  mediaIdsOf,
  NO_PICTURE,
  neededBytes,
  packBytes,
  toPackPlan,
  ZIP_MAX_BYTES,
} from '@green-fruit/shared';
import type { Expression, Kysely, SqlBool } from 'kysely';
import { sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { exportPlanOf, readFinalView } from './final-cuts.ts';

/** 现在导出的话，照哪一份计划做。素材包还要写明每个视频是第几个候选。 */
export async function planOf(
  db: Kysely<Database>,
  view: FinalView,
  kind: ExportKind,
): Promise<ExportPlan> {
  if (kind === 'video') return exportPlanOf(view);
  const work = await db
    .selectFrom('works')
    .select('name')
    .where('id', '=', view.timeline.workId)
    .executeTakeFirstOrThrow();
  const jobIds = view.timeline.shots.flatMap(({ picture }) =>
    picture.kind === 'video' ? picture.jobId : [],
  );
  const candidates = await readCandidateNumbers(db, jobIds);
  return toPackPlan(view, { work: work.name, candidates: Object.fromEntries(candidates) });
}

/** 做这一份最多要多少空间，会不会太大。 */
export async function spaceFor(
  db: Kysely<Database>,
  kind: ExportKind,
  plan: ExportPlan,
): Promise<{ bytes: number; isTooLarge: boolean }> {
  if (kind === 'video') return { bytes: neededBytes(plan), isTooLarge: false };
  const { bytes } = await db
    .selectFrom('media_files')
    .select((eb) => eb.fn.coalesce(eb.fn.sum<string>('byte_size'), sql<string>`0`).as('bytes'))
    .where('id', '=', anyOf(mediaIdsOf(plan)))
    .executeTakeFirstOrThrow();
  const original = Number(bytes);
  return {
    bytes: neededBytes(plan, original),
    isTooLarge: packBytes(plan, original) > ZIP_MAX_BYTES,
  };
}

/** 最多列出最近这么多份。 */
const SHOWN = 50;

/** 这一集导出过的，和正在做的。 */
export async function readExports(
  { db, media, runtime }: { db: Kysely<Database>; media: MediaStore; runtime: ModelRuntime },
  episodeId: string,
): Promise<EpisodeExports> {
  const view = await readFinalView(db, runtime, episodeId);
  const now = { video: await planOf(db, view, 'video'), pack: await planOf(db, view, 'pack') };
  const rows = await db
    .selectFrom('exports')
    .leftJoin('media_files as media', 'media.id', 'exports.media_id')
    .selectAll('exports')
    .select('media.byte_size')
    .where('exports.episode_id', '=', episodeId)
    .orderBy('exports.created_at', 'desc')
    .orderBy('exports.id', 'desc')
    .limit(SHOWN)
    .execute();
  const candidates = await readCandidateNumbers(
    db,
    rows.flatMap(({ plan }) =>
      plan.shots.flatMap(({ picture }) => (picture.kind === 'video' ? picture.jobId : [])),
    ),
  );
  const video = await spaceFor(db, 'video', now.video);
  const pack = await spaceFor(db, 'pack', now.pack);
  return {
    exports: rows.map(
      (row): FinalExport => ({
        id: row.id,
        kind: row.kind,
        status: row.status,
        createdAt: row.created_at.toISOString(),
        finishedAt: row.finished_at?.toISOString() ?? null,
        progress: row.progress,
        remainingMs: row.remaining_ms,
        isCancelling: row.cancel_requested_at !== null && row.finished_at === null,
        problem: row.problem,
        durationMs: row.plan.durationMs,
        file:
          row.media_id && row.byte_size !== null
            ? { mediaId: row.media_id, byteSize: row.byte_size }
            : null,
        changes: compareExports(row.plan, now[row.kind]),
        shots: row.plan.shots.map((shot) => ({
          shotId: shot.shotId,
          number: shot.number,
          candidate:
            shot.picture.kind === 'video' ? (candidates.get(shot.picture.jobId) ?? null) : null,
          note: noteOf(shot),
        })),
      }),
    ),
    space: {
      neededBytes: { video: video.bytes, pack: pack.bytes },
      freeBytes: await media.freeBytes(),
    },
    isPackTooLarge: pack.isTooLarge,
    workerRunning: await isWorkerRunning(db),
  };
}

/** 取消还没有开始的，返回取消了几份。which 写明是哪些。要在事务里调用。 */
export async function cancelQueuedExports(
  db: Kysely<Database>,
  which: Expression<SqlBool>,
): Promise<number> {
  const now = sql<Date>`now()`;
  const rows = await db
    .updateTable('exports')
    .set({ status: 'cancelled', finished_at: now, cancel_requested_at: now })
    .where('status', '=', 'queued')
    .where(which)
    .returning('id')
    .execute();
  const ids = rows.map(({ id }) => id);
  await db.deleteFrom('export_files').where('export_id', '=', anyOf(ids)).execute();
  return ids.length;
}

/** 当时这个镜头有什么要说明的。 */
function noteOf({ picture, selected, expired, simulated }: ExportShot): string {
  if (picture.kind === 'blank') return NO_PICTURE;
  if (picture.kind !== 'video') return '没有视频，用地点图代替';
  const notes = [
    ...(selected ? [] : ['没有选用']),
    ...(expired ? ['可能过期'] : []),
    ...(simulated ? ['模拟的画面'] : []),
  ];
  return notes.join('，');
}

/** 每个候选在自己那一段里是第几个，按生成的先后，和分镜页上写的一样。 */
async function readCandidateNumbers(
  db: Kysely<Database>,
  jobIds: readonly string[],
): Promise<Map<string, number>> {
  const { rows } = await sql<{ id: string; number: number }>`
    select id, number from (
      select id, row_number() over (partition by segment_id order by created_at, id)::int as number
      from jobs
      where kind = 'video' and status = 'succeeded'
        and segment_id in (select segment_id from jobs where id = ${anyOf([...new Set(jobIds)])})
    ) as candidates where id = ${anyOf([...new Set(jobIds)])}`.execute(db);
  return new Map(rows.map(({ id, number }) => [id, number]));
}
