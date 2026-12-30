import type { Database } from '@green-fruit/db';
import { type AudioVideoInfo, DURATION_TOLERANCE_MS } from '@green-fruit/media';
import {
  addUsage,
  completeImage,
  videoModelOf,
  type WaitingImageInput,
  type WrittenImagePrompt,
} from '@green-fruit/models';
import {
  type BreakdownContent,
  CONFIRM_REASON_LABELS,
  type ConfirmReason,
  type ImageContentType,
  type JobStatus,
  jobStatusLabel,
  type Resolution,
  type Stall,
  type TextTokens,
  toStorable,
} from '@green-fruit/shared';
import {
  type Kysely,
  type RawBuilder,
  type Selectable,
  sql,
  type Transaction,
  type UpdateObject,
} from 'kysely';
import { recordEvent, recordEvents } from './events.ts';

/**
 * 任务状态只在这个文件里改。每次都先核对现在的状态，对不上就不改并返回 false，
 * 所以同一步重复执行、或者人和后台同时操作，都只有一个生效。每一步都留下记录。
 *
 * 联系供应商要等，等的时候编号可能已经还给了别的任务，人也可能填了新的。所以先联系供应商、再写回来的
 * 每一步，都要传入发出请求时的任务（Sent），状态和编号都没有变才写，否则丢弃并记日志。
 */

type Db = Kysely<Database>;
type Changes = UpdateObject<Database, 'jobs'>;

const RELEASED = { cost_cents: 0, cost_state: 'released' } as const;
const NOW = sql<Date>`now()`;
/** 自己部署的机器有了进展，见 Stall。 */
const NOT_STALLED = { stall: null, stalled_since: null, missing_times: 0 } as const;
/** 重新开始计算重试次数，并且马上处理。 */
const FRESH = { attempts: 0, next_attempt_at: NOW, problem: '', ...NOT_STALLED } as const;

const yuan = (cents: number) => `${(cents / 100).toFixed(2)} 元`;

/** 用自己部署的模型做的，不收钱。 */
export const isFreeJob = (job: { model: string; simulated: boolean }): boolean =>
  videoModelOf(job)?.free === true;

/** 发出请求时的任务。供应商的回答说的是那时的编号，不一定是现在的。 */
export type Sent = Pick<Selectable<Database['jobs']>, 'id' | 'status' | 'provider_job_id'>;

interface Step {
  from: JobStatus[];
  to: JobStatus;
  message: string;
  set?: Changes;
  userId?: string;
  /** 另外还要满足的条件。 */
  onlyIf?: RawBuilder<boolean>;
  /** 编号也必须还是这个。 */
  providerJobId?: string | null;
  /** 在同一个事务里，改状态之前执行，用来按固定的先后上锁。 */
  prepare?: (trx: Transaction<Database>) => Promise<void>;
  /** 在同一个事务里，状态改好之后执行。 */
  attach?: (trx: Transaction<Database>, job: { id: string; workId: string }) => Promise<void>;
}

async function move(db: Db, id: string, step: Step): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    await step.prepare?.(trx);
    const row = await trx
      .updateTable('jobs')
      .set({ ...step.set, status: step.to })
      .where('id', '=', id)
      .where('status', 'in', step.from)
      .$if(step.providerJobId !== undefined, (query) =>
        query.where('provider_job_id', 'is not distinct from', step.providerJobId ?? null),
      )
      .$if(step.onlyIf !== undefined, (query) => query.where(step.onlyIf as RawBuilder<boolean>))
      .returning(['work_id', 'kind'])
      .executeTakeFirst();
    if (!row) return false;
    const job = { id, workId: row.work_id };
    await step.attach?.(trx, job);
    await recordEvent(trx, {
      ...job,
      status: step.to,
      message: step.message,
      userId: step.userId,
    });
    if (row.kind === 'image_prompt' && (step.to === 'failed' || step.to === 'cancelled')) {
      await releaseWaiting(trx, id, step.to);
    }
    return true;
  });
}

/** 等着它的图片还没有开始，也不会再开始：和提示词在同一个事务里结束，释放预算。 */
async function releaseWaiting(
  trx: Transaction<Database>,
  promptJobId: string,
  to: 'failed' | 'cancelled',
) {
  const problem = to === 'failed' ? '提示词没有整理好，没有出图' : '提示词取消了，没有出图';
  const rows = await trx
    .updateTable('jobs')
    .set({ status: to, problem, ...RELEASED })
    .where('prompt_job_id', '=', promptJobId)
    .where('status', '=', 'queued')
    .returning(['id', 'work_id'])
    .execute();
  const message = `${problem}。已释放预算`;
  await recordEvents(
    trx,
    rows.map((row) => ({ id: row.id, workId: row.work_id, status: to, message })),
  );
}

/** 按供应商的回答改状态。任务已经不是发出请求时的样子，就丢弃。 */
async function writeBack(
  db: Db,
  sent: Sent,
  { from, ...step }: Omit<Step, 'providerJobId'>,
): Promise<boolean> {
  const written = await move(db, sent.id, {
    ...step,
    from: from.filter((status) => status === sent.status),
    providerJobId: sent.provider_job_id,
  });
  if (!written) await logDiscarded(db, sent, step.message, step.to);
  return written;
}

/** 状态和编号都还是发出请求时的样子。 */
const unchanged = (sent: Sent) =>
  sql<boolean>`id = ${sent.id} and status = ${sent.status}
    and provider_job_id is not distinct from ${sent.provider_job_id}`;

async function logDiscarded(db: Db, sent: Sent, what: string, to?: JobStatus) {
  const now = await db
    .selectFrom('jobs')
    .select(['status', 'provider_job_id'])
    .where('id', '=', sent.id)
    .executeTakeFirst();
  // 上一次其实已经写好了，只是确认没有传回来。
  if (now && now.status === to && now.provider_job_id === sent.provider_job_id) return;
  const describe = (job?: Omit<Sent, 'id'>) =>
    `${job?.status}，编号 ${job?.provider_job_id ?? '无'}`;
  console.warn(
    `任务 ${sent.id} 的写回已丢弃（${what}）：发出请求时是 ${describe(sent)}，现在是 ${describe(now)}`,
  );
}

// ---- 提交 ----

/**
 * 马上就要发出请求。这一步提交之后才能联系供应商。repeatable：供应商保证同一个任务重复提交只算
 * 一次，所以没有收到回答时，在 forMs 之内可以自动再交，见 ADR 0006。
 */
export const startSubmitting = (
  db: Db,
  id: string,
  { account, repeatable }: { account?: string; repeatable?: { forMs: number } } = {},
) =>
  move(db, id, {
    from: ['queued'],
    to: 'submitting',
    // 等着人确认的、已经要取消的，不能交。
    onlyIf: sql<boolean>`confirm_reasons is null and cancel_requested_at is null`,
    message: '正在提交给供应商',
    set: {
      problem: '',
      provider_status: null,
      resubmit_until: repeatable ? after(repeatable.forMs) : null,
      vendor_account: account ?? null,
    },
  });

/** 机器开着，正在把素材传过去。没有交成时 returnToQueue 会再记上，总共等了多久由 refused_since 算，不受影响。 */
export async function clearStall(db: Db, sent: Sent): Promise<void> {
  await db
    .updateTable('jobs')
    .set(NOT_STALLED)
    .where(unchanged(sent))
    .where('stall', 'is not', null)
    .execute();
}

/** 没有收到上一次的回答，马上再交一次。预算和“提交中”都不变，人不能取消，因为可能已经收到了。 */
export const startResubmitting = (db: Db, sent: Sent) =>
  writeBack(db, sent, {
    from: ['submitting'],
    to: 'submitting',
    // 准备素材可能花了很久，所以发出之前再核对一次。人已经不要了的，不能再交。
    onlyIf: sql<boolean>`resubmit_until > now() and cancel_requested_at is null`,
    message: '没有收到上一次的回答，再交一次。同一个任务重复提交，供应商只算一次',
  });

/**
 * 拿到供应商编号，立即保存。已经被标成状态不明时也接受：编号就是证据。
 *
 * 编号已经被人填给了别的任务时，以供应商的回答为准，还给这个任务，那一个回到状态不明。
 * 那一个已经完成了就不动它，把这个任务标为状态不明。两边都留下记录。
 */
