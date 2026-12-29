import { transitions } from '@green-fruit/jobs';
import {
  type MaterialFile,
  modeOf,
  RejectedError,
  RetryLaterError,
  type VideoInput,
  type VideoStatus,
  type VideoUsage,
  type VideoVendor,
  videoModelOf,
} from '@green-fruit/models';
import { type Context, isDatabaseError, type JobRow, messageOf, persist } from './context.ts';
import { materialIds, prepareMaterials } from './materials.ts';
import { backoff, findReceived, saveResult } from './results.ts';

/** 已经结算、准备下载时，连续查询失败这么多次，就停下来等人处理。 */
const MAX_FAILED_QUERIES = 8;
/** 查询次数的上限只用这么多，留一些给刚提交的和要下载的。 */
const QUERY_SHARE = 0.8;

/**
 * 准备素材，上传，然后提交。只有 submitting 这一步保存成功之后，才会请供应商建任务。
 *
 * 任务已经是 submitting 时，是上一次没有收到回答，再交一次：供应商保证重复提交只算一次，才会这样。
 * 上一次可能已经收到了，所以这时哪一步出错，都不能说“确定没有提交”。
 */
export async function submitVideo(
  context: Context,
  job: JobRow,
  vendor: VideoVendor,
): Promise<void> {
  const { db, signal } = context;
  const isRepeat = job.status === 'submitting';
  if (isRepeat && vendor.repeatable?.account !== job.vendor_account) {
    const reason = '没有收到回答之后换过密钥，可能换了账户，再交会重复生成';
    await transitions.markUnknown(db, job.id, reason);
    return;
  }
  const giveUp = (reason: string) =>
    isRepeat ? transitions.markUnknown(db, job.id, reason) : transitions.fail(db, job, reason);

  let files: MaterialFile[];
  try {
    files = await prepareMaterials(context, job);
  } catch (error) {
    // 停止，或数据库暂时不可用：任务还在排队，之后再来。
    if (signal.aborted || isDatabaseError(error)) throw error;
    await giveUp(`素材准备不了：${messageOf(error)}`);
    return;
  }

  const retryMs = backoff(context, job.attempts);
  let uploads: string[] | undefined;
  try {
    uploads = await vendor.upload?.(files, signal);
  } catch (error) {
    if (signal.aborted) return;
    // 这一次还没有建任务。
    if (error instanceof RejectedError) {
      await giveUp(`素材上传不了，没有提交：${messageOf(error)}`);
    } else {
      const problem = `素材还没有上传好，会自动再试：${messageOf(error)}`;
      await transitions.postpone(db, job, problem, retryMs);
    }
    return;
  }
  if (signal.aborted) return;
  const started = isRepeat
    ? await transitions.startResubmitting(db, job)
    : await transitions.startSubmitting(db, job.id, vendor.repeatable);
  if (!started) return;
  const sent = { ...job, status: 'submitting' as const };

  const { request, scenario } = job.input as VideoInput;
  let received: Awaited<ReturnType<VideoVendor['submit']>>;
  try {
    received = await vendor.submit({
      jobId: job.id,
      prompt: request.prompt,
      durationSeconds: request.durationSeconds,
      aspectRatio: request.aspectRatio,
      files,
      scenario,
      ...(uploads ? { uploads } : {}),
    });
  } catch (error) {
    const reason = messageOf(error);
    const isRefused = error instanceof RejectedError;
    const isNotSent = error instanceof RetryLaterError;
    await persist(`任务 ${job.id} 的提交结果`, async () => {
      if (!isRepeat && isRefused) return transitions.fail(db, sent, reason);
      if (!isRepeat && isNotSent) return transitions.returnToQueue(db, sent, reason, retryMs);
      if (!vendor.repeatable || isRefused) return transitions.markUnknown(db, job.id, reason);
      // 过了能放心再交的时间，会由 recoverInterrupted 标为状态不明。
      const problem = `还没有收到供应商的回答，会自动再交，不会重复扣费：${reason}`;
      return transitions.postpone(db, sent, problem, retryMs);
    });
    return;
  }
  const { providerJobId, expiresAt = null } = received;
  await persist(`任务 ${job.id} 的供应商编号 ${providerJobId}`, () =>
    transitions.saveProviderJobId(db, job.id, providerJobId, expiresAt),
  );
}

/** 查询一次。查询失败只推迟下一次查询，不改变任务。 */
export async function pollVideo(context: Context, job: JobRow, vendor: VideoVendor): Promise<void> {
  const { db, signal } = context;
  const status = await queryOrPostpone(context, job, vendor);
  if (!status) return;
  switch (status.status) {
    case 'queued':
    case 'running':
    case 'paused': {
      if (job.cancel_requested_at) return cancelAtVendor(context, job, vendor, status.status);
      const delayMs = await pollIntervalOf(context, job, vendor);
      const problem = status.status === 'paused' ? status.reason : '';
      return transitions.updateProgress(db, job, status.status, delayMs, problem);
    }
    case 'cancelled':
      await transitions.confirmCancelled(db, job);
      return;
    case 'not_found':
      await transitions.loseTrack(db, job);
      return;
    case 'failed':
      if (status.staleUploads) await vendor.forgetUploads?.(await materialIds(context, job));
      await transitions.fail(db, job, status.reason);
      return;
    case 'succeeded': {
      const model = videoModelOf(job);
      if (!isUsage(status.usage) || !model) {
        const problem = '供应商说已经生成好，但没有给用量，还不能结算，会继续查';
        await transitions.postpone(db, job, problem, queryBackoff(context, job, vendor));
        return;
      }
      const cents = modeOf(model, job.video_mode).cents(status.usage);
      const started = await transitions.startDownloading(db, job, cents);
      if (started && !signal.aborted) {
        await download(context, { ...job, status: 'downloading', attempts: 0 }, vendor, status);
      }
    }
  }
}

