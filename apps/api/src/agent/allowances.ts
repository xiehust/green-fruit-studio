import type { Database } from '@green-fruit/db';
import { readSpending } from '@green-fruit/jobs';
import {
  type Allowance,
  type AllowanceInput,
  type AllowanceTerms,
  type ApprovalItem,
  type CurrentUser,
  spentCents,
} from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import { ApiError } from '../errors.ts';
import { yuan } from './approval-items.ts';

/**
 * 作品归档之后不能用，取回来又能用。给的人被停用、不再是管理员之后，也不能用。时间用 clock_timestamp()：now() 是事务开始的时间，等锁等过了期的，
 * 仍会当作没有过期。
 */
const IS_ACTIVE = sql<boolean>`allowance.ended_at is null
  and (allowance.expires_at is null or allowance.expires_at > clock_timestamp())
  and users.disabled_at is null and users.role = 'admin' and works.archived_at is null`;

/**
 * 现在能用的额度。用掉多少从任务加总：还没有结果的按占用算，失败退回的就加回来，“状态不明”和“太忙”的一直占着。
 * 要靠它决定能不能花时，先锁住作品，见 lockWork。
 */
export async function readAllowances(db: Kysely<Database>, workId?: string): Promise<Allowance[]> {
  const rows = await db
    .selectFrom('agent_allowances as allowance')
    .innerJoin('works', 'works.id', 'allowance.work_id')
    .innerJoin('users', 'users.id', 'allowance.granted_by')
    .select(['allowance.id', 'allowance.work_id', 'allowance.limit_cents', 'works.name'])
    .select(['allowance.includes_free', 'allowance.expires_at', 'allowance.granted_at'])
    .select(['works.budget_limit_cents', 'users.username'])
    .select(
      sql<number>`(
        select coalesce(sum(jobs.cost_cents), 0)::float8 from jobs
        join agent_approvals as approval on approval.id = jobs.approval_id
        where approval.allowance_id = allowance.id and not jobs.simulated
      )`.as('used'),
    )
    .select(
      sql<number>`(
        select count(*)::int from jobs
        join agent_approvals as approval on approval.id = jobs.approval_id
        where approval.allowance_id = allowance.id and jobs.busy_refusals > 0
          and jobs.status in ('queued', 'submitting', 'unknown')
      )`.as('busy'),
    )
    .where(IS_ACTIVE)
    .$if(workId !== undefined, (query) => query.where('allowance.work_id', '=', workId as string))
    .orderBy('allowance.granted_at', 'desc')
    .execute();
  const allowances: Allowance[] = [];
  for (const row of rows) {
    const own = Math.max(0, row.limit_cents - row.used);
    const budget = row.budget_limit_cents;
    const spent = spentCents((await readSpending(db, row.work_id)).real);
    const inBudget = budget === null ? 0 : Math.max(0, budget - spent);
    allowances.push({
      id: row.id,
      work: { id: row.work_id, name: row.name },
      limitCents: row.limit_cents,
      usedCents: row.used,
      leftCents: Math.min(own, inBudget),
      isCappedByBudget: inBudget < own,
      busyJobs: row.busy,
      includesFree: row.includes_free,
      expiresAt: row.expires_at?.toISOString() ?? null,
      grantedBy: row.username,
      grantedAt: row.granted_at.toISOString(),
    });
  }
  return allowances;
}
export const readAllowance = async (db: Kysely<Database>, workId: string) =>
  (await readAllowances(db, workId))[0] ?? null;

/**
 * 给、改、收回额度，和花额度里的钱，都先锁住作品，一个一个来：收回返回之后，一分钱都不会再从里面花；两个会话同时
 * 花，合起来也不会超过。和提交任务锁的是同一样，先后一致。
 */
export async function lockWork(db: Kysely<Database>, workId: string): Promise<void> {
  const row = await db
    .selectFrom('works')
    .select('id')
    .where('id', '=', workId)
    .where('deleted_at', 'is', null)
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (!row) throw new ApiError(404, 'not_found', '没有这部作品');
}

/** 能改预算上限的人才能给额度。 */
export function requireGrantPermission(user: CurrentUser) {
  if (user.role !== 'admin') {
    throw new ApiError(403, 'forbidden', '只有管理员可以给额度、改额度和收回');
  }
}

/** 批准时顺手给的：已经有一笔就加上去，没有就新给一笔。调用的人已经锁住作品。 */
export async function addAllowance(
  db: Kysely<Database>,
  workId: string,
  user: CurrentUser,
  { terms, seen }: AllowanceInput,
): Promise<void> {
  requireGrantPermission(user);
  const now = await readAllowance(db, workId);
  requireSeen(now, seen);
  await write(db, workId, user, { ...terms, cents: terms.cents + (now?.limitCents ?? 0) }, now);
}