export async function saveProviderJobId(
  db: Db,
  id: string,
  providerJobId: string,
  /** 最晚到什么时候，过期不收费。 */
  expiresAt: Date | null = null,
): Promise<boolean> {
  const holder = await findHolder(db, id, providerJobId);
  if (holder) {
    const problem = `编号 ${providerJobId} 其实是另一个任务的，已经还给它`;
    await move(db, holder.id, {
      from: ['submitted', 'downloading', 'download_failed'],
      providerJobId,
      to: 'unknown',
      message: problem,
      set: {
        problem,
        provider_job_id: null,
        provider_status: null,
        cancel_requested_at: null,
        cost_cents: holder.estimated_cents,
        cost_state: 'reserved',
      },
      attach: (trx, job) => forgetReceived(trx, job.id),
    });
    const still = await findHolder(db, id, providerJobId);
    if (still) {
      const conflict = `供应商给的编号 ${providerJobId} 已经记在另一个任务上（${jobStatusLabel(still)}），请核对两边的结果`;
      await note(db, still.id, `这个编号和另一个任务的相同：${providerJobId}，请核对结果`);
      return markUnknown(db, id, conflict);
    }
  }
  // 上一次其实已经保存了，只是确认没有传回来。
  const mine = await db
    .selectFrom('jobs')
    .select('id')
    .where('id', '=', id)
    .where('provider_job_id', '=', providerJobId)
    .executeTakeFirst();
  if (mine) return true;
  const saved = await move(db, id, {
    from: ['submitting', 'unknown'],
    to: 'submitted',
    message: `供应商已收到，编号 ${providerJobId}${expiresAt ? '。闲时生成，过期不收费' : ''}`,
    set: {
      provider_job_id: providerJobId,
      claimed: false,
      provider_status: null,
      paused_at: null,
      confirmed_key: null,
      expires_at: expiresAt,
      overdue_at: overdueAt(expiresAt),
      resubmit_until: null,
      ...FRESH,
    },
  });
  // 等待时已经有人处理过了。编号也要记下来，不能悄悄丢掉。
  if (!saved) await note(db, id, `供应商编号到得太晚，没有采用：${providerJobId}`);
  return saved;
}

/** 用着这个编号的另一个任务。 */
const findHolder = (db: Db, id: string, providerJobId: string) =>
  db
    .selectFrom('jobs')
    .innerJoin('jobs as mine', (join) =>
      join
        .onRef('mine.model', '=', 'jobs.model')
        .onRef('mine.simulated', '=', 'jobs.simulated')
        .on('mine.id', '=', id),
    )
    .select(['jobs.id', 'jobs.kind', 'jobs.status', 'jobs.estimated_cents'])
    .where('jobs.provider_job_id', '=', providerJobId)
    .where('jobs.id', '<>', id)
    .executeTakeFirst();

/**
 * 供应商太忙，没有收。没有写明收不收费，所以记下是第几次。还能再试的回到排队；试够了就停下等人决定，
 * 和不知道结果一样占着预算，拒绝过的每一次都按扣费算，不当成没有花。
 */
export const refuseBusy = (
  db: Db,
  sent: Sent & Pick<Selectable<Database['jobs']>, 'busy_refusals' | 'estimated_cents'>,
  reason: string,
  /** 过多久再试。null 是不再试。 */
  delayMs: number | null,
) => {
  const times = sent.busy_refusals + 1;
  const MAYBE = '可能没有扣费，也可能有';
  if (delayMs === null) {
    const problem = `供应商太忙，试了 ${times} 次都没有收，没有出图。${MAYBE}`;
    return writeBack(db, sent, {
      from: ['submitting'],
      to: 'unknown',
      message: `${problem}。先占用预算 ${yuan(sent.estimated_cents * times)}`,
      set: {
        problem,
        busy_refusals: times,
        cost_cents: sent.estimated_cents * times,
        // 已经停下等人决定。留着的话，人决定再试时又会马上取消。
        cancel_requested_at: null,
      },
    });
  }
  const problem = `${reason}，过一会儿自动再试。${MAYBE}`;
  return writeBack(db, sent, {
    from: ['submitting'],
    to: 'queued',
    message: problem,
    set: { problem, busy_refusals: times, next_attempt_at: after(delayMs) },
  });
};

/**
 * 要结束的任务，先前因为太忙被拒绝过，可能扣了费：不能当成没有花、直接释放，停下等人决定。没有被拒绝过的
 * 返回 false，照常结束。
 */
const stopAfterBusy = (
  db: Db,
  {
    id,
    from,
    why,
    userId,
    onlyIf = sql<boolean>`true`,
  }: {
    id: string;
    from: JobStatus[];
    why: string;
    userId?: string;
    onlyIf?: RawBuilder<boolean>;
  },
) =>
  move(db, id, {
    from,
    to: 'unknown',
    onlyIf: sql<boolean>`busy_refusals > 0 and ${onlyIf}`,
    message: `${why}。先前供应商太忙，没有收，可能没有扣费，也可能有，等人决定`,
    set: {
      problem: `${why}。先前供应商太忙，没有收，可能没有扣费，也可能有`,
      cost_cents: sql<number>`estimated_cents * busy_refusals`,
      provider_status: null,
      cancel_requested_at: null,
    },
    ...(userId ? { userId } : {}),
  });

/**
 * 太忙停下的，由人决定再试一次，再占用一份预算。prepare 在同一个事务里先锁住作品、核对预算。
 */
export const retryBusy = (
  db: Db,
  { id, estimatedCents }: { id: string; estimatedCents: number },
  userId: string,
  prepare: (trx: Transaction<Database>) => Promise<void>,
) =>
  move(db, id, {
    from: ['unknown'],
    to: 'queued',
    onlyIf: sql<boolean>`busy_refusals > 0`,
    message: `由人决定再试一次，再占用预算 ${yuan(estimatedCents)}`,
    set: { ...FRESH, refused_since: null, cost_cents: sql<number>`cost_cents + estimated_cents` },
    userId,
    prepare,
  });

/** 不知道供应商有没有收到，继续占用预算，等人决定，不自动重交。 */
export async function markUnknown(db: Db, id: string, reason: string): Promise<boolean> {
  const mark = (isCancelled: boolean) => {
    // 取消过的写明，不然人会以为已经取消了，不去处理。
    const problem = isCancelled ? `你取消过，可能已经扣费，请到控制台核对。${reason}` : reason;
    return move(db, id, {
      from: ['submitting'],
      to: 'unknown',
      onlyIf: isCancelled
        ? sql<boolean>`cancel_requested_at is not null`
        : sql<boolean>`cancel_requested_at is null`,
      message: `不确定供应商有没有收到：${problem}`,
      // 不知道收到没有，就不能再照“取消”处理，由人决定。
      set: {
        problem,
        resubmit_until: null,
        cancel_requested_at: null,
        // 先前太忙被拒绝过的也可能扣了费，一起占着。之后由人按“状态不明”处理，不再算太忙。
        cost_cents: sql<number>`greatest(cost_cents, case when busy_refusals > 0
          then estimated_cents * (busy_refusals + 1) else 0 end)`,
        busy_refusals: 0,
      },
    });
  };
  // 最后一次是防两步中间刚好点了取消。
  return (await mark(true)) || (await mark(false)) || mark(true);
}

/** 正在提交的，人有没有要求取消。 */
export async function isCancelRequested(db: Db, id: string): Promise<boolean> {
  const row = await db
    .selectFrom('jobs')
    .select('cancel_requested_at')
    .where('id', '=', id)
    .executeTakeFirst();
  return row?.cancel_requested_at != null;
}

/**
 * 确定这一次没有执行，例如太频繁：回到排队，过一会儿自动再交。预算一直占着。
 * paused：要人先处理，例如充值，所以标成暂停，提醒他。
 */
