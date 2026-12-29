import type { Database } from '@green-fruit/db';
import type { Kysely } from 'kysely';
import { isOverdue } from './transitions.ts';

/**
 * 同一段里已经花了钱、或者以后可能花钱的真实视频任务，免得再付一次。waiting：还没有结果的，以及人不再等、
 * 但供应商可能还在做的；paid：付了钱还没有下载下来的。
 */
export async function readPendingVideos(db: Kysely<Database>, segmentId: string) {
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'video_mode', 'status', 'stopped_at', 'overdue_at'])
    .where('segment_id', '=', segmentId)
    .where('kind', '=', 'video')
    .where('simulated', '=', false)
    .where('status', '<>', 'succeeded')
    .orderBy('id')
    .execute();
  return {
    waiting: rows.filter(
      (row) =>
        ['queued', 'submitting', 'submitted', 'unknown'].includes(row.status) ||
        (row.stopped_at !== null && row.overdue_at !== null && !isOverdue(row)),
    ),
    paid: rows.filter(({ status }) => status === 'downloading' || status === 'download_failed'),
  };
}
