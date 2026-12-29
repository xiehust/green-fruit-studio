import type { Database } from '@green-fruit/db';
import { PAUSED_FOR_CREDITS, type VideoInput } from '@green-fruit/models';
import type { HeldJob, HeldJobs } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { fingerprintOf } from './freshness.ts';
import { type HeldState, readHeldStates } from './held-content.ts';

export interface HeldJobsWithKeys {
  held: HeldJobs;
  /** 要确认的几个，按现在的价格和内容。 */
  toConfirm: { id: string; cents: number; key: string }[];
}

/** 一部作品里因为余额不足停在队里的视频，按先后。要在 readConsistently 里调用。 */
export async function readHeldJobs(
  db: Kysely<Database>,
  workId: string,
): Promise<HeldJobsWithKeys> {
  const rows = await db
    .selectFrom('jobs')
    .selectAll()
    .where('work_id', '=', workId)
    .where('kind', '=', 'video')
    .where('status', '=', 'queued')
    .where('provider_status', '=', 'paused')
    .orderBy('id')
    .execute();
  if (rows.length === 0) {
    const atVendor = { jobs: 0, cents: 0, elsewhere: 0 };
    return { held: { jobs: [], atVendor, confirmCents: 0, fingerprint: null }, toConfirm: [] };
  }
  const states = await readHeldStates(db, rows);
  const jobs = rows.map((row): HeldJob => {
    const { reasons, cents, deletedNumbers } = states.get(row.id) as HeldState;
    return {
      id: row.id,
      shotId: row.shot_id,
      shotNumbers: (row.input as VideoInput).snapshot.shots.map(({ number }) => number),
      modelLabel: row.model_label,
      mode: row.video_mode,
      pausedAt: (row.paused_at ?? row.created_at).toISOString(),
      reservedCents: row.cost_cents,
      cents,
      reasons,
      deletedNumbers,
    };
  });
  const asked = jobs.filter(
    ({ reasons, deletedNumbers }) => reasons.length > 0 && deletedNumbers.length === 0,
  );
  const toConfirm = asked.map(({ id, cents }) => ({
    id,
    cents,
    key: (states.get(id) as HeldState).key,
  }));
  return {
    toConfirm,
    held: {
      jobs,
      atVendor: await countAtVendor(db, workId, rows),
      confirmCents: asked.reduce((sum, { cents }) => sum + cents, 0),
      fingerprint:
        asked.length === 0
          ? null
          : fingerprintOf([toConfirm, asked.map(({ reasons, pausedAt }) => [reasons, pausedAt])]),
    },
  };
}

/** 同一个供应商因为余额不足自己暂停的，不管在哪部作品，因为账户是共用的。主人看着停下的几个去充值，那些也会接着做、接着扣费，要一起告诉。 */
async function countAtVendor(
  db: Kysely<Database>,
  workId: string,
  held: readonly { provider_id: string | null }[],
): Promise<HeldJobs['atVendor']> {
  return (
    db
      .selectFrom('jobs')
      .select([
        sql<number>`count(*)::int`.as('jobs'),
        sql<number>`coalesce(sum(cost_cents), 0)::float8`.as('cents'),
        sql<number>`(count(*) filter (where work_id <> ${workId}))::int`.as('elsewhere'),
      ])
      .where('kind', '=', 'video')
      .where('status', '=', 'submitted')
      .where('provider_status', '=', 'paused')
      // 因为别的原因暂停的，充值了也不会接着做。
      .where('problem', '=', PAUSED_FOR_CREDITS)
      .where('provider_id', '=', anyOf(held.flatMap((job) => job.provider_id ?? [])))
      .executeTakeFirstOrThrow()
  );
}