export const returnToQueue = (
  db: Db,
  sent: Sent,
  reason: string,
  delayMs: number,
  { paused = false, stall }: { paused?: boolean; stall?: Stall | undefined } = {},
) =>
  writeBack(db, sent, {
    from: ['submitting'],
    to: 'queued',
    message: paused ? reason : `这次没有提交成，过一会儿自动再试：${reason}`,
    set: {
      resubmit_until: null,
      vendor_account: null,
      problem: paused ? reason : `还没有提交，会自动再试：${reason}`,
      provider_status: paused ? 'paused' : null,
      ...(paused ? { paused_at: PAUSED_AT } : {}),
      attempts: sql<number>`attempts + 1`,
      next_attempt_at: after(delayMs),
      refused_since: sql<Date>`coalesce(refused_since, now())`,
      ...stalledBy(stall),
    },
  });

/** 停了又试、试了又停，也从第一次停下算起。 */
const PAUSED_AT = sql<Date>`coalesce(paused_at, now())`;
/** 查不到进展从第一次算起，中间换了原因也接着算。只有连续说没有这个任务的次数，别的回答一来就重新数。 */
const stalledBy = (stall: Stall | undefined) =>
  stall
    ? {
        stall,
        stalled_since: sql<Date>`coalesce(stalled_since, now())`,
        missing_times: stall === 'missing' ? sql<number>`missing_times + 1` : 0,
      }
    : NOT_STALLED;

/** 余额不足停下之后又变了，不自动接着交，等人确认。预算一直占着，取消才释放。 */
export const askToConfirm = (
  db: Db,
  { id, paused_at }: Pick<Selectable<Database['jobs']>, 'id' | 'paused_at'>,
  reasons: readonly ConfirmReason[],
) => {
  const why = reasons.map((reason) => CONFIRM_REASON_LABELS[reason]).join('，');
  const problem = `余额不足停下之后，${why}，所以没有自动接着交，要你确认`;
  return move(db, id, {
    from: ['queued'],
    to: 'queued',
    // 确认过、还没有轮到的，paused_at 已经清掉了。核对时还停着、写的时候已经不停了，就是主人刚刚确认过，不能再
    // 标回去，不然那次确认就白点了。
    onlyIf: sql<boolean>`(paused_at is null) = ${paused_at === null}
      and (paused_at is not null or confirmed_key is not null) and confirm_reasons is null`,
    message: problem,
    set: {
      problem,
      confirm_reasons: [...reasons],
      provider_status: 'paused',
      paused_at: PAUSED_AT,
    },
  });
};

/** 供应商每分钟收的次数到了，先不交，过一会儿再来。没有联系过供应商，所以不算失败，也不写记录。 */
export const waitForTurn = (db: Db, id: string, delayMs: number) =>
  db
    .updateTable('jobs')
    .set({ next_attempt_at: after(delayMs) })
    .where('id', '=', id)
    .where('status', '=', 'queued')
    .execute();

/**
 * 余额不足：同一个供应商还在排队的配音、试听和图都不再交，交上去结果也一样。确定没有执行，所以释放预算，充值之后
 * 由人重新生成。不像视频那样停着等：它们很快就好，重新点一次就行，也就不用再核对停下的内容变了没有。
 */
export async function failQueuedOf(db: Db, providerId: string, reason: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const rows = await trx
      .updateTable('jobs')
      .set({ status: 'failed', problem: reason, provider_status: null, ...RELEASED })
      .where('provider_id', '=', providerId)
      .where('kind', 'in', ['speech', 'voice_sample', 'image'])
      .where('status', '=', 'queued')
      .returning(['id', 'work_id'])
      .execute();
    const message = `${reason}。没有提交，已释放预算`;
    await recordEvents(
      trx,
      rows.map((row) => ({ id: row.id, workId: row.work_id, status: 'failed', message })),
    );
  });
}

/**
 * 同一个供应商其余还在排队的，也先等这么久再交：这时交上去结果一样，还会让供应商觉得太频繁。
 * paused 是要人先处理的原因，写在每一个上面；只是太频繁时不写。
 *
 * 只停视频。出图和整理提示词是一次请求就有结果，没有“余额不足停下、充值后要你确认”这一套：停下来的内容由
 * held-content.ts 按生成段核对，图片没有生成段。它们交不上去时，按各自的错误结束或者自己再试。
 */
export async function holdQueue(
  db: Db,
  { id, provider_id }: Pick<Selectable<Database['jobs']>, 'id' | 'provider_id'>,
  delayMs: number,
  paused?: string,
) {
  if (!provider_id) return;
  await db
    .updateTable('jobs')
    .set({
      next_attempt_at: sql<Date>`greatest(next_attempt_at, ${after(delayMs)})`,
      ...(paused
        ? { problem: paused, provider_status: 'paused' as const, paused_at: PAUSED_AT }
        : {}),
    })
    .where('provider_id', '=', provider_id)
    .where('kind', '=', 'video')
    .where('status', '=', 'queued')
    // 等着人确认的，原因写的是别的。
    .where('confirm_reasons', 'is', null)
    .where('id', '<>', id)
    .execute();
}

/** 确定没有结果，也没有扣费：供应商拒绝、生成失败、审核不通过，或者素材准备不了。 */
export const fail = async (db: Db, sent: Sent, reason: string): Promise<boolean> =>
  // 已经交给供应商、有编号的，不会有“太忙”。
  ((sent.status === 'queued' || sent.status === 'submitting') &&
    (await stopAfterBusy(db, { id: sent.id, from: [sent.status], why: reason }))) ||
  writeBack(db, sent, {
    from: ['queued', 'submitting', 'submitted'],
    to: 'failed',
    message: `${reason}。已释放预算`,
    set: {
      problem: reason,
      provider_status: null,
      resubmit_until: null,
      confirm_reasons: null,
      ...RELEASED,
    },
  });

/**
 * 不收钱的不再等：机器一直连不上、一直出错，或者说没有这个任务，也可能是人不要了。都不会再扣费，所以直接释放。
 * 可能只是隧道断了、地址填错了，编号留着，之后还能用 resumeWaiting 接着查。
 */
export const stopFree = (db: Db, sent: Sent, reason: string, userId?: string) =>
  writeBack(db, sent, {
    from: ['submitted', 'downloading'],
    to: 'failed',
    message: reason,
    set: {
      problem: reason,
      provider_status: null,
      cancel_requested_at: null,
      stopped_at: NOW,
      // 不会再扣费，所以不算还在等的，马上能重新生成。
      overdue_at: null,
      ...NOT_STALLED,
      ...RELEASED,
    },
    ...(userId ? { userId } : {}),
  });

/** 供应商处理过了，但没有给结果，也没有写明收不收费。按已经扣费记，宁可多算。 */
export const failCharged = (db: Db, sent: Sent, reason: string, cents: number) =>
  writeBack(db, sent, {
    from: ['submitting'],
    to: 'failed',
    message: `${reason}。供应商没有写明这种情况收不收费，先按扣费记 ${yuan(cents)}`,
    set: { problem: reason, cost_cents: cents, cost_state: 'settled' },
  });

// ---- 恢复备份 ----

/**
 * 刚恢复了一份旧的备份，还没有启动后台时用。备份里还没有交给供应商的真实任务，备份之后可能已经交过，也可能扣了
 * 费，这里看不出来，所以一个都不能再自动交：
 *
 * - 视频、配音和图片标为状态不明，占用保留，由人核对之后决定。
 * - 拆剧本和整理提示词没有“状态不明”，标为失败，照“中断了”的规矩按预计的记账。
 * - 等着提示词的图片还没有定下要发什么，数据库不让它变成状态不明，也标为失败，按预计的记账。
 *
 * - 供应商太忙停下、等人决定的图，状态和占用都不变，只写明备份之后可能又试过。
 *
 * agent 提的、等主人批准的也全部作废，给它的额度也收回：备份之后可能已经批准过、花过钱了。
 *
 * 已经有编号的照常接着取，不动。模拟的不花钱，也不动。正在提交的拆剧本和整理提示词，本来就由
 * recoverInterrupted 结束，不会再交。
 */
