import type { Database } from '@green-fruit/db';
import type { ReferenceKind } from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import { isOverdue } from './transitions.ts';

/**
 * 同一段里已经花了钱、或者以后可能花钱的真实视频任务，免得再付一次。waiting：还没有结果的，以及人不再等、
 * 但供应商可能还在做的；paid：付了钱还没有下载下来的。seen：报价时看过哪些，写进指纹：只要又提交过一个，不管
 * 做完没有，旧报价都不能再用，否则没有刷新的页面会不知不觉再花一次。
 */
export async function readPendingVideos(db: Kysely<Database>, segmentId: string) {
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'video_mode', 'status', 'stopped_at', 'overdue_at'])
    .where('segment_id', '=', segmentId)
    .where('kind', '=', 'video')
    .where('simulated', '=', false)
    .orderBy('id')
    .execute();
  const waiting = rows.filter(
    (row) =>
      ['queued', 'submitting', 'submitted', 'unknown'].includes(row.status) ||
      (row.stopped_at !== null && row.overdue_at !== null && !isOverdue(row)),
  );
  const paid = rows.filter(
    ({ status }) => status === 'downloading' || status === 'download_failed',
  );
  return {
    waiting,
    paid,
    seen: [...waiting, ...paid, ...rows.slice(-1)].map(({ id }) => id),
  };
}

/** 每一集最近一次拆分，不管拆成没有。没有拆过的不在里面。先后和 readJobs 一样。 */
export async function readLastBreakdowns(
  db: Kysely<Database>,
  scriptEpisodeIds: readonly string[],
): Promise<Map<string | null, string>> {
  const rows = await db
    .selectFrom('jobs')
    .distinctOn('script_episode_id')
    .select(['id', 'script_episode_id'])
    .where('kind', '=', 'breakdown')
    .where('script_episode_id', 'in', scriptEpisodeIds)
    .orderBy('script_episode_id')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  return new Map(rows.map((row) => [row.script_episode_id, row.id]));
}

/** 这个造型或地点最近一次出图，不管出成没有。没有出过时为 null。 */
export async function readLastImage(
  db: Kysely<Database>,
  { reference: { kind, id } }: { reference: { kind: ReferenceKind; id: string } },
): Promise<string | null> {
  const row = await db
    .selectFrom('jobs')
    .select('id')
    .where('kind', '=', 'image')
    .where(kind === 'look' ? 'look_id' : 'location_id', '=', id)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.id ?? null;
}
