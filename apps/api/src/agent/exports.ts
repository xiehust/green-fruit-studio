import type { Database } from '@green-fruit/db';
import type { StoppedExports } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { cancelQueuedExports } from '../exports.ts';

/*
 * agent 开始的导出。它提交时用自己那一步的编号做请求编号，所以不用另外记是谁开始的。
 */

const isByAgent = sql<boolean>`exists (
  select from agent_activities as activity where activity.id = exports.request_id)`;

/** 主人让它停下：排着还没开始的一起取消。正在做的不动，主人要的话自己取消。 */
export const cancelWaitingExports = (db: Kysely<Database>) => cancelQueuedExports(db, isByAgent);

/** 停下的时候取消了几份，还有哪几份正在做。没有停着时不要问。 */
export async function readStoppedExports(db: Kysely<Database>): Promise<StoppedExports> {
  const { cancelled } = await db
    .selectFrom('exports')
    .select((eb) => eb.fn.countAll<string>().as('cancelled'))
    .where(isByAgent)
    .where('status', '=', 'cancelled')
    // 停下和取消在同一个事务里，时间正好一样。
    .where('cancel_requested_at', '=', (eb) => eb.selectFrom('agent_control').select('stopped_at'))
    .executeTakeFirstOrThrow();
  const running = await db
    .selectFrom('exports')
    .innerJoin('works', 'works.id', 'exports.work_id')
    .innerJoin('episodes', 'episodes.id', 'exports.episode_id')
    .select(['exports.episode_id', 'works.name'])
    .select(
      sql<number>`(
        select count(*)::int from episodes as earlier
        where earlier.work_id = episodes.work_id and earlier.position <= episodes.position
      )`.as('order'),
    )
    .where(isByAgent)
    .where('exports.status', '=', 'running')
    .where('exports.cancel_requested_at', 'is', null)
    .orderBy('exports.created_at')
    .execute();
  return {
    cancelled: Number(cancelled),
    running: running.map((row) => ({
      episodeId: row.episode_id,
      name: `《${row.name}》第 ${row.order} 集`,
    })),
  };
}

/** 告诉 agent，好让它照实告诉主人。不写作品的名字。 */
export const describeStoppedExports = ({ cancelled, running }: StoppedExports): string =>
  [
    cancelled > 0 && `你排着还没开始的 ${cancelled} 份导出也一起取消了。`,
    running.length > 0 &&
      `你开始的导出还有 ${running.length} 份正在做，会做完，不花钱；主人不要的话，可以在成片页取消。`,
  ]
    .filter(Boolean)
    .join('');