export async function settleRestored(
  db: Db,
  /** 备份是什么时候的，写进记录给人看。 */
  takenAt: string,
): Promise<Settled> {
  const rows = await db
    .selectFrom('jobs')
    .select(['id', 'kind', 'status', 'prompt_job_id', 'final_input', 'model', 'simulated'])
    .where('simulated', '=', false)
    .where('status', 'in', ['queued', 'submitting'])
    // 图片在前：提示词标为失败时，会把还在等它的图片当成没有花钱的释放掉。
    .orderBy(sql`kind = 'image_prompt'`)
    .orderBy('id')
    .execute();
  const count: Settled = { unknown: 0, onOwnMachine: 0, failed: 0, retried: 0 };
  const why = `恢复了 ${takenAt} 的备份，这个任务当时还没有交给供应商，之后可能已经交过、扣过费`;
  const cleared = {
    provider_status: null,
    resubmit_until: null,
    confirm_reasons: null,
    paused_at: null,
    confirmed_key: null,
    cancel_requested_at: null,
    ...NOT_STALLED,
  } as const;
  for (const row of rows) {
    const { id, kind, status, prompt_job_id, final_input } = row;
    const isText = kind === 'breakdown' || kind === 'image_prompt';
    if (isText && status === 'submitting') continue;
    if (isText || (prompt_job_id !== null && final_input === null)) {
      const problem = `${why}，所以没有再做。可以重新来一次`;
      await move(db, id, {
        from: ['queued'],
        to: 'failed',
        message: `${problem}。不确定有没有扣费，先按预计的记`,
        set: { ...cleared, problem, cost_state: 'settled', cost_cents: sql`estimated_cents` },
      });
      count.failed += 1;
      continue;
    }
    // 自己部署的不收钱，也没有控制台。
    const isFree = isFreeJob(row);
    const problem = isFree
      ? `恢复了 ${takenAt} 的备份，这个任务当时还没有交给你的机器，之后可能已经交过`
      : `${why}。请到控制台核对`;
    await move(db, id, {
      from: ['queued', 'submitting'],
      to: 'unknown',
      message: problem,
      set: {
        ...cleared,
        problem,
        // 先前太忙被拒绝过的，每一次都可能扣了费，和 markUnknown 一样一起占着。
        cost_cents: sql<number>`greatest(cost_cents, estimated_cents * (busy_refusals + 1))`,
        busy_refusals: 0,
      },
    });
    if (isFree) count.onOwnMachine += 1;
    else count.unknown += 1;
  }
  await voidApprovals(db, takenAt);
  await endAllowances(db);
  const busy = await db
    .selectFrom('jobs')
    .select(['id', 'work_id', 'problem'])
    .where('simulated', '=', false)
    .where('status', '=', 'unknown')
    .where('busy_refusals', '>', 0)
    .orderBy('id')
    .execute();
  for (const { id, work_id, problem } of busy) {
    const note = `恢复了 ${takenAt} 的备份，这张图之后可能又试过，也可能已经花钱做好了。再试之前，先到控制台核对`;
    count.retried += 1;
    // 恢复过再恢复的，只留最近这一次的说明。
    const [before] = problem.split('恢复了 ');
    const problemNow = `${before}${before && !/[。\s]$/.test(before) ? '。' : ''}${note}`;
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('jobs').set({ problem: problemNow }).where('id', '=', id).execute();
      await recordEvent(trx, { id, workId: work_id, status: 'unknown', message: note });
    });
  }
  return count;
}

async function voidApprovals(db: Db, takenAt: string): Promise<void> {
  if (!(await hasTable(db, 'agent_approvals'))) return;
  await db
    .updateTable('agent_approvals')
    .set({
      status: 'void',
      reason: `恢复了 ${takenAt} 的备份，在那之后可能已经批准过`,
      maybe_done: true,
      decided_at: sql<Date>`now()`,
    })
    .where('status', '=', 'pending')
    .execute();
}

/** 额度也全部收回：备份之后花掉的，这里不知道，接着用就会超过。 */
async function endAllowances(db: Db): Promise<void> {
  if (!(await hasTable(db, 'agent_allowances'))) return;
  await db
    .updateTable('agent_allowances')
    .set({ ended_at: sql<Date>`now()` })
    .where('ended_at', 'is', null)
    .execute();
}

/** 更新没有成功、换回旧版时，恢复的是旧的结构，那时可能还没有这张表。 */
async function hasTable(db: Db, name: string): Promise<boolean> {
  const { rows } = await sql<{ exists: boolean }>`
    select to_regclass(${name}) is not null as exists`.execute(db);
  return rows[0]?.exists === true;
}

export interface Settled {
  /** 改成“状态不明”的，要到供应商的控制台核对。 */
  unknown: number;
  /** 也改成“状态不明”，但是交给自己部署的机器的，不收钱，不用核对。 */
  onOwnMachine: number;
  /** 改成“没有成功”的。 */
  failed: number;
  /** 供应商太忙停下的图，备份之后可能又试过。 */
  retried: number;
}

// ---- 查询 ----

/** 供应商那边的进展。查询成功了，之前的失败说明也不再需要。 */
export async function updateProgress(
  db: Db,
  sent: Sent,
  providerStatus: 'queued' | 'running' | 'paused',
  delayMs: number,
  {
    problem = '',
    expiresAt,
    overdueAt: overdue,
  }: {
    /** 暂停的原因和怎么办。 */
    problem?: string;
    /** 供应商说的最晚时间。 */
    expiresAt?: Date | undefined;
    /** 到什么时候还没有结果，就让人决定。不填就按最晚时间算。 */
    overdueAt?: Date | undefined;
  } = {},
) {
  const written = await db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom('jobs')
      .select(['work_id', 'provider_status'])
      .where(unchanged(sent))
      .where('status', '=', 'submitted')
      .forNoKeyUpdate()
      .executeTakeFirst();
    if (!before) return false;
    await trx
      .updateTable('jobs')
      .set({
        provider_status: providerStatus,
        problem,
        attempts: 0,
        ...NOT_STALLED,
        next_attempt_at: after(delayMs),
        ...(expiresAt ? { expires_at: expiresAt, overdue_at: overdueAt(expiresAt) } : {}),
        ...(overdue ? { overdue_at: overdue } : {}),
      })
      .where('id', '=', sent.id)
      .execute();
    // 暂停要人处理，所以什么时候暂停、什么时候恢复都留下记录。
    const isPaused = providerStatus === 'paused';
    if (isPaused !== (before.provider_status === 'paused')) {
      await recordEvent(trx, {
        id: sent.id,
        workId: before.work_id,
        status: 'submitted',
        message: isPaused ? problem : '供应商已经恢复处理',
      });
    }
    return true;
  });
  if (!written) await logDiscarded(db, sent, '供应商那边的进展');
}

/** 上传素材、再次提交、查询或下载暂时失败，过一会儿再试。只是推迟，不改状态。 */
export async function postpone(
  db: Db,
  sent: Sent,
  problem: string,
  delayMs: number,
  {
    counts = true,
    stall,
  }: {
    /** 算不算任务自己的一次失败。例如被限流就不算，是我们问得太多。 */
    counts?: boolean;
    /** 自己部署的机器查不到进展，记下从什么时候开始。 */
    stall?: Stall;
  } = {},
) {
  const { numUpdatedRows } = await db
    .updateTable('jobs')
    .set((eb) => ({
      problem,
      attempts: eb('attempts', '+', counts ? 1 : 0),
      next_attempt_at: after(delayMs),
      ...stalledBy(stall),
    }))
    .where(unchanged(sent))
    .where('status', 'in', ['queued', 'submitting', 'submitted', 'downloading'])
    .executeTakeFirstOrThrow();
  if (numUpdatedRows === 0n) await logDiscarded(db, sent, problem);
}

/** 连续查询失败这么多次之后，人可以决定不再等。暂时的故障一般在这之前就恢复了。 */
const STUCK_ATTEMPTS = 5;
const HOUR_MS = 60 * 60_000;
/** 过了供应商说的最晚时间，再等这么久。 */
const GRACE_MS = HOUR_MS;
/**
 * 到什么时候还没有结果，就一定不正常了。没有期限的实时任务按 24 小时算，平常几分钟就好；
 * 不知道期限的批量按供应商允许的最长期限 7 天算，查到期限后会改成准确的。
 */
const overdueAt = (expiresAt: Date | null, from: 'now()' | 'created_at' = 'now()') =>
  expiresAt
    ? new Date(expiresAt.getTime() + GRACE_MS)
    : sql<Date>`${sql.raw(from)} + case when video_mode = 'batch' then interval '169 hours'
        else interval '24 hours' end`;
