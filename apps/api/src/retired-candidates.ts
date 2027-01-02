import type { Database } from '@green-fruit/db';
import { IMPORTED_VIDEO, type SegmentSnapshot, videoModelOf } from '@green-fruit/models';
import type { RetiredCandidate, Shot } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { readSelections } from './freshness.ts';

/** 合成一段或拆开之前，拍过这个镜头的候选，新的在前。不和现在的内容比较，因为不能选用。 */
export async function readRetiredCandidates(
  db: Kysely<Database>,
  shot: Pick<Shot, 'id'>,
): Promise<RetiredCandidate[]> {
  const rows = await db
    .selectFrom('segments')
    .innerJoin('jobs', 'jobs.segment_id', 'segments.id')
    .innerJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .select(['jobs.id', 'segments.id as segment_id', 'jobs.model_label', 'jobs.simulated'])
    .select('jobs.model')
    .select(['jobs.cost_cents', 'jobs.created_at'])
    .select(['media.id as media_id', 'media.content_type', 'media.duration_ms'])
    .select([
      sql<SegmentSnapshot['shots']>`jobs.input->'snapshot'->'shots'`.as('shots'),
      sql<SegmentSnapshot['aspectRatio']>`jobs.input->'snapshot'->>'aspectRatio'`.as('ratio'),
    ])
    // 换剧本之后，一段里的几个镜头可能到了不同的场，所以不按场找。
    .where('segments.work_id', '=', (eb) =>
      eb.selectFrom('shots').select('work_id').where('id', '=', shot.id),
    )
    .where('segments.retired_shots', '@>', sql<string[]>`array[${shot.id}]::uuid[]`)
    .where('jobs.kind', '=', 'video')
    .where('jobs.status', '=', 'succeeded')
    .orderBy('jobs.created_at', 'desc')
    .orderBy('jobs.id', 'desc')
    .execute();
  if (rows.length === 0) return [];
  const selections = await readSelections(db, 'segment_id', [
    ...new Set(rows.map((row) => row.segment_id)),
  ]);
  const left = await db
    .selectFrom('shots')
    .select('id')
    .where('id', '=', anyOf([...new Set(rows.flatMap((row) => row.shots.map(({ id }) => id)))]))
    .execute();
  const isLeft = new Set(left.map(({ id }) => id));
  return rows.map((row) => ({
    jobId: row.id,
    result: {
      mediaId: row.media_id,
      contentType: row.content_type,
      durationMs: row.duration_ms ?? 0,
    },
    aspectRatio: row.ratio,
    modelLabel: row.model_label,
    isImported: row.model === IMPORTED_VIDEO.model,
    simulated: row.simulated,
    free: videoModelOf(row)?.free ?? false,
    costCents: row.cost_cents,
    createdAt: row.created_at.toISOString(),
    shots: row.shots.map(({ id, number }) => ({ number, deleted: !isLeft.has(id) })),
    selected: selections.get(row.segment_id)?.jobId === row.id,
  }));
}