/**
 * 重新查询得到新的链接，再下载。中断后、下载失败后都从这里接着来。供应商那里已经没有了，
 * 就用先前留下的文件再检查一次。
 */
export async function downloadVideo(
  context: Context,
  job: JobRow,
  vendor: VideoVendor,
): Promise<void> {
  const status = await queryOrPostpone(context, job, vendor);
  if (!status) return;
  if (status.status === 'succeeded') return download(context, job, vendor, status);
  if (status.status === 'not_found') {
    const received = await findReceived(context, job);
    if (received) {
      const { durationSeconds } = (job.input as VideoInput).request;
      return saveResult(context, job, { ...received, expectedMs: durationSeconds * 1000 });
    }
  }
  const reason =
    status.status === 'not_found'
      ? '供应商那里已经找不到这个任务，可能过了保存期限'
      : `供应商返回的状态不对：${status.status}`;
  await transitions.failDownload(context.db, job, reason);
}

const download = (
  context: Context,
  job: JobRow,
  vendor: VideoVendor,
  { resultUrl, usage }: { resultUrl: string | null; usage: VideoUsage },
) =>
  saveResult(context, job, {
    open: async () => {
      if (!resultUrl) throw new Error('供应商说已经生成好，但没有给下载地址');
      return vendor.download(resultUrl, context.signal);
    },
    expectedMs: isUsage(usage) ? usage.seconds * 1000 : undefined,
  });

/** 用量来自供应商，可能缺失。缺了就不能结算，不能当成 0。 */
const isUsage = (usage: Partial<VideoUsage> | undefined): usage is VideoUsage =>
  Number(usage?.seconds) > 0 && Number.isInteger(usage?.images) && Number(usage?.images) >= 0;

async function queryOrPostpone(
  context: Context,
  job: JobRow,
  vendor: VideoVendor,
): Promise<VideoStatus | null> {
  try {
    return await vendor.query(job.provider_job_id ?? '', context.signal, {
      jobId: job.id,
      // 准备下载时已经试过，再来就是上次的链接不能用。
      freshLink: job.status === 'downloading' && job.attempts > 0,
    });
  } catch (error) {
    if (context.signal.aborted) return null;
    await postponeQuery(
      context,
      job,
      `查询暂时失败：${messageOf(error)}`,
      queryBackoff(context, job, vendor),
    );
    return null;
  }
}

/** 这次没有查到。还没有结算的一直查下去，由人决定要不要等；已经结算的停下来等人重试。 */
export async function postponeQuery(
  { db }: Context,
  job: JobRow,
  problem: string,
  delayMs: number,
): Promise<void> {
  if (job.status === 'downloading' && job.attempts + 1 >= MAX_FAILED_QUERIES) {
    await transitions.failDownload(db, job, `一直查不到下载地址。${problem}`);
    return;
  }
  await transitions.postpone(db, job, problem, delayMs);
}

const queryBackoff = (context: Context, job: JobRow, vendor: VideoVendor) =>
  backoff({ retryMs: Math.max(context.retryMs, vendor.pollIntervalMs) }, job.attempts);

/**
 * 多久之后再查。供应商限制每分钟总共查询几次时，任务越多，每个任务查得越少。可能要等很久的，
 * 等得越久查得越少：等了 1 小时的，每 3 分钟查一次。
 */
async function pollIntervalOf(
  { db }: Context,
  job: JobRow,
  { pollIntervalMs, slowestPollMs = 0, queriesPerMinute }: VideoVendor,
): Promise<number> {
  const waitedMs = Date.now() - job.created_at.getTime();
  const slowed = Math.max(pollIntervalMs, Math.min(slowestPollMs, waitedMs / 20));
  if (!queriesPerMinute) return slowed;
  const { count } = await db
    .selectFrom('jobs')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('status', '=', 'submitted')
    .where('model', '=', job.model)
    .where('simulated', '=', job.simulated)
    .where('video_mode', '=', job.video_mode)
    .executeTakeFirstOrThrow();
  return Math.max(slowed, (Number(count) * 60_000) / (queriesPerMinute * QUERY_SHARE));
}

async function cancelAtVendor(
  context: Context,
  job: JobRow,
  vendor: VideoVendor,
  status: 'queued' | 'running' | 'paused',
) {
  const { db, signal } = context;
  if (status === 'running') {
    await transitions.refuseCancel(db, job, '供应商已经开始生成');
    return;
  }
  try {
    await vendor.cancel(job.provider_job_id ?? '', signal);
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof RejectedError) {
      await transitions.refuseCancel(db, job, messageOf(error));
      return;
    }
    // 不知道取消成没成功，下一次查询就能知道。
    const problem = `取消暂时失败，会再试：${messageOf(error)}`;
    await transitions.postpone(db, job, problem, vendor.pollIntervalMs);
    return;
  }
  await transitions.confirmCancelled(db, job);
}