/**
 * 人填的编号可能是别的批次的，查询时记下的期限也就是那一批的。改填或者发现填错时要去掉，
 * 否则别的批次早就过期，会让人以为自己的也不会再扣费。
 */
const OWN_LIMITS = {
  expires_at: sql<Date | null>`case when claimed then null else expires_at end`,
  overdue_at: sql<Date | null>`case when claimed then null else overdue_at end`,
};
/** 由人接着查时，时限仍按原来的算；没有记过的，按这个任务是什么时候提交的算，不重新等一遍。 */
const KEEP_OVERDUE = sql<Date>`coalesce(overdue_at, ${overdueAt(null, 'created_at')})`;
const OWN_OVERDUE = sql<Date>`coalesce(${OWN_LIMITS.overdue_at}, ${overdueAt(null, 'created_at')})`;

type Waiting = Pick<Selectable<Database['jobs']>, 'status' | 'attempts' | 'overdue_at' | 'stall'>;
/** 早就该有结果了。在这之前供应商都可能还在做，做完就会扣费。 */
export const isOverdue = ({ overdue_at }: Pick<Waiting, 'overdue_at'>) =>
  overdue_at !== null && overdue_at.getTime() < Date.now();
/**
 * 一直查不到结果，例如密钥失效。后台还会接着查，但要让人知道，也能由人结束。自己部署的机器查不到进展的不算：
 * 等几分钟会自己停下，见 stopFree。
 */
export const isStuck = (job: Waiting) =>
  job.status === 'submitted' &&
  job.stall === null &&
  (job.attempts >= STUCK_ATTEMPTS || isOverdue(job));
const OVERDUE = sql<boolean>`overdue_at < now()`;
const STUCK = sql<boolean>`(attempts >= ${STUCK_ATTEMPTS} or overdue_at < now())`;

/** 供应商那边已经结束，但拿不到视频，有没有扣费要人去核对。不用再等，人马上就能决定。 */
export async function needsChecking(db: Db, sent: Sent, problem: string, delayMs: number) {
  const { numUpdatedRows } = await db
    .updateTable('jobs')
    .set({
      problem,
      provider_status: null,
      overdue_at: sql<Date>`least(overdue_at, now())`,
      next_attempt_at: after(delayMs),
    })
    .where(unchanged(sent))
    .where('status', '=', 'submitted')
    .executeTakeFirstOrThrow();
  if (numUpdatedRows === 0n) await logDiscarded(db, sent, problem);
}

/** 中断的任务这次处理不了，过一会儿再试。返回一共试了几次，任务已经不在“提交中”时为 null。 */
export async function postponeRecovery(
  db: Db,
  id: string,
  delayMs: number,
): Promise<number | null> {
  const row = await db
    .updateTable('jobs')
    .set((eb) => ({ attempts: eb('attempts', '+', 1), next_attempt_at: after(delayMs) }))
    .where('id', '=', id)
    .where('status', '=', 'submitting')
    .returning('attempts')
    .executeTakeFirst();
  return row?.attempts ?? null;
}

/** 供应商那边没有这个编号。可能是填错了，也可能已经过了 7 天，还是由人决定。 */
export const loseTrack = (db: Db, sent: Sent, reason = '供应商那里查不到这个编号') =>
  writeBack(db, sent, {
    from: ['submitted'],
    to: 'unknown',
    message: `${reason}：${sent.provider_job_id}`,
    set: {
      problem: `${reason}：${sent.provider_job_id}`,
      provider_job_id: null,
      provider_status: null,
      cancel_requested_at: null,
      ...OWN_LIMITS,
    },
  });

/** 供应商已经生成好，按实际用量结算，接着下载。钱在这时已经花了，下载失败也不退。 */
export const startDownloading = (
  db: Db,
  sent: Sent,
  cents: number,
  /** 供应商没有给用量时，说明是按什么算的。 */
  basis = '按实际用量',
) =>
  writeBack(db, sent, {
    from: ['submitted'],
    to: 'downloading',
    message: cents > 0 ? `已生成，${basis}结算 ${yuan(cents)}，开始下载` : '已生成，开始下载',
    set: {
      cost_cents: cents,
      cost_state: 'settled',
      provider_status: null,
      cancel_requested_at: null,
      ...FRESH,
    },
  });

// ---- 保存结果 ----

/**
 * 收到了没有编号、不能再取的结果，例如配音。钱已经花了，所以先在一个事务里结算并把内容原样存下，
 * 之后写文件、检查、入库哪一步出错都能重来。
 */