/** 单独给一笔，或者改现在这一笔。没收到回答再发一次，已经是那样了就什么都不做。 */
export const setAllowance = (
  db: Kysely<Database>,
  workId: string,
  user: CurrentUser,
  { terms, seen }: AllowanceInput,
): Promise<Allowance | null> => {
  requireGrantPermission(user);
  return db.transaction().execute(async (trx) => {
    await lockWork(trx, workId);
    const now = await readAllowance(trx, workId);
    if (now && isSame(now, terms)) return now;
    requireSeen(now, seen);
    await write(trx, workId, user, terms, now);
    return readAllowance(trx, workId);
  });
};

/** 收回。返回之后一分钱都不会再从里面花，已经提交的照常做完。重复收回没有关系。 */
export const endAllowance = (
  db: Kysely<Database>,
  workId: string,
  user: CurrentUser,
): Promise<void> => {
  requireGrantPermission(user);
  return db.transaction().execute(async (trx) => {
    await lockWork(trx, workId);
    await end(trx, workId);
  });
};

/** 看到的那一笔在别处改过、收回了，就先看新的。 */
function requireSeen(now: Allowance | null, seen: AllowanceInput['seen']) {
  if (now === null && seen === null) return;
  if (now && now.id === seen?.id && isSame(now, { ...seen, cents: seen.limitCents })) return;
  const message = now
    ? '额度刚刚在别处改过，没有保存。请看过现在的再决定'
    : '这一笔额度刚刚收回了，或者到期了，没有保存。再给就是新的一笔，用掉的从 0 算起';
  throw new ApiError(409, 'version_conflict', message, { latest: now });
}

const isSame = (now: Allowance, { cents, expiresAt, includesFree }: AllowanceTerms) =>
  now.limitCents === cents &&
  now.includesFree === includesFree &&
  (now.expiresAt === null
    ? expiresAt === null
    : expiresAt !== null && Date.parse(now.expiresAt) === Date.parse(expiresAt));

const end = (db: Kysely<Database>, workId: string) =>
  db
    .updateTable('agent_allowances')
    .set({ ended_at: sql<Date>`now()` })
    .where('work_id', '=', workId)
    .where('ended_at', 'is', null)
    .execute();

async function write(
  db: Kysely<Database>,
  workId: string,
  user: CurrentUser,
  { cents, expiresAt, includesFree }: AllowanceTerms,
  now: Allowance | null,
): Promise<void> {
  const { budget_limit_cents: limit } = await db
    .selectFrom('works')
    .select('budget_limit_cents')
    .where('id', '=', workId)
    .executeTakeFirstOrThrow();
  if (limit === null) {
    const message = '这部作品还没有设置预算上限，先在作品设置里填写，再给额度';
    throw new ApiError(409, 'no_budget', message);
  }
  if (cents > limit) {
    const message = `额度一共 ${yuan(cents)}，不能超过这部作品的预算上限 ${yuan(limit)}`;
    throw new ApiError(400, 'invalid_input', message);
  }
  if (expiresAt !== null && Date.parse(expiresAt) <= Date.now()) {
    throw new ApiError(400, 'invalid_input', '到期的日子已经过了');
  }
  const terms = {
    limit_cents: cents,
    expires_at: expiresAt === null ? null : new Date(expiresAt),
    includes_free: includesFree,
    granted_by: user.id,
  };
  if (now) {
    await db.updateTable('agent_allowances').set(terms).where('id', '=', now.id).execute();
    return;
  }
  // 过了期的那一笔还占着位置，先结束它。
  await end(db, workId);
  await db
    .insertInto('agent_allowances')
    .values({ work_id: workId, ...terms })
    .execute();
}

/** 这一份能不能整笔从额度里花。不能时说明为什么，整笔都等主人批准，不拆开花一部分。 */
export function whyNotCovered(
  { leftCents, isCappedByBudget, includesFree, busyJobs }: Allowance,
  items: readonly ApprovalItem[],
  cents: number,
): string | null {
  if (items.some(({ isPriceUnknown }) => isPriceUnknown)) {
    return '里面有的单价没有填，算不出一共多少，不能从额度里花';
  }
  if (busyJobs > 0) {
    return `里面有 ${busyJobs} 张图因为供应商太忙停着，可能扣过费，按最坏的占着，处理好之前不再从额度里花`;
  }
  if (!includesFree && items.some(({ free }) => free)) {
    return '额度里没有放开用主人自己的机器';
  }
  if (cents > leftCents) {
    return isCappedByBudget
      ? `作品的预算只剩 ${yuan(leftCents)}，不够付这一整笔`
      : `额度只剩 ${yuan(leftCents)}，不够付这一整笔`;
  }
  return null;
}
