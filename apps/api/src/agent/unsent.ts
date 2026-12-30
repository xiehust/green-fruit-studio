import type { Database } from '@green-fruit/db';
import { isFreeJob, transitions } from '@green-fruit/jobs';
import type { AgentCancellation, AgentUnfinished } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';

/**
 * agent 提的、还没有做完的真实任务。“让它停下”和收回额度只管以后的：已经提交的照常交、照常扣费，所以要告诉主人
 * 还有几个，也要能让他一起取消。
 */
const readUnfinishedJobs = (db: Kysely<Database>, workId: string | undefined) =>
  db
    .selectFrom('jobs')
    .select(['id', 'kind', 'status', 'cost_cents', 'model', 'simulated'])
    .where('agent_activity_id', 'is not', null)
    .where('simulated', '=', false)
    .where('status', 'in', ['queued', 'submitting', 'submitted'])
    .$if(workId !== undefined, (query) => query.where('work_id', '=', workId as string))
    .orderBy('id')
    .execute();

export async function readUnfinished(
  db: Kysely<Database>,
  workId?: string,
): Promise<AgentUnfinished> {
  const rows = await readUnfinishedJobs(db, workId);
  const countOf = (own: typeof rows) => ({
    jobs: own.length,
    free: own.filter(isFreeJob).length,
    cents: own.reduce((sum, row) => sum + row.cost_cents, 0),
  });
  return {
    unsent: countOf(rows.filter(({ status }) => status !== 'submitted')),
    sent: countOf(rows.filter(({ status }) => status === 'submitted')),
  };
}

/** 主人点了“把还没交出去的也取消”。照平常取消的规矩，每一个最后怎么样都要有交代。 */
export async function cancelUnsent(
  db: Kysely<Database>,
  userId: string,
  workId?: string,
): Promise<AgentCancellation> {
  const rows = (await readUnfinishedJobs(db, workId)).filter(
    ({ status }) => status !== 'submitted',
  );
  const isShot = ({ kind }: (typeof rows)[number]) => kind === 'video' || kind === 'speech';
  const shots = rows.filter(isShot).map(({ id }) => id);
  // 图片一个一个来：太忙被拒绝过的可能已经扣费，取消之后仍要占着；提示词等它的图都取消了才跟着取消。
  const images = rows.filter((row) => !isShot(row));
  images.sort((a, b) => Number(a.kind === 'image_prompt') - Number(b.kind === 'image_prompt'));
  await transitions.cancelMany(db, shots, userId);
  for (const { id } of images) {
    const isDone =
      (await transitions.cancelQueued(db, id, userId)) ||
      (await transitions.cancelSendingImage(db, id, userId));
    // 两步中间刚好没有交成、又回到了排队。
    if (!isDone) await transitions.cancelQueued(db, id, userId);
  }

  const now = await db
    .selectFrom('jobs')
    .select(['id', 'status', 'cost_cents', 'cancel_requested_at'])
    .where('id', '=', sql<string>`any(${rows.map(({ id }) => id)}::uuid[])`)
    .execute();
  const ended = now.filter(({ status }) => status === 'failed').length;
  const unknown = now.filter(({ status }) => status === 'unknown').length;
  const cancelled = now.filter(({ status }) => status === 'cancelled').length;
  // 记下要取消的单独说，其余的都已经交出去了。
  const isAsked = ({ status, cancel_requested_at }: (typeof now)[number]) =>
    status === 'submitting' && cancel_requested_at !== null;
  const submitted = now.filter(
    (row) => !['failed', 'unknown', 'cancelled'].includes(row.status) && !isAsked(row),
  );
  return {
    ...{ cancelled, submitting: now.filter(isAsked).length, unknown, ended },
    submitted: submitted.length,
    submittedCents: submitted.reduce((sum, row) => sum + row.cost_cents, 0),
  };
}