export async function receiveResult(
  db: Db,
  id: string,
  content: Uint8Array,
  cents: number,
  {
    expectedMs,
    revisedPrompt,
  }: {
    /** 供应商说的时长。之后每次重新检查都要用，不然只有一半的 MP3 查不出来。 */
    expectedMs?: number | undefined;
    /** 图片模型改写之后、实际用的提示词。 */
    revisedPrompt?: string | null | undefined;
  } = {},
): Promise<boolean> {
  const keep = (trx: Kysely<Database>, job: { id: string; workId: string }) =>
    trx
      .insertInto('received_results')
      .values({
        job_id: job.id,
        work_id: job.workId,
        content: Buffer.from(content),
        expected_ms: expectedMs ?? null,
        media_id: null,
        info: null,
      })
      .onConflict((conflict) => conflict.column('job_id').doNothing())
      .execute();
  const received = await move(db, id, {
    from: ['submitting', 'unknown'],
    to: 'downloading',
    message: `已生成，按实际用量结算 ${yuan(cents)}，正在保存`,
    set: {
      ...{ cost_cents: cents, cost_state: 'settled', ...FRESH },
      ...(revisedPrompt ? { revised_prompt: revisedPrompt.slice(0, 20_000) } : {}),
    },
    attach: async (trx, job) => {
      await keep(trx, job);
    },
  });
  if (received) return true;
  // 重复执行时已经存过。如果是等待时有人先处理了，内容也留下，不悄悄丢掉。
  const job = await db
    .selectFrom('jobs')
    .select(['work_id', 'status'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  if (job.status === 'downloading' || job.status === 'succeeded') return true;
  await keep(db, { id, workId: job.work_id });
  await note(db, id, '结果到得太晚，没有采用，内容还留着');
  return false;
}

/**
 * 没有通过检查的文件，留给人看或听，再决定用不用。info 是能播放的部分，完全打不开时为 null。
 * 每个任务只留一份，新的更好才换：重新下载可能只收到一半，或者是“链接已过期”的网页，不能把先前
 * 好的换掉。用不上的那一份返回给调用的人删除。
 */
export async function keepRejected(
  db: Db,
  sent: Sent,
  file: { mediaId: string; info: ReceivedInfo | null; problem: string },
): Promise<string | null> {
  const { mediaId, problem } = file;
  const info = file.info && JSON.stringify(file.info);
  const kept = await db.transaction().execute(async (trx) => {
    const job = await trx
      .selectFrom('jobs')
      .select('work_id')
      .where(unchanged(sent))
      .forUpdate()
      .executeTakeFirst();
    if (!job) return null;
    const previous = await trx
      .selectFrom('received_results')
      .select(['media_id', 'info'])
      .where('job_id', '=', sent.id)
      .executeTakeFirst();
    if (previous?.media_id && previous.media_id !== mediaId) {
      if (!isBetter(file.info, previous.info as ReceivedInfo | null)) return { unwanted: mediaId };
    }
    await trx
      .insertInto('received_results')
      .values({
        job_id: sent.id,
        work_id: job.work_id,
        content: null,
        expected_ms: null,
        media_id: mediaId,
        info,
        problem,
      })
      .onConflict((conflict) =>
        conflict.column('job_id').doUpdateSet({ media_id: mediaId, info, problem }),
      )
      .execute();
    return { unwanted: previous?.media_id === mediaId ? null : (previous?.media_id ?? null) };
  });
  if (kept) return kept.unwanted;
  // 这是旧编号的文件，不能留在这个任务名下。
  await logDiscarded(db, sent, '没有通过检查的文件');
  return mediaId;
}

/** 能播放的更长才算更好；一样长时，中间没有损坏的更好。分不出来就不换。 */
function isBetter(next: ReceivedInfo | null, previous: ReceivedInfo | null): boolean {
  if (!next || !previous) return next !== null;
  const longer = next.durationMs - previous.durationMs;
  if (Math.abs(longer) > DURATION_TOLERANCE_MS) return longer > 0;
  return next.intact && !previous.intact;
}

async function forgetReceived(trx: Kysely<Database>, id: string) {
  await trx.deleteFrom('received_results').where('job_id', '=', id).execute();
}

/** intact：从头到尾解码没有出错，只是和供应商说的对不上。 */
export type ReceivedInfo = AudioVideoInfo & { byteSize: number; intact: boolean };
/** 图片没有时长。 */
interface PictureInfo {
  contentType: ImageContentType;
  durationMs: null;
  width: number;
  height: number;
}
export type ResultFile = (AudioVideoInfo | PictureInfo) & { byteSize: number; mediaId: string };

/**
 * 文件已经写好，也通过了检查。加上记录、挂到任务上、标为完成、删掉先前留下的内容，
 * 都在同一个事务里。视频、配音和图片都走这里。
 */
export const saveResult = (db: Db, sent: Sent, file: ResultFile, note = '') =>
  writeBack(db, sent, {
    from: ['downloading'],
    to: 'succeeded',
    message: `已检查并保存${note}`,
    set: { problem: '' },
    attach: async (trx, job) => {
      await attachResult(trx, job, file);
      await forgetReceived(trx, job.id);
    },
  });

export const failDownload = (db: Db, sent: Sent, reason: string) =>
  writeBack(db, sent, {
    from: ['downloading'],
    to: 'download_failed',
    message: `没有保存下来：${reason}`,
    set: { problem: reason },
  });

/** 把结果挂到任务上。文件要先写好。 */
export async function attachResult(
  trx: Transaction<Database>,
  job: { id: string; workId: string },
  file: ResultFile,
) {
  await insertMedia(trx, job.workId, file);
  await trx
    .insertInto('job_files')
    .values({
      job_id: job.id,
      work_id: job.workId,
      role: 'result',
      position: 1,
      media_id: file.mediaId,
    })
    .execute();
}

export async function insertMedia(trx: Kysely<Database>, workId: string, file: ResultFile) {
  await trx
    .insertInto('media_files')
    .values({
      id: file.mediaId,
      request_id: crypto.randomUUID(),
      work_id: workId,
      content_type: file.contentType,
      byte_size: file.byteSize,
      width: file.width,
      height: file.height,
      duration_ms: file.durationMs,
    })
    .execute();
}

// ---- 拆剧本 ----

/** 文字模型正在回答，已经收到多少字。只用来显示进度，丢了也没有关系。 */
export async function updateReceived(db: Db, id: string, receivedChars: number) {
  await db
    .updateTable('jobs')
    .set({ received_chars: receivedChars })
    .where('id', '=', id)
    .where('status', '=', 'submitting')
    .execute();
}

export interface TextAnswer {
  /** 第几次请求。 */
  number: number;
  raw: string;
  /** 不是合法 JSON 时为 undefined。 */
  value: unknown;
  problems: string[];
  /** 不能再问的原因：没有正常写完，或者程序核对不了。只是不合格时为 null。 */
  failure: string | null;
  usage: TextTokens | null;
  /** 还要写进任务记录的话，例如供应商报告的用量不合理。 */
  note?: string;
}

/**
 * 收到一次回答，先原样存下并记上用量，再决定用不用、要不要重问。问题说明里有模型写的引文，
 * 和原文一样可能有数据库存不了的字符。
 */
export async function saveAnswer(db: Db, id: string, answer: TextAnswer): Promise<void> {
  const { number, raw, value, failure, usage, note } = answer;
  const problems = answer.problems.map(toStorable);
  await db.transaction().execute(async (trx) => {
    const job = await trx
      .selectFrom('jobs')
      .select(['work_id', 'status', 'usage'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const added = await trx
      .insertInto('job_answers')
      .values({
        job_id: id,
        work_id: job.work_id,
        number,
        raw: toStorable(raw),
        value: value === undefined ? null : JSON.stringify(value),
        problems: JSON.stringify(problems),
        failure,
        usage: usage && JSON.stringify(usage),
      })
      .onConflict((conflict) => conflict.columns(['job_id', 'number']).doNothing())
      .returning('number')
      .executeTakeFirst();
    // 上一次其实已经存好了，用量不能再加一遍。
    if (!added) return;
    const total = addUsage(job.usage as TextTokens | null, usage);
    await trx
      .updateTable('jobs')
      .set({ usage: total && JSON.stringify(total), received_chars: raw.length })
      .where('id', '=', id)
      .execute();
    const found =
      value === undefined
        ? `不能用：${problems.join('；')}`
        : problems.length > 0
          ? `有 ${problems.length} 处不合格`
          : '全部合格';
    const message = `第 ${number} 次回答${found}${note ? `。${note}` : ''}`;
    await recordEvent(trx, { id, workId: job.work_id, status: job.status, message });
  });
}

/** 拆好了：按用量结算，同时建好拆分稿，都在一个事务里。only 不为 null 时只拆了几段，另外存。 */
export const finishBreakdown = (
  db: Db,
  job: { id: string; createdBy: string; scriptEpisodeId: string; only: number[] | null },
  draft: { content: BreakdownContent; problems: string[] },
  cents: number,
  message: string,
) =>
  move(db, job.id, {
    from: ['submitting'],
    to: 'succeeded',
    message,
    set: { problem: '', cost_cents: cents, cost_state: 'settled' },
    attach: async (trx, { workId }) => {
      const problems = JSON.stringify(draft.problems.map(toStorable));
      if (job.only) {
        await trx
          .insertInto('partial_breakdowns')
          .values({
            job_id: job.id,
            work_id: workId,
            script_episode_id: job.scriptEpisodeId,
            paragraphs: job.only,
            content: JSON.stringify(draft.content),
            problems,
          })
          .execute();
        return;
      }
      await insertBreakdown(trx, {
        jobId: job.id,
        workId,
        scriptEpisodeId: job.scriptEpisodeId,
        userId: job.createdBy,
        content: draft.content,
        problems: draft.problems,
      });
    },
  });

/** 任务的结果建成一份新的拆分稿，返回它的编号。 */
export async function insertBreakdown(
  trx: Transaction<Database>,
  draft: {
    jobId: string;
    workId: string;
    scriptEpisodeId: string;
    userId: string;
    content: BreakdownContent;
    problems: readonly string[];
  },
): Promise<string> {
  const saveId = crypto.randomUUID();
  const { id } = await trx
    .insertInto('breakdowns')
    .values({
      work_id: draft.workId,
      script_episode_id: draft.scriptEpisodeId,
      job_id: draft.jobId,
      problems: JSON.stringify(draft.problems.map(toStorable)),
      save_id: saveId,
      episode_id: null,
      confirm_request_id: null,
      confirmed_by: null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await trx
    .insertInto('breakdown_versions')
    .values({
      breakdown_id: id,
      work_id: draft.workId,
      version: 1,
      save_id: saveId,
      label: '拆好时的样子',
      content: JSON.stringify(draft.content),
      created_by: draft.userId,
    })
    .execute();
  return id;
}

/**
 * 图片提示词整理好了，按用量结算。写了什么在 job_answers 里。等着它的图片在同一个事务里补上实际要发的
 * 内容，接着就能开始；这之前取消的不受影响。
 */
export const finishImagePrompt = (
  db: Db,
  id: string,
  written: WrittenImagePrompt,
  cents: number,
  message: string,
) =>
  move(db, id, {
    from: ['submitting'],
    to: 'succeeded',
    message,
    set: { problem: '', cost_cents: cents, cost_state: 'settled' },
    attach: async (trx, { workId }) => {
      const waiting = await trx
        .selectFrom('jobs')
        .select(['id', 'input'])
        .where('prompt_job_id', '=', id)
        .where('status', '=', 'queued')
        .orderBy('id')
        .forUpdate()
        .execute();
      for (const image of waiting) {
        const input = completeImage(image.input as WaitingImageInput, written);
        await trx
          .updateTable('jobs')
          .set({ final_input: JSON.stringify(input), next_attempt_at: NOW })
          .where('id', '=', image.id)
          .execute();
      }
      await recordEvents(
        trx,
        waiting.map((image) => ({
          id: image.id,
          workId,
          status: 'queued',
          message: '提示词整理好了，等着出图',
        })),
      );
    },
  });

/** 没有拆成，或者提示词没有整理成。cents 为 null 表示确定没有执行，没有花钱。 */
export const failBreakdown = (db: Db, id: string, problem: string, cents: number | null) =>
  move(db, id, {
    from: ['submitting'],
    to: 'failed',
    message: cents === null ? `${problem}。没有花钱` : `${problem}。记下花费 ${yuan(cents)}`,
    set: {
      problem,
      ...(cents === null ? RELEASED : { cost_cents: cents, cost_state: 'settled' }),
    },
  });

// ---- 人的操作 ----

/** 还没有提交的直接取消。等着同一份提示词的图全部取消了，还没有开始的整理也一起取消，不为它花钱。 */
export const cancelQueued = async (db: Db, id: string, userId: string): Promise<boolean> =>
  (await stopAfterBusy(db, { id, from: ['queued'], why: '不再自动试了', userId })) ||
  move(db, id, {
    from: ['queued'],
    to: 'cancelled',
    message: '提交前取消，已释放预算',
    set: { ...RELEASED, provider_status: null, confirm_reasons: null },
    userId,
    // 先锁提示词再改图，和 releaseWaiting 的先后一样；同时取消两张时，后一张才看得到前一张已经取消。
    prepare: async (trx) => {
      await trx
        .selectFrom('jobs')
        .select('id')
        .where('id', '=', (eb) =>
          eb.selectFrom('jobs as image').select('image.prompt_job_id').where('image.id', '=', id),
        )
        .forNoKeyUpdate()
        .execute();
    },
    attach: async (trx) => {
      const prompt = await trx
        .updateTable('jobs')
        .set({ ...RELEASED, status: 'cancelled' })
        .where('id', '=', (eb) =>
          eb.selectFrom('jobs as image').select('image.prompt_job_id').where('image.id', '=', id),
        )
        .where('status', '=', 'queued')
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('jobs as image')
                .select('image.id')
                .whereRef('image.prompt_job_id', '=', 'jobs.id')
                .where('image.status', '=', 'queued'),
            ),
          ),
        )
        .returning(['id', 'work_id'])
        .executeTakeFirst();
      if (!prompt) return;
      await recordEvent(trx, {
        id: prompt.id,
        workId: prompt.work_id,
        status: 'cancelled',
        message: '等着它的图都取消了，没有整理，已释放预算',
        userId,
      });
    },
  });

const CANCELLED = { ...RELEASED, provider_status: null, confirm_reasons: null } as const;

/** 要取消的几个，各自怎么样了。 */
export interface CancelResult {
  cancelled: number;
  /** 正好在提交，已经记下要取消。 */
  submitting: number;
  /** 取消不了的，锁住之后看到的样子。 */
  rest: { status: JobStatus; cents: number }[];
}

/**
 * 还没有交给供应商的，一起取消。which 写明是哪些。正好在提交的，不知道供应商收到没有，所以先记下：没交成、
 * 要回到排队时就直接取消；交成了，能取消的再请供应商取消；没收到回答的，不再交，标为状态不明，等人决定。
 *
 * 先全部锁住再分开处理。不然刚看过还在排队的，可能在取消之前开始提交，两边都漏掉。
 */
const cancelUnsubmitted = (
  db: Db,
  which: RawBuilder<boolean>,
  message: string,
  userId: string,
): Promise<CancelResult> =>
  db.transaction().execute(async (trx) => {
    const rows = await trx
      .selectFrom('jobs')
      .select(['id', 'work_id', 'status', 'cost_cents'])
      .where(which)
      .orderBy('id')
      .forUpdate()
      .execute();
    const queued = rows.filter(({ status }) => status === 'queued');
    const submitting = rows.filter(({ status }) => status === 'submitting');
    const update = async (
      own: typeof rows,
      status: 'cancelled' | 'submitting',
      set: UpdateObject<Database, 'jobs'>,
      text: string,
    ) => {
      if (own.length === 0) return;
      const changed = await trx
        .updateTable('jobs')
        .set({ ...set, status })
        .where('id', '=', sql<string>`any(${own.map(({ id }) => id)}::uuid[])`)
        // 已经记下过的，不再记一次。
        .$if(status === 'submitting', (query) => query.where('cancel_requested_at', 'is', null))
        .returning(['id', 'work_id'])
        .execute();
      await recordEvents(
        trx,
        changed.map(({ id, work_id }) => ({ id, workId: work_id, status, message: text, userId })),
      );
    };
    await update(queued, 'cancelled', CANCELLED, message);
    const asked = '要求取消，但正好在提交。没有交成的话就取消';
    // 等着再交的也马上处理，不用等到下一次。
    const mark = { cancel_requested_at: NOW, next_attempt_at: NOW };
    await update(submitting, 'submitting', mark, asked);
    return {
      cancelled: queued.length,
      submitting: submitting.length,
      rest: rows
        .filter((row) => !queued.includes(row) && !submitting.includes(row))
        .map(({ status, cost_cents }) => ({ status, cents: cost_cents })),
    };
  });

/** 一次提交里还没有交给供应商的，一起取消。 */
export const cancelQueuedOf = (db: Db, requestId: string, userId: string) =>
  cancelUnsubmitted(
    db,
    sql<boolean>`request_id = ${requestId}`,
    '提交前和同一批的一起取消，已释放预算',
    userId,
  );

/**
 * 因为余额不足停下的几个，一起取消。看到之后可能已经在别处确认过，或者充值后又接着交了：还没有交上去的照样
 * 取消，交上去的在 rest 里，要告诉人。
 */
export const cancelHeld = (db: Db, workId: string, jobIds: readonly string[], userId: string) =>
  cancelUnsubmitted(
    db,
    sql<boolean>`work_id = ${workId} and kind = 'video' and id = any(${jobIds}::uuid[])`,
    '余额不足停下的一起取消，已释放预算',
    userId,
  );

/** 这几个配音和视频，还没有交给供应商的一起取消。 */
export const cancelMany = (db: Db, jobIds: readonly string[], userId: string) =>
  cancelUnsubmitted(
    db,
    sql<boolean>`kind in ('video', 'speech') and id = any(${jobIds}::uuid[])`,
    '主人把 agent 提的、还没交出去的一起取消，已释放预算',
    userId,
  );

/**
 * 图正好在提交时要求取消：先记下。没有交成、或者供应商太忙的不再试，见 cancelUnsent；交成了照常保存。已经不在提交
 * 的返回 false。
 */
export const cancelSendingImage = (db: Db, id: string, userId: string): Promise<boolean> =>
  move(db, id, {
    from: ['submitting'],
    to: 'submitting',
    onlyIf: sql<boolean>`kind = 'image' and cancel_requested_at is null`,
    message: '要求取消，但正好在提交。没有交成的话就取消，供应商太忙也不再试',
    set: { cancel_requested_at: NOW },
    userId,
  });

/** 正在提交时要求过取消，结果没有交成，现在回到了排队。 */
export const cancelUnsent = async (db: Db, id: string): Promise<boolean> =>
  (await stopAfterBusy(db, {
    ...{ id, from: ['queued'], why: '不再自动试了' },
    onlyIf: sql<boolean>`cancel_requested_at is not null`,
  })) ||
  move(db, id, {
    from: ['queued'],
    to: 'cancelled',
    onlyIf: sql<boolean>`cancel_requested_at is not null`,
    message: '这次没有交成，按之前的要求取消，已释放预算',
    set: CANCELLED,
  });

/** 已经在供应商那边的，记下来由后台去取消。能不能取消要看供应商有没有开始生成。 */
export async function requestCancel(db: Db, id: string, userId: string): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable('jobs')
      .set({ cancel_requested_at: NOW, next_attempt_at: NOW })
      .where('id', '=', id)
      .where('status', '=', 'submitted')
      .where('cancel_requested_at', 'is', null)
      .returning('work_id')
      .executeTakeFirst();
    if (!row) return false;
    await recordEvent(trx, {
      id,
      workId: row.work_id,
      status: 'submitted',
      message: '请求供应商取消',
      userId,
    });
    return true;
  });
}

