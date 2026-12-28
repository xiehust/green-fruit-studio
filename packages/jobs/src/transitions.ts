import type { Database } from '@green-fruit/db';
import type { AudioVideoInfo } from '@green-fruit/media';
import type { JobStatus, Resolution } from '@green-fruit/shared';
import { type Kysely, sql, type Transaction, type UpdateObject } from 'kysely';
import { recordEvent } from './events.ts';

/**
 * 任务状态只在这个文件里改。每次都先核对现在的状态，对不上就不改并返回 false，
 * 所以同一步重复执行、或者人和后台同时操作，都只有一个生效。每一步都留下记录。
 */

type Db = Kysely<Database>;
type Changes = UpdateObject<Database, 'jobs'>;

const RELEASED = { cost_cents: 0, cost_state: 'released' } as const;
const NOW = sql<Date>`now()`;
/** 重新开始计算重试次数，并且马上处理。 */
const FRESH = { attempts: 0, next_attempt_at: NOW, problem: '' } as const;

const yuan = (cents: number) => `${(cents / 100).toFixed(2)} 元`;

interface Step {
  from: JobStatus[];
  to: JobStatus;
  message: string;
  set?: Changes;
  userId?: string;
  /** 在同一个事务里，状态改好之后执行。 */
  attach?: (trx: Transaction<Database>, job: { id: string; workId: string }) => Promise<void>;
}

async function move(db: Db, id: string, step: Step): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable('jobs')
      .set({ ...step.set, status: step.to })
      .where('id', '=', id)
      .where('status', 'in', step.from)
      .returning('work_id')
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
    return true;
  });
}

// ---- 提交 ----

/** 马上就要发出请求。这一步提交之后才能联系厂商。 */
export const startSubmitting = (db: Db, id: string) =>
  move(db, id, { from: ['queued'], to: 'submitting', message: '正在提交给厂商' });

/**
 * 拿到厂商编号，立即保存。已经被标成状态不明时也接受：编号就是证据。
 *
 * 编号已经被人填给了别的任务时，以厂商的回答为准，还给这个任务，那一个回到状态不明。
 * 那一个已经完成了就不动它，把这个任务标为状态不明。两边都留下记录。
 */
