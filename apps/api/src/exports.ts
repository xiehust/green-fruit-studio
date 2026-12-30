import type { Database } from '@green-fruit/db';
import { isWorkerRunning } from '@green-fruit/jobs';
import type { MediaStore } from '@green-fruit/media';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  compareExports,
  type EpisodeExports,
  type ExportShot,
  type FinalExport,
  neededBytes,
} from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { exportPlanOf, readFinalView } from './final-cuts.ts';

/** 最多列出最近这么多份。 */
const SHOWN = 50;

/** 这一集导出过的，和正在做的。 */
export async function readExports(
  { db, media, runtime }: { db: Kysely<Database>; media: MediaStore; runtime: ModelRuntime },
  episodeId: string,
): Promise<EpisodeExports> {
  const now = exportPlanOf(await readFinalView(db, runtime, episodeId));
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
  return {
    exports: rows.map(
      (row): FinalExport => ({
        id: row.id,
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
        changes: compareExports(row.plan, now),
        shots: row.plan.shots.map((shot) => ({
          shotId: shot.shotId,
          number: shot.number,
          candidate:
            shot.picture.kind === 'video' ? (candidates.get(shot.picture.jobId) ?? null) : null,
          note: noteOf(shot),
        })),
      }),
    ),
    space: { neededBytes: neededBytes(now), freeBytes: await media.freeBytes() },
    workerRunning: await isWorkerRunning(db),
  };
}

/** 当时这个镜头有什么要说明的。 */
function noteOf({ picture, selected, expired, simulated }: ExportShot): string {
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