export const refuseCancel = (db: Db, sent: Sent, reason: string) =>
  writeBack(db, sent, {
    from: ['submitted'],
    to: 'submitted',
    message: `没有取消：${reason}`,
    set: { cancel_requested_at: null },
  });

export const confirmCancelled = (
  db: Db,
  sent: Sent,
  message = '供应商已取消，没有扣费，已释放预算',
) =>
  writeBack(db, sent, {
    from: ['submitted'],
    to: 'cancelled',
    message,
    set: { provider_status: null, ...RELEASED },
  });

type Ended = Pick<Selectable<Database['jobs']>, 'kind' | 'status' | 'cost_state' | 'stopped_at'>;
/**
 * 视频已经付费，但没有下载下来，人决定不要了，见 giveUpResult。供应商那里可能还有，所以之后还能重新下载。
 * 一直查不到结果、由人结束的不算，它还没有真正结算，要用 resumeWaiting 接着查。
 */
export const isGivenUp = ({ kind, status, cost_state, stopped_at }: Ended) =>
  kind === 'video' && status === 'failed' && cost_state === 'settled' && stopped_at === null;
const GIVEN_UP = sql<boolean>`(kind = 'video' and cost_state = 'settled' and stopped_at is null)`;

/** 钱已经花了，所以费用不变，只重新下载。 */
export const retryDownload = (db: Db, id: string, userId: string) =>
  move(db, id, {
    from: ['download_failed', 'failed'],
    onlyIf: sql<boolean>`(status = 'download_failed' or ${GIVEN_UP})`,
    to: 'downloading',
    message: '再试一次',
    set: FRESH,
    userId,
  });

