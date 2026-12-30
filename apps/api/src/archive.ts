import type { Database } from '@green-fruit/db';
import { isFreeJob, isStuck, transitions } from '@green-fruit/jobs';
import {
  ARCHIVE_KEEPS_HOURS,
  type Archived,
  type ArchivedWork,
  type ArchivedWorks,
  type DeletedWork,
  type Restored,
  type SpendingByMode,
  type Unsettled,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { anyOf } from './any-of.ts';
import { ApiError } from './errors.ts';
import { noSpending, readCovers, readSpendingByWork } from './home.ts';

/*
 * 归档和取回来。归档之后不能改，由数据库拦住（迁移 0032 的 guard_work），这里只管改这一个状态，和说清还有什么没完。
 */

/** 作品归档了、还没有交出去的任务先不交，也就不算正在做。用在查 jobs 的地方。 */
export const isNotShelved = sql<boolean>`(jobs.status <> 'queued' or not exists (
  select from works where works.id = jobs.work_id and works.archived_at is not null))`;

const isOld = sql<boolean>`archived_at < now() - make_interval(hours => ${ARCHIVE_KEEPS_HOURS})`;

/** 正在写的都做完才拿得到，之后再写的都要等，见 guard_work。几部一起时按编号的先后锁。 */
export async function lockAlone(trx: Kysely<Database>, workIds: readonly string[]) {
  await sql`set local lock_timeout = '10s'`.execute(trx);
  const rows = await trx
    .selectFrom('works')
    .select(['id', 'name', 'archived_at', 'deleted_at'])
    .where('id', '=', anyOf(workIds))
    .orderBy('id')
    .forUpdate()
    .execute();
  const found = rows.filter((row) => row.deleted_at === null);
  if (found.length === 0) throw new ApiError(404, 'not_found', '没有这部作品，可能已经删掉了');
  return found;
}

/** 归档几部。已经归档的不变，已经删掉的跳过。返回归档好的，和各自还有什么没完。 */
export async function archiveWorks(
  db: Kysely<Database>,
  workIds: readonly string[],
): Promise<{ id: string; name: string; archived: Archived }[]> {
  const works = await db.transaction().execute(async (trx) => {
    const found = await lockAlone(trx, workIds);
    await trx
      .updateTable('works')
      .set({ archived_at: sql<Date>`now()` })
      .where('id', '=', anyOf(found.map(({ id }) => id)))
      .where('archived_at', 'is', null)
      .execute();
    return found;
  });
  const states = await readArchivedStates(
    db,
    works.map(({ id }) => id),
  );
  return works.flatMap(({ id, name }) => {
    const archived = states.get(id);
    // 别的窗口马上又取回来了。
    return archived ? [{ id, name, archived }] : [];
  });
}

/**
 * 取回来几部。归档超过一天的，先把没交出去的取消、额度收回，再取回来：隔了很久，不能一取回来就自动花钱。这两样都
 * 在还归档着的时候做，后台这时不会交，所以中途断了再来一次就行。
 */
export async function restoreWorks(
  db: Kysely<Database>,
  workIds: readonly string[],
  userId: string,
): Promise<Restored> {
  const old = await db
    .selectFrom('works')
    .select('id')
    .where('id', '=', anyOf(workIds))
    .where(isOld)
    .where('deleted_at', 'is', null)
    .execute();
  const ids = old.map(({ id }) => id);
  let cancelled = 0;
  const unsent = await db
    .selectFrom('jobs')
    .select(['id', 'simulated'])
    .where('work_id', '=', anyOf(ids))
    .where('status', '=', 'queued')
    .orderBy('id')
    .execute();
  for (const { id, simulated } of unsent) {
    const isDone = await transitions.cancelQueued(db, id, userId, '归档超过一天，没有再交');
    if (isDone && !simulated) cancelled += 1;
  }
  const ended = await db
    .updateTable('agent_allowances')
    .set({ ended_at: sql<Date>`now()` })
    .where('work_id', '=', anyOf(ids))
    .where('ended_at', 'is', null)
    .returning('id')
    .execute();
  const works = await db.transaction().execute(async (trx) => {
    const found = await lockAlone(trx, workIds);
    await trx
      .updateTable('works')
      .set({ archived_at: null })
      .where('id', '=', anyOf(found.map(({ id }) => id)))
      .execute();
    return found.filter((row) => row.archived_at !== null);
  });
  const states = await readUnsent(
    db,
    works.map(({ id }) => id),
  );
  return {
    works: works.map(({ id, name }) => ({ id, name })),
    resumed: states.length,
    resumedCents: states.reduce((sum, job) => sum + centsOf(job), 0),
    cancelled,
    endedAllowances: ended.length,
  };
}

/** 还排着队、会自己接着交的真实任务。要主人先确认的不算。 */
const readUnsent = (db: Kysely<Database>, workIds: readonly string[]) =>
  db
    .selectFrom('jobs')
    .select(['model', 'simulated', 'cost_cents'])
    .where('work_id', '=', anyOf(workIds))
    .where('simulated', '=', false)
    .where('status', '=', 'queued')
    .where('confirm_reasons', 'is', null)
    .execute();
const centsOf = (job: { model: string; simulated: boolean; cost_cents: number }) =>
  isFreeJob(job) ? 0 : job.cost_cents;

/** 这几部里归档了的，什么时候归档的，还有什么没完。没有归档的不在里面。 */
export async function readArchivedStates(
  db: Kysely<Database>,
  workIds: readonly string[],
): Promise<Map<string, Archived>> {
  const works = await db
    .selectFrom('works')
    .select(['id', 'archived_at'])
    .where('id', '=', anyOf(workIds))
    .where('archived_at', 'is not', null)
    .where('deleted_at', 'is', null)
    .execute();
  const ids = anyOf(works.map(({ id }) => id));
  if (works.length === 0) return new Map();
  const jobs = await db
    .selectFrom('jobs')
    .select(['work_id', 'status', 'attempts', 'overdue_at', 'stall', 'cost_cents'])
    .select(['model', 'simulated', 'confirm_reasons'])
    .where('work_id', '=', ids)
    .where('simulated', '=', false)
    .where('status', 'not in', ['succeeded', 'failed', 'cancelled'])
    .execute();
  const extras = await db
    .selectFrom('works')
    .select('works.id')
    .select(
      sql<number>`(select count(*)::int from agent_approvals as approval
        where approval.work_id = works.id and approval.status = 'pending'
          and approval.expires_at > now())`.as('approvals'),
    )
    .select(
      sql<boolean>`exists (select from agent_allowances as allowance
        where allowance.work_id = works.id and allowance.ended_at is null
          and (allowance.expires_at is null or allowance.expires_at > now()))`.as('has_allowance'),
    )
    .select(
      sql<number>`(select count(*)::int from exports
        where exports.work_id = works.id and exports.status in ('queued', 'running'))`.as(
        'exports',
      ),
    )
    .where('works.id', '=', ids)
    .execute();
  return new Map(
    works.map(({ id, archived_at }) => {
      const own = jobs.filter((job) => job.work_id === id);
      const isWaiting = (job: (typeof own)[number]) =>
        job.status === 'unknown' ||
        job.status === 'download_failed' ||
        isStuck(job) ||
        job.confirm_reasons !== null;
      const isUnsent = (job: (typeof own)[number]) =>
        job.status === 'queued' && job.confirm_reasons === null;
      const extra = extras.find((one) => one.id === id);
      const unsettled: Unsettled = {
        sent: own.filter((job) => !isUnsent(job) && !isWaiting(job)).length,
        unsent: own.filter(isUnsent).length,
        unsentCents: own.filter(isUnsent).reduce((sum, job) => sum + centsOf(job), 0),
        waiting: own.filter((job) => !isUnsent(job) && isWaiting(job)).length,
        cents: own.reduce((sum, job) => sum + centsOf(job), 0),
        approvals: extra?.approvals ?? 0,
        hasAllowance: extra?.has_allowance ?? false,
        exports: extra?.exports ?? 0,
      };
      return [id, { at: (archived_at as Date).toISOString(), unsettled }];
    }),
  );
}

/** 归档的全部作品，和已经删掉的。要在 readConsistently 里调用。 */
export async function readArchivedWorks(db: Kysely<Database>): Promise<ArchivedWorks> {
  const rows = await db
    .selectFrom('works')
    .select(['id', 'name', 'aspect_ratio', 'style_type', 'archived_at', 'deleted_at'])
    .select((eb) => [
      eb
        .selectFrom('episodes')
        .select((one) => one.fn.countAll<string>().as('count'))
        .whereRef('episodes.work_id', '=', 'works.id')
        .as('episodes'),
      eb
        .selectFrom('shots')
        .select((one) => one.fn.countAll<string>().as('count'))
        .whereRef('shots.work_id', '=', 'works.id')
        .as('shots'),
    ])
    .where('archived_at', 'is not', null)
    .orderBy('archived_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  const kept = rows.filter((row) => row.deleted_at === null);
  const states = await readArchivedStates(
    db,
    kept.map(({ id }) => id),
  );
  const covers = await readCovers(db);
  const spending = await readSpendingByWork(db);
  const spendingOf = (id: string): SpendingByMode => spending.get(id) ?? noSpending();
  return {
    works: kept.map(
      (row): ArchivedWork => ({
        id: row.id,
        name: row.name,
        aspectRatio: row.aspect_ratio,
        styleType: row.style_type,
        coverId: covers.get(row.id) ?? null,
        episodes: Number(row.episodes),
        shots: Number(row.shots),
        spending: spendingOf(row.id),
        archived: states.get(row.id) as Archived,
      }),
    ),
    deleted: rows
      .flatMap((row): DeletedWork[] =>
        row.deleted_at
          ? [
              {
                id: row.id,
                name: row.name,
                deletedAt: row.deleted_at.toISOString(),
                spending: spendingOf(row.id),
              },
            ]
          : [],
      )
      .toSorted((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1)),
  };
}