export async function saveProviderJobId(
  db: Db,
  id: string,
  providerJobId: string,
): Promise<boolean> {
  const holder = await db
    .selectFrom('jobs')
    .innerJoin('jobs as mine', (join) =>
      join
        .onRef('mine.model', '=', 'jobs.model')
        .onRef('mine.simulated', '=', 'jobs.simulated')
        .on('mine.id', '=', id),
    )
    .select(['jobs.id', 'jobs.estimated_cents'])
    .where('jobs.provider_job_id', '=', providerJobId)
    .where('jobs.id', '<>', id)
    .executeTakeFirst();
  if (holder) {
    const problem = `编号 ${providerJobId} 其实是另一个任务的，已经还给它`;
    const returned = await move(db, holder.id, {
      from: ['submitted', 'downloading', 'download_failed'],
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
    if (!returned) {
      const conflict = `厂商给的编号 ${providerJobId} 已经被另一个完成的任务用了，请核对两边的结果`;
      await note(db, holder.id, `这个编号和另一个任务的相同：${providerJobId}，请核对结果`);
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
    message: `厂商已收到，编号 ${providerJobId}`,
    set: { provider_job_id: providerJobId, provider_status: null, ...FRESH },
  });
  // 等待时已经有人处理过了。编号也要记下来，不能悄悄丢掉。
  if (!saved) await note(db, id, `厂商编号到得太晚，没有采用：${providerJobId}`);
  return saved;
}

/** 不知道厂商有没有收到，继续占用预算，等人决定，不自动重交。 */
export const markUnknown = (db: Db, id: string, reason: string) =>
  move(db, id, {
    from: ['submitting'],
    to: 'unknown',
    message: `不确定厂商有没有收到：${reason}`,
    set: { problem: reason },
  });

/**
 * 停在“提交中”、却没有人在处理的，都不知道结果。except 是正在处理的任务。启动时、以及之后每隔
 * 一会儿检查一次：记下“提交中”之后，如果确认没有传回来，任务就会停在那里。
 */
export async function recoverInterrupted(
  db: Db,
  except: ReadonlySet<string> = new Set(),
): Promise<number> {
  const rows = await db
    .selectFrom('jobs')
    .select('id')
    .where('status', '=', 'submitting')
    .execute();
  const stuck = rows.filter(({ id }) => !except.has(id));
  for (const { id } of stuck) await markUnknown(db, id, '提交途中后台中断了');
  return stuck.length;
}

/** 确定没有结果，也没有扣费：厂商拒绝、生成失败、审核不通过，或者素材准备不了。 */
export const fail = (db: Db, id: string, reason: string) =>
  move(db, id, {
    from: ['queued', 'submitting', 'submitted'],
    to: 'failed',
    message: `${reason}。已释放预算`,
    set: { problem: reason, provider_status: null, ...RELEASED },
  });

// ---- 查询 ----

/** 厂商那边的进展。查询成功了，之前的失败说明也不再需要。 */
export async function updateProgress(
  db: Db,
  id: string,
  providerStatus: 'queued' | 'running',
  delayMs: number,
) {
  await db
    .updateTable('jobs')
    .set({
      provider_status: providerStatus,
      problem: '',
      attempts: 0,
      next_attempt_at: after(delayMs),
    })
    .where('id', '=', id)
    .where('status', '=', 'submitted')
    .execute();
}

/** 查询或下载暂时失败，过一会儿再试。只是推迟，不改状态。 */
export async function postpone(db: Db, id: string, problem: string, delayMs: number) {
  await db
    .updateTable('jobs')
    .set((eb) => ({
      problem,
      attempts: eb('attempts', '+', 1),
      next_attempt_at: after(delayMs),
    }))
    .where('id', '=', id)
    .where('status', 'in', ['submitted', 'downloading'])
    .execute();
}

/** 厂商那边没有这个编号。可能是填错了，也可能已经过了 7 天，还是由人决定。 */
export const loseTrack = (db: Db, id: string) =>
  move(db, id, {
    from: ['submitted'],
    to: 'unknown',
    message: '厂商那里查不到这个编号',
    set: {
      problem: '厂商那里查不到这个编号',
      provider_job_id: null,
      provider_status: null,
      cancel_requested_at: null,
    },
  });

/** 厂商已经生成好，按实际用量结算，接着下载。钱在这时已经花了，下载失败也不退。 */
export const startDownloading = (db: Db, id: string, cents: number) =>
  move(db, id, {
    from: ['submitted'],
    to: 'downloading',
    message: `已生成，按实际用量结算 ${yuan(cents)}，开始下载`,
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
): Promise<boolean> {
  const keep = (trx: Kysely<Database>, job: { id: string; workId: string }) =>
    trx
      .insertInto('received_results')
      .values({
        job_id: job.id,
        work_id: job.workId,
        content: Buffer.from(content),
        media_id: null,
      })
      .onConflict((conflict) => conflict.column('job_id').doNothing())
      .execute();
  const received = await move(db, id, {
    from: ['submitting', 'unknown'],
    to: 'downloading',
    message: `已生成，按实际用量结算 ${yuan(cents)}，正在保存`,
    set: { cost_cents: cents, cost_state: 'settled', ...FRESH },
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

/** 能重新下载、但没有通过检查的文件。只留一份，换下来的返回给调用的人删除。 */
export async function keepRejected(
  db: Db,
  job: { id: string; workId: string },
  mediaId: string,
  problem: string,
): Promise<string | null> {
  return db.transaction().execute(async (trx) => {
    const previous = await trx
      .selectFrom('received_results')
      .select('media_id')
      .where('job_id', '=', job.id)
      .forUpdate()
      .executeTakeFirst();
    await forgetReceived(trx, job.id);
    await trx
      .insertInto('received_results')
      .values({ job_id: job.id, work_id: job.workId, content: null, media_id: mediaId, problem })
      .execute();
    return previous?.media_id === mediaId ? null : (previous?.media_id ?? null);
  });
}

async function forgetReceived(trx: Kysely<Database>, id: string) {
  await trx.deleteFrom('received_results').where('job_id', '=', id).execute();
}

export type ResultFile = AudioVideoInfo & { mediaId: string; byteSize: number };

/**
 * 文件已经写好，也通过了检查。加上记录、挂到任务上、标为完成、删掉先前留下的内容，
 * 都在同一个事务里。视频、配音和以后的图片都走这里。
 */
export const saveResult = (db: Db, id: string, file: ResultFile) =>
  move(db, id, {
    from: ['downloading'],
    to: 'succeeded',
    message: '已检查并保存',
    set: { problem: '' },
    attach: async (trx, job) => {
      await attachResult(trx, job, file);
      await forgetReceived(trx, job.id);
    },
  });

export const failDownload = (db: Db, id: string, reason: string) =>
  move(db, id, {
    from: ['downloading'],
    to: 'download_failed',
    message: `没有保存下来：${reason}`,
    set: { problem: reason },
  });

async function attachResult(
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

// ---- 人的操作 ----

/** 还没有提交的直接取消。 */
export const cancelQueued = (db: Db, id: string, userId: string) =>
  move(db, id, {
    from: ['queued'],
    to: 'cancelled',
    message: '提交前取消，已释放预算',
    set: RELEASED,
    userId,
  });

/** 已经在厂商那边的，记下来由后台去取消。能不能取消要看厂商有没有开始生成。 */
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
      message: '请求厂商取消',
      userId,
    });
    return true;
  });
}

export async function refuseCancel(db: Db, id: string, reason: string) {
  await db
    .updateTable('jobs')
    .set({ cancel_requested_at: null })
    .where('id', '=', id)
    .where('status', '=', 'submitted')
    .execute();
  await note(db, id, `没有取消：${reason}`);
}

export const confirmCancelled = (db: Db, id: string) =>
  move(db, id, {
    from: ['submitted'],
    to: 'cancelled',
    message: '厂商已取消，没有扣费，已释放预算',
    set: { provider_status: null, ...RELEASED },
  });

export const retryDownload = (db: Db, id: string, userId: string) =>
  move(db, id, {
    from: ['download_failed'],
    to: 'downloading',
    message: '再试一次',
    set: FRESH,
    userId,
  });

/** 人对“状态不明”的决定。三种都不会自动重新提交。 */
export function resolveUnknown(
  db: Db,
  job: { id: string; estimatedCents: number },
  resolution: Resolution,
  userId: string,
): Promise<boolean> {
  const from: JobStatus[] = ['unknown'];
  switch (resolution.action) {
    case 'not_submitted':
      return move(db, job.id, {
        from,
        to: 'cancelled',
        message: '确认厂商没有收到，已释放预算',
        set: { problem: '', ...RELEASED },
        userId,
      });
    case 'provider_id':
      return move(db, job.id, {
        from,
        to: 'submitted',
        message: `填写厂商编号 ${resolution.providerJobId}，接着查询`,
        set: { provider_job_id: resolution.providerJobId, ...FRESH },
        userId,
      });
    case 'charged':
      return move(db, job.id, {
        from,
        to: 'failed',
        message: `确认厂商已经扣费但找不回结果，按预计费用 ${yuan(job.estimatedCents)} 记账`,
        set: { problem: '已经扣费，结果找不回来', cost_state: 'settled' },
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
