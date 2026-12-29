import { transitions } from '@green-fruit/jobs';
import {
  type MaterialFile,
  RejectedError,
  VIDEO_MODEL,
  type VideoInput,
  type VideoStatus,
  type VideoUsage,
} from '@green-fruit/models';
import { type Context, isDatabaseError, type JobRow, messageOf, persist } from './context.ts';
import { prepareMaterials } from './materials.ts';
import { backoff, findReceived, saveResult } from './results.ts';

/** 准备素材，然后提交。只有 submitting 这一步保存成功之后，才会联系供应商。 */
export async function submitVideo(context: Context, job: JobRow): Promise<void> {
  const { db, video, signal } = context;
  let files: MaterialFile[];
  try {
    files = await prepareMaterials(context, job);
  } catch (error) {
    // 停止，或数据库暂时不可用：任务还在排队，之后再来。
    if (signal.aborted || isDatabaseError(error)) throw error;
    await transitions.fail(db, job, `素材准备不了：${messageOf(error)}`);
    return;
  }
  if (signal.aborted) return;
  if (!(await transitions.startSubmitting(db, job.id))) return;
  const sent = { ...job, status: 'submitting' as const };

  const { request, scenario } = job.input as VideoInput;
  let providerJobId: string;
  try {
    ({ providerJobId } = await video.submit({
      jobId: job.id,
      prompt: request.prompt,
      durationSeconds: request.durationSeconds,
      aspectRatio: request.aspectRatio,
      files,
      scenario,
    }));
  } catch (error) {
    const reason = messageOf(error);
    await persist(`任务 ${job.id} 的提交结果`, () =>
      error instanceof RejectedError
        ? transitions.fail(db, sent, reason)
        : transitions.markUnknown(db, job.id, reason),
    );
    return;
  }
  await persist(`任务 ${job.id} 的供应商编号 ${providerJobId}`, () =>
    transitions.saveProviderJobId(db, job.id, providerJobId),
  );
}

/** 查询一次。查询失败只推迟下一次查询，不改变任务。 */
export async function pollVideo(context: Context, job: JobRow): Promise<void> {
  const { db, video, signal } = context;
  const status = await queryOrPostpone(context, job);
  if (!status) return;
  switch (status.status) {
    case 'queued':
    case 'running':
      if (job.cancel_requested_at) return cancelAtVendor(context, job, status.status);
      return transitions.updateProgress(db, job, status.status, video.pollIntervalMs);
    case 'cancelled':
      await transitions.confirmCancelled(db, job);
      return;
    case 'not_found':
      await transitions.loseTrack(db, job);
      return;
    case 'failed':
      await transitions.fail(db, job, status.reason);
      return;
    case 'succeeded': {
      if (!isUsage(status.usage)) {
        const problem = '供应商说已经生成好，但没有给用量，还不能结算，会继续查';
        await transitions.postpone(db, job, problem, backoff(context, job.attempts));
        return;
      }
      const cents = VIDEO_MODEL.cents(status.usage);
      const started = await transitions.startDownloading(db, job, cents);
      if (started && !signal.aborted) {
        await download(context, { ...job, status: 'downloading', attempts: 0 }, status);
      }
    }
  }
}

/**
 * 重新查询得到新的链接，再下载。中断后、下载失败后都从这里接着来。供应商那里已经没有了，
 * 就用先前留下的文件再检查一次。
 */
export async function downloadVideo(context: Context, job: JobRow): Promise<void> {
  const status = await queryOrPostpone(context, job);
  if (!status) return;
  if (status.status === 'succeeded') return download(context, job, status);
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
  { resultUrl, usage }: { resultUrl: string; usage: VideoUsage },
) =>
  saveResult(context, job, {
    open: () => context.video.download(resultUrl, context.signal),
    expectedMs: isUsage(usage) ? usage.seconds * 1000 : undefined,
  });

/** 用量来自供应商，可能缺失。缺了就不能结算，不能当成 0。 */
const isUsage = (usage: Partial<VideoUsage> | undefined): usage is VideoUsage =>
  Number(usage?.seconds) > 0 && Number.isInteger(usage?.images) && Number(usage?.images) >= 0;

async function queryOrPostpone(context: Context, job: JobRow): Promise<VideoStatus | null> {
  const { db, video, signal } = context;
  try {
    return await video.query(job.provider_job_id ?? '', signal);
  } catch (error) {
    if (signal.aborted) return null;
    const problem = `查询暂时失败，会继续查：${messageOf(error)}`;
    await transitions.postpone(db, job, problem, backoff(context, job.attempts));
    return null;
  }
}

async function cancelAtVendor(context: Context, job: JobRow, status: 'queued' | 'running') {
  const { db, video, signal } = context;
  if (status === 'running') {
    await transitions.refuseCancel(db, job, '供应商已经开始生成');
    return;
  }
  try {
    await video.cancel(job.provider_job_id ?? '', signal);
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof RejectedError) {
      await transitions.refuseCancel(db, job, messageOf(error));
      return;
    }
    // 不知道取消成没成功，下一次查询就能知道。
    const problem = `取消暂时失败，会再试：${messageOf(error)}`;
    await transitions.postpone(db, job, problem, video.pollIntervalMs);
    return;
  }
  await transitions.confirmCancelled(db, job);
}
