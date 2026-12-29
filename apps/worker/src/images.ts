import { readFile } from 'node:fs/promises';
import { imageInputOf, transitions } from '@green-fruit/jobs';
import {
  BASE_IMAGE_FIT,
  type ImageInput,
  type ImageVendor,
  NoImageError,
  RejectedError,
  RetryLaterError,
  readImageAsset,
} from '@green-fruit/models';
import { type Context, isDatabaseError, type JobRow, messageOf, persist } from './context.ts';
import { fitForModel } from './materials.ts';
import { backoff, findReceived, saveResult } from './results.ts';

/**
 * 出一张图。和配音一样，一次请求就有结果，没有编号，所以途中断开就是状态不明，不自动重交；拿到的图也只有
 * 这一份，先结算并原样存进数据库，再写文件和检查。
 */
export async function generateImage(
  context: Context,
  job: JobRow,
  vendor: ImageVendor,
): Promise<void> {
  const { db, signal } = context;
  const input = imageInputOf(job);
  // 数据库不让没有整理好提示词的开始，所以一定有。
  if (!input) throw new Error('提示词还没有整理好');
  let image: Uint8Array;
  try {
    image = await readBase(context, job, input);
  } catch (error) {
    // 停止，或数据库暂时不可用：任务还在排队，之后再来。
    if (signal.aborted || isDatabaseError(error)) throw error;
    await transitions.fail(db, job, `要照着画的图准备不了：${messageOf(error)}`);
    return;
  }
  if (signal.aborted || !(await transitions.startSubmitting(db, job.id))) return;
  const sent = { ...job, status: 'submitting' as const };
  let generated: Awaited<ReturnType<ImageVendor['generate']>>;
  try {
    generated = await vendor.generate({ ...input, jobId: job.id, image });
  } catch (error) {
    const reason = messageOf(error);
    await persist(`任务 ${job.id} 的提交结果`, () => {
      if (error instanceof RejectedError) return transitions.fail(db, sent, reason);
      if (error instanceof RetryLaterError) {
        return transitions.returnToQueue(db, sent, reason, backoff(context, job.attempts));
      }
      if (error instanceof NoImageError) {
        return transitions.failCharged(db, sent, reason, job.estimated_cents);
      }
      return transitions.markUnknown(db, job.id, reason);
    });
    return;
  }
  // 按张收费，就是提交时报的价。
  const received = await persist(`任务 ${job.id} 的图片`, () =>
    transitions.receiveResult(db, job.id, generated.image, job.estimated_cents),
  );
  if (!received) return;
  await saveResult(
    context,
    { ...job, status: 'downloading', attempts: 0 },
    { open: async () => ({ content: generated.image, bytes: null }) },
  );
}

/** 上次没有保存好的图，用数据库里留着的内容接着保存。 */
export async function resumeImage(context: Context, job: JobRow): Promise<void> {
  const received = await findReceived(context, job);
  if (received) return saveResult(context, job, received);
  await transitions.failDownload(context.db, job, '收到的内容找不到了');
}

/** 要照着画的图。作品里的图记下实际发出去的是哪一份，太大的先缩小。 */
async function readBase(context: Context, job: JobRow, { base }: ImageInput): Promise<Uint8Array> {
  if ('asset' in base) return readImageAsset(base.asset);
  const { db, media } = context;
  const mediaId = await fitForModel(context, job.work_id, base.mediaId, BASE_IMAGE_FIT);
  await db
    .insertInto('job_files')
    .values({
      job_id: job.id,
      work_id: job.work_id,
      role: 'material',
      position: 1,
      media_id: mediaId,
    })
    .onConflict((conflict) => conflict.columns(['job_id', 'role', 'position']).doNothing())
    .execute();
  return readFile(media.localPath(mediaId));
}
