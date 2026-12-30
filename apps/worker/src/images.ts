import { readFile } from 'node:fs/promises';
import { imageInputOf, transitions } from '@green-fruit/jobs';
import { fitImage } from '@green-fruit/media';
import {
  BASE_IMAGE_FIT,
  BusyError,
  EDIT_FIT,
  type ImageInput,
  type ImageVendor,
  imageAssetPath,
  NeedsTopUpError,
  NoImageError,
  REFERENCE_FIT,
  RejectedError,
  RetryLaterError,
  readImageAsset,
} from '@green-fruit/models';
import { type Context, isDatabaseError, type JobRow, messageOf, persist } from './context.ts';
import { fitForModel } from './materials.ts';
import { backoff, findReceived, saveResult } from './results.ts';

/**
 * 供应商太忙时，隔几个 retryMs 再试。平常 retryMs 是 2 秒，所以是 10 秒和 1 分钟，一共试 3 次。没有写明收不收费，
 * 所以不多试，也不连着试。
 */
const BUSY_RETRIES = [5, 30];
/** 限流或者连不上，最多等几个 retryMs，平常是 10 分钟。确定没有执行，但也不能没完没了，几小时后才突然扣费。 */
const REFUSED_RETRIES = 300;
const GIVEN_UP = '试了 10 分钟都不行，没有出图，这几次没有扣费。请过一会儿再出';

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
  let images: Uint8Array[];
  try {
    images = await readImages(context, job, input);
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
    generated = await vendor.generate({ ...input, jobId: job.id, images });
  } catch (error) {
    const reason = messageOf(error);
    await persist(`任务 ${job.id} 的提交结果`, async () => {
      if (error instanceof RejectedError) return transitions.fail(db, sent, reason);
      if (error instanceof NeedsTopUpError) {
        const problem = `${reason}，没有扣费。充值之后请重新出图`;
        await transitions.fail(db, sent, problem);
        if (job.provider_id) await transitions.failQueuedOf(db, job.provider_id, problem);
        return;
      }
      if (error instanceof BusyError) {
        // 由人决定再试的，重新从第一次数起。
        const wait = BUSY_RETRIES[job.busy_refusals % (BUSY_RETRIES.length + 1)];
        const delayMs = wait === undefined ? null : wait * context.retryMs;
        await transitions.refuseBusy(db, sent, reason, delayMs);
        // 提交的时候要求过取消：不再试。太忙的可能扣过费，停下等人决定。
        return transitions.cancelUnsent(db, job.id);
      }
      if (error instanceof RetryLaterError) {
        const waitedMs = Date.now() - (job.refused_since?.getTime() ?? Date.now());
        if (waitedMs > REFUSED_RETRIES * context.retryMs) {
          return transitions.fail(db, sent, `${reason}。${GIVEN_UP}`);
        }
        await transitions.returnToQueue(db, sent, reason, backoff(context, job.attempts));
        return transitions.cancelUnsent(db, job.id);
      }
      if (error instanceof NoImageError) {
        return transitions.failCharged(db, sent, reason, job.estimated_cents);
      }
      return transitions.markUnknown(db, job.id, reason);
    });
    return;
  }
  // 按张收费的，就是提交时报的价。按用量收费的，供应商给的数字可能离谱，最多按报价的十倍记。
  const cents = Math.min(generated.cents ?? job.estimated_cents, job.estimated_cents * 10);
  const { revisedPrompt } = generated;
  const received = await persist(`任务 ${job.id} 的图片`, () =>
    transitions.receiveResult(db, job.id, generated.image, cents, { revisedPrompt }),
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

/** 要照着画的图，后面是另外的参考图，先后就是提示词里的编号。 */
async function readImages(
  context: Context,
  job: JobRow,
  { base, references = [], operation, size }: ImageInput,
): Promise<Uint8Array[]> {
  // 写明尺寸的按用量收费，送多大的图和报价要对得上。
  const fit = !size
    ? BASE_IMAGE_FIT
    : operation === 'edit' || operation === 'recolor'
      ? EDIT_FIT
      : REFERENCE_FIT;
  const images: Uint8Array[] = [
    'asset' in base
      ? ((await fitImage(imageAssetPath(base.asset), fit)) ?? (await readImageAsset(base.asset)))
      : await readMaterial(context, job, base.mediaId, 1, fit),
  ];
  for (const { mediaId } of references) {
    images.push(await readMaterial(context, job, mediaId, images.length + 1, REFERENCE_FIT));
  }
  return images;
}

/** 作品里的一张图。记下实际发出去的是哪一份，太大的先缩小。 */
async function readMaterial(
  context: Context,
  job: JobRow,
  original: string,
  position: number,
  fit: typeof BASE_IMAGE_FIT,
): Promise<Uint8Array> {
  const { db, media } = context;
  const mediaId = await fitForModel(context, job.work_id, original, fit);
  await db
    .insertInto('job_files')
    .values({
      job_id: job.id,
      work_id: job.work_id,
      role: 'material',
      position,
      media_id: mediaId,
    })
    .onConflict((conflict) => conflict.columns(['job_id', 'role', 'position']).doNothing())
    .execute();
  return readFile(media.localPath(mediaId));
}
