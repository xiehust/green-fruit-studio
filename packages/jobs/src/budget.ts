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
 * 每个镜头花了多少：它自己的配音，加上它所在的生成段的视频。
 * 几个镜头合成一段时，视频的花费算在整段上，每个镜头看到的都是整段的。
 */
export async function readSpendingByShot(
  db: Kysely<Database>,
  shots: readonly { id: string; segmentId: string }[],
): Promise<Map<string, SpendingByMode>> {
  const result = new Map(shots.map(({ id }) => [id, noSpending()]));
  if (shots.length === 0) return result;
  const rows = await readCosts(db, shots);
  for (const { id, segmentId } of shots) {
    for (const row of rows) {
      const mine = row.kind === 'video' ? row.segment_id === segmentId : row.shot_id === id;
      if (mine) add(result.get(id) ?? noSpending(), row);
    }
  }
  return result;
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
  return db
    .selectFrom('jobs')
    .select(['kind', 'shot_id', 'segment_id', 'simulated', 'cost_state', 'cost_cents as cents'])
    .where((eb) =>
      eb.or([
        eb(
          'shot_id',
          'in',
          shots.map(({ id }) => id),
        ),
        eb(
          'segment_id',
          'in',
          shots.map(({ segmentId }) => segmentId),
        ),
      ]),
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
