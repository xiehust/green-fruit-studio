import { stat } from 'node:fs/promises';
import { transitions } from '@green-fruit/jobs';
import { inspectAudioVideo, StorageFullError, UnsuitableMediaError } from '@green-fruit/media';
import {
  type MaterialFile,
  RejectedError,
  VIDEO_MODEL,
  type VideoInput,
  type VideoStatus,
} from '@green-fruit/models';
import { type Context, isDatabaseError, type JobRow, messageOf, persist } from './context.ts';
import { prepareMaterials } from './materials.ts';

/** 自动下载这么多次还不行，就等人手动重试。 */
const MAX_DOWNLOADS = 3;
const MAX_BACKOFF_MS = 60_000;
/** 只防止意外写满磁盘，15 秒的 2K 视频远小于它。 */
const MAX_VIDEO_BYTES = 2 * 1024 ** 3;

const backoff = ({ video }: Context, attempts: number) =>
  Math.min(MAX_BACKOFF_MS, video.pollIntervalMs * 2 ** Math.min(attempts, 10));

/** 准备素材，然后提交。只有 submitting 这一步保存成功之后，才会联系厂商。 */
export async function submitVideo(context: Context, job: JobRow): Promise<void> {
  const { db, video, signal } = context;
  let files: MaterialFile[];
  try {
    files = await prepareMaterials(context, job);
  } catch (error) {
    // 停止，或数据库暂时不可用：任务还在排队，之后再来。
    if (signal.aborted || isDatabaseError(error)) throw error;
    await transitions.fail(db, job.id, `素材准备不了：${messageOf(error)}`);
    return;
  }
  if (signal.aborted) return;
  if (!(await transitions.startSubmitting(db, job.id))) return;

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
        ? transitions.fail(db, job.id, reason)
        : transitions.markUnknown(db, job.id, reason),
    );
    return;
  }
  await persist(`任务 ${job.id} 的厂商编号 ${providerJobId}`, () =>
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
      return transitions.updateProgress(db, job.id, status.status, video.pollIntervalMs);
    case 'cancelled':
      await transitions.confirmCancelled(db, job.id);
      return;
    case 'not_found':
      await transitions.loseTrack(db, job.id);
      return;
    case 'failed':
      await transitions.fail(db, job.id, status.reason);
      return;
    case 'succeeded': {
      const cents = VIDEO_MODEL.cents(status.usage);
      const started = await transitions.startDownloading(db, job.id, cents);
      if (started && !signal.aborted) {
        await download(context, { ...job, attempts: 0 }, status.resultUrl);
      }
    }
  }
}

/** 重新查询得到新的链接，再下载。中断后、下载失败后都从这里接着来。 */
export async function downloadVideo(context: Context, job: JobRow): Promise<void> {
  const status = await queryOrPostpone(context, job);
  if (!status) return;
  if (status.status === 'succeeded') return download(context, job, status.resultUrl);
  const reason =
    status.status === 'not_found'
      ? '厂商那里已经找不到这个任务，可能过了保存期限'
      : `厂商返回的状态不对：${status.status}`;
  await transitions.failDownload(context.db, job.id, reason);
}

async function queryOrPostpone(context: Context, job: JobRow): Promise<VideoStatus | null> {
  const { db, video, signal } = context;
  try {
    return await video.query(job.provider_job_id ?? '', signal);
  } catch (error) {
    if (signal.aborted) return null;
    const problem = `查询暂时失败，会继续查：${messageOf(error)}`;
    await transitions.postpone(db, job.id, problem, backoff(context, job.attempts));
    return null;
  }
}

async function cancelAtVendor(context: Context, job: JobRow, status: 'queued' | 'running') {
  const { db, video, signal } = context;
  if (status === 'running') {
    await transitions.refuseCancel(db, job.id, '厂商已经开始生成');
    return;
  }
  try {
    await video.cancel(job.provider_job_id ?? '', signal);
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof RejectedError) {
      await transitions.refuseCancel(db, job.id, messageOf(error));
      return;
    }
    // 不知道取消成没成功，下一次查询就能知道。
    const problem = `取消暂时失败，会再试：${messageOf(error)}`;
    await transitions.postpone(db, job.id, problem, video.pollIntervalMs);
    return;
  }
  await transitions.confirmCancelled(db, job.id);
}

async function download(context: Context, job: JobRow, resultUrl: string): Promise<void> {
  const { db, media, video, signal } = context;
  const mediaId = crypto.randomUUID();
  const path = media.localPath(mediaId);
  try {
    const content = await video.download(resultUrl, signal);
    await media.write(mediaId, limit(content, MAX_VIDEO_BYTES));
    const info = await inspectAudioVideo(path);
    if (info.contentType !== 'video/mp4') throw new UnsuitableMediaError('下载到的不是视频');
    const file = { ...info, mediaId, byteSize: (await stat(path)).size };
    // 保存出错不代表没有保存，所以之后不删文件。多余的由 media:clean 清理。
    await persist(`任务 ${job.id} 的视频`, () => transitions.saveDownloaded(db, job.id, file));
  } catch (error) {
    if (signal.aborted) throw error;
    const reason = messageOf(error);
    if (job.attempts + 1 >= MAX_DOWNLOADS || error instanceof StorageFullError) {
      await transitions.failDownload(db, job.id, reason);
      return;
    }
    const problem = `下载暂时失败，会再试：${reason}`;
    await transitions.postpone(db, job.id, problem, backoff(context, job.attempts));
  }
}

async function* limit(content: AsyncIterable<Uint8Array>, max: number) {
  let total = 0;
  for await (const chunk of content) {
    total += chunk.byteLength;
    if (total > max) throw new Error('视频文件过大');
    yield chunk;
  }
}