/** 要确认的文件已经不是留着的那一份。 */
class FileChangedError extends Error {}

/** 人看过或听过没有通过检查的文件，确认能用。只能确认看过的那一份，之后又重新下载过就不算。 */
export async function acceptReceived(
  db: Db,
  id: string,
  mediaId: string,
  userId: string,
): Promise<boolean> {
  try {
    return await move(db, id, {
      from: ['download_failed'],
      to: 'succeeded',
      message: '没有通过检查，由人播放后确认能用，照常完成',
      set: { problem: '' },
      userId,
      attach: async (trx, job) => {
        const row = await trx
          .deleteFrom('received_results')
          .where('job_id', '=', id)
          .where('media_id', '=', mediaId)
          .returning('info')
          .executeTakeFirst();
        if (!row?.info) throw new FileChangedError();
        await attachResult(trx, job, { ...(row.info as ReceivedInfo), mediaId });
      },
    });
  } catch (error) {
    if (error instanceof FileChangedError) return false;
    throw error;
  }
}

/** 人确认结果不能用，或者不想再等下载。钱已经花了，所以费用照记；收到的内容还留着，不删。 */
export const giveUpResult = (db: Db, job: { id: string; costCents: number }, userId: string) =>
  move(db, job.id, {
    from: ['download_failed'],
    to: 'failed',
    message: `确认结果不能用，结束这个任务，花费 ${yuan(job.costCents)} 照记`,
    set: { problem: '结果不能用，已经结束，花费照记' },
    userId,
  });

/**
 * 一直查不到结果，人决定不再等。供应商没有取消接口，所以“现在没有扣费”不等于以后不会扣：
 * 早就该有结果之前，只能按已经扣费记账。编号留着，之后有了结果可以用 resumeWaiting 接回来。
 */
export const stopWaiting = (
  db: Db,
  job: { id: string; estimatedCents: number; providerJobId: string | null },
  charged: boolean,
  userId: string,
) =>
  move(db, job.id, {
    from: ['submitted'],
    onlyIf: charged ? STUCK : OVERDUE,
    providerJobId: job.providerJobId,
    to: 'failed',
    message: charged
      ? `一直查不到结果，不再等，按预计费用 ${yuan(job.estimatedCents)} 记账。之后有了结果，可以接着查`
      : '一直查不到结果，不再等。核对过没有扣费，已释放预算。之后有了结果，可以接着查',
    set: {
      problem: `一直查不到结果，已经由人结束。供应商没有取消接口，之后仍可能有结果，可以接着查。编号 ${job.providerJobId}`,
      provider_status: null,
      cancel_requested_at: null,
      stopped_at: NOW,
      ...(charged ? { cost_state: 'settled' as const } : RELEASED),
    },
    userId,
  });

/**
 * 由人结束的视频任务，接着查。人填的编号可能填错，所以还在等的时候也能改填。钱可能已经花了，所以重新
 * 占用预计费用，不检查上限；有了结果再按实际用量结算。没有编号的要填一个。
 */
export const resumeWaiting = (
  db: Db,
  job: {
    id: string;
    status: JobStatus;
    estimatedCents: number;
    providerJobId: string | null;
    free: boolean;
  },
  /** 改填的编号，以及现在的密钥属于哪个账户。不填就接着查原来的。 */
  claim: { providerJobId: string; account: string | null } | null,
  userId: string,
) => {
  // 还在等的，预算一直占着，没有释放过。
  const isRefilled = claim !== null && job.status === 'submitted';
  return move(db, job.id, {
    from: isRefilled ? ['submitted'] : ['failed', 'cancelled'],
    onlyIf: sql<boolean>`(stopped_at is not null or claimed)`,
    providerJobId: job.providerJobId,
    to: 'submitted',
    message: isRefilled
      ? `改填编号 ${claim.providerJobId}，接着查询。预算照旧占用 ${yuan(job.estimatedCents)}`
      : `接着查询编号 ${claim?.providerJobId ?? job.providerJobId}${
          job.free ? '' : `，重新占用预算 ${yuan(job.estimatedCents)}`
        }`,
    set: {
      ...(claim
        ? {
            provider_job_id: claim.providerJobId,
            claimed: true,
            vendor_account: claim.account,
            provider_status: null,
            expires_at: OWN_LIMITS.expires_at,
          }
        : {}),
      cost_cents: job.estimatedCents,
      cost_state: 'reserved',
      stopped_at: null,
      // 不收钱的，查到它开始生成时再重新算。
      overdue_at: job.free ? null : claim ? OWN_OVERDUE : KEEP_OVERDUE,
      ...FRESH,
    },
    userId,
  });
};

/** 人对“状态不明”的决定。三种都不会自动重新提交。 */
export function resolveUnknown(
  db: Db,
  job: { id: string; costCents: number; isBusy: boolean },
  resolution: Resolution,
  userId: string,
  /** 现在的密钥属于哪个账户。人填的编号是在这个账户里找到的。模拟的为 null。 */
  account: string | null,
): Promise<boolean> {
  const from: JobStatus[] = ['unknown'];
  switch (resolution.action) {
    case 'not_submitted':
      return move(db, job.id, {
        from,
        to: 'cancelled',
        message: job.isBusy ? '看过账单，没有扣费，已释放预算' : '确认供应商没有收到，已释放预算',
        set: { problem: '', stopped_at: NOW, ...RELEASED },
        userId,
      });
    case 'provider_id':
      return move(db, job.id, {
        from,
        to: 'submitted',
        message: `填写供应商编号 ${resolution.providerJobId}，接着查询`,
        set: {
          provider_job_id: resolution.providerJobId,
          claimed: true,
          vendor_account: account,
          overdue_at: KEEP_OVERDUE,
          ...FRESH,
        },
        userId,
      });
    case 'charged':
      return move(db, job.id, {
        from,
        to: 'failed',
        message: job.isBusy
          ? `不再试了。不确定有没有扣费，先按扣费记 ${yuan(job.costCents)}`
          : `确认供应商已经扣费但找不回结果，按预计费用 ${yuan(job.costCents)} 记账`,
        set: {
          problem: job.isBusy ? '供应商太忙，没有出图，不再试了' : '已经扣费，结果找不回来',
          cost_state: 'settled',
          stopped_at: NOW,
        },
        userId,
      });
  }
}

/** 只留记录，不改状态。 */
async function note(db: Db, id: string, message: string) {
  await db.transaction().execute(async (trx) => {
    const job = await trx
      .selectFrom('jobs')
      .select(['work_id', 'status'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    await recordEvent(trx, { id, workId: job.work_id, status: job.status, message });
  });
}

const after = (delayMs: number) => sql<Date>`now() + ${delayMs} * interval '1 millisecond'`;
