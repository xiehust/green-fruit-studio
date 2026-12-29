import type { Database } from '@green-fruit/db';
import type { Budget, SpendingByMode } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';

const noSpending = (): SpendingByMode => ({
  simulated: { reservedCents: 0, settledCents: 0 },
  real: { reservedCents: 0, settledCents: 0 },
});

/** 一部作品的花费。金额只从任务表里加总，不另存一份，所以不会对不上。 */
export async function readSpending(db: Kysely<Database>, workId: string): Promise<SpendingByMode> {
  const rows = await db
    .selectFrom('jobs')
    .select(['simulated', 'cost_state', sql<number>`sum(cost_cents)::float8`.as('cents')])
    .where('work_id', '=', workId)
    .groupBy(['simulated', 'cost_state'])
    .execute();
  return rows.reduce(add, noSpending());
}

export async function readBudget(db: Kysely<Database>, workId: string): Promise<Budget> {
  const { budget_limit_cents } = await db
    .selectFrom('works')
    .select('budget_limit_cents')
    .where('id', '=', workId)
    .executeTakeFirstOrThrow();
  return { limitCents: budget_limit_cents, spending: await readSpending(db, workId) };
}

/**
 * 每个镜头花了多少：它自己的配音，加上它所在的生成段的视频，包括合成一段或拆开之前的那些段。
 * 几个镜头合成一段时，视频的花费算在整段上，每个镜头看到的都是整段的。
 */
export async function readSpendingByShot(
  db: Kysely<Database>,
  shots: readonly { id: string; segmentId: string }[],
): Promise<Map<string, SpendingByMode>> {
  return (await readSpendingByShotAndSegment(db, shots)).byShot;
}

/**
 * 每个镜头花了多少，和每一段花了多少。一段的把里面每个镜头的配音都算上，每一笔只算一次，所以各段的可以
 * 相加，各镜头的不可以。shots 按先后，要有这几段的全部镜头。
 */
export async function readSpendingByShotAndSegment(
  db: Kysely<Database>,
  shots: readonly { id: string; segmentId: string }[],
): Promise<{ byShot: Map<string, SpendingByMode>; bySegment: Map<string, SpendingByMode> }> {
  const byShot = new Map(shots.map(({ id }) => [id, noSpending()]));
  const bySegment = new Map(shots.map(({ segmentId }) => [segmentId, noSpending()]));
  if (shots.length === 0) return { byShot, bySegment };
  for (const row of await readCosts(db, shots)) {
    const owners = shots.filter(({ id, segmentId }) =>
      row.kind === 'video'
        ? row.segment_id === segmentId || row.retired_shots?.includes(id)
        : row.shot_id === id,
    );
    for (const { id } of owners) add(byShot.get(id) as SpendingByMode, row);
    // 拆开之前一起生成的，拆开之后算在前面那一段里，不重复写。
    const [first] = owners;
    if (first) add(bySegment.get(first.segmentId) as SpendingByMode, row);
  }
  return { byShot, bySegment };
}

/** 几个镜头一共花了多少。合成一段的视频只算一次。 */
export async function readSpendingOfShots(
  db: Kysely<Database>,
  shots: readonly { id: string; segmentId: string }[],
): Promise<SpendingByMode> {
  if (shots.length === 0) return noSpending();
  return (await readCosts(db, shots)).reduce(add, noSpending());
}

function readCosts(db: Kysely<Database>, shots: readonly { id: string; segmentId: string }[]) {
  const shotIds = sql<string[]>`${shots.map(({ id }) => id)}::uuid[]`;
  const segmentIds = sql<string[]>`${[...new Set(shots.map((shot) => shot.segmentId))]}::uuid[]`;
  return db
    .selectFrom('jobs')
    .leftJoin('segments', 'segments.id', 'jobs.segment_id')
    .select(['jobs.kind', 'jobs.shot_id', 'jobs.segment_id', 'segments.retired_shots'])
    .select(['jobs.simulated', 'jobs.cost_state', 'jobs.cost_cents as cents'])
    .where(
      sql<boolean>`(jobs.shot_id = any(${shotIds}) or jobs.segment_id = any(${segmentIds})
        or jobs.segment_id in (select id from segments where retired_shots && ${shotIds}))`,
    )
    .execute();
}

function add(
  total: SpendingByMode,
  row: { simulated: boolean; cost_state: string; cents: number },
): SpendingByMode {
  const spending = row.simulated ? total.simulated : total.real;
  if (row.cost_state === 'reserved') spending.reservedCents += row.cents;
  if (row.cost_state === 'settled') spending.settledCents += row.cents;
  return total;
}
