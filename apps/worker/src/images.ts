import { readFile } from 'node:fs/promises';
import { imageInputOf, transitions } from '@green-fruit/jobs';
import { composeStill, fitImage, inspectImage } from '@green-fruit/media';
import {
  EDIT_FIT,
  type ImageInput,
  type ImageVendor,
  imageAssetPath,
  MachineOffError,
  NeedsTopUpError,
  NoImageError,
  REFERENCE_FIT,
  RejectedError,
  RetryLaterError,
  readImageAsset,
} from '@green-fruit/models';
import { encodeTrack, stageTrack } from '@green-fruit/previz';
import { drawStills } from '@green-fruit/previz/node';
import { type AspectRatio, PREVIZ_SIZES } from '@green-fruit/shared';
import { type Context, isDatabaseError, type JobRow, messageOf, persist } from './context.ts';
import { fitForModel } from './materials.ts';
import { backoff, findReceived, saveResult } from './results.ts';

/** 限流或者连不上，最多等几个 retryMs，平常是 10 分钟。确定没有执行，但也不能没完没了，几小时后才突然扣费。 */
const REFUSED_RETRIES = 300;
const GIVEN_UP = '试了 10 分钟都不行，没有出图，这几次没有扣费。请过一会儿再出';

/** 自己的机器一直没有开。 */
const describeGivenUp = (ms: number) =>
  `等了 ${Math.max(1, Math.round(ms / 60_000))} 分钟，先不再试，没有交上去。开好之后请重新出图`;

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
  if (!input) throw new Error('没有写要画什么');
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
    generated = await vendor.generate({
      ...{ ...input, jobId: job.id, images },
      // 画一张要等一会儿，这时不能还写着机器没开。写不进去也不影响出图。
      onReady: () =>
        transitions.clearStall(db, sent).catch((error) => {
          console.warn(`任务 ${job.id} 的“机器没开”没有去掉：${messageOf(error)}`);
        }),
    });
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
      if (error instanceof RetryLaterError) {
        const waitedMs = Date.now() - (job.refused_since?.getTime() ?? Date.now());
        const { giveUpAfterMs } = vendor;
        if (giveUpAfterMs !== undefined && waitedMs >= giveUpAfterMs) {
          return transitions.fail(db, sent, `${reason}。${describeGivenUp(giveUpAfterMs)}`);
        }
        if (giveUpAfterMs === undefined && waitedMs > REFUSED_RETRIES * context.retryMs) {
          return transitions.fail(db, sent, `${reason}。${GIVEN_UP}`);
        }
        const stall = error instanceof MachineOffError ? ('off' as const) : undefined;
        const delayMs = Math.min(
          backoff(context, job.attempts),
          (giveUpAfterMs ?? Number.POSITIVE_INFINITY) - waitedMs,
        );
        await transitions.returnToQueue(db, sent, reason, delayMs, { stall });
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
  { base, references = [], operation, still, opening, aspectRatio }: ImageInput,
): Promise<Uint8Array[]> {
  // 按用量收费，送多大的图和报价要对得上。模拟的不收费，照原来的大小画。
  const fit =
    !job.simulated && (operation === 'sheet' || operation === 'place') ? REFERENCE_FIT : EDIT_FIT;
  const images: Uint8Array[] = [
    still && opening && aspectRatio && 'mediaId' in base
      ? await drawStill(context, job, { base, still, opening, aspectRatio })
      : 'asset' in base
        ? ((await fitImage(imageAssetPath(base.asset), fit)) ?? (await readImageAsset(base.asset)))
        : await readMaterial(context, job, base.mediaId, 1, fit),
  ];
  for (const { mediaId } of references) {
    images.push(await readMaterial(context, job, mediaId, images.length + 1, REFERENCE_FIT));
  }
  return images;
}

/**
 * 开场图的图1：从空景里取一块，把舞台上的小人贴上去，和视频一样大。照提交时写定的画，不读舞台现在的样子。贴好的存一份，
 * 出来的图不对时，看得出是站位不对还是没有照做。
 */
async function drawStill(
  context: Context,
  job: JobRow,
  {
    base,
    still,
    opening,
    aspectRatio,
  }: Required<Pick<ImageInput, 'still' | 'opening'>> & {
    base: { mediaId: string };
    aspectRatio: AspectRatio;
  },
): Promise<Uint8Array> {
  const { db, media, signal } = context;
  // 机器没有开的时候会一试再试，贴好过的就用那一张。
  const known = await db
    .selectFrom('job_files')
    .select('media_id')
    .where('job_id', '=', job.id)
    .where('role', '=', 'material')
    .where('position', '=', 1)
    .executeTakeFirst();
  if (known) return readFile(media.localPath(known.media_id));
  const size = PREVIZ_SIZES[aspectRatio];
  const [figures] = await drawStills(
    [encodeTrack(stageTrack(still.people, still.shot, aspectRatio, { shows: still.shows }))],
    { ...size, isCutout: true },
    signal,
  );
  if (!figures) throw new Error('站位图没有画出来');
  const bytes = await composeStill(media.localPath(base.mediaId), opening.plate.crop, size, {
    data: figures,
    ...size,
  });
  const info = await inspectImage(bytes);
  const id = crypto.randomUUID();
  await media.write(id, bytes);
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('media_files')
      .values({
        ...{ id, request_id: crypto.randomUUID(), work_id: job.work_id },
        ...{ content_type: info.contentType, byte_size: info.byteSize },
        ...{ width: info.width, height: info.height },
      })
      .execute();
    await trx
      .insertInto('job_files')
      .values({
        ...{ job_id: job.id, work_id: job.work_id, role: 'material', position: 1 },
        media_id: id,
      })
      .execute();
  });
  return bytes;
}

/** 作品里的一张图。记下实际发出去的是哪一份，太大的先缩小。 */
async function readMaterial(
  context: Context,
  job: JobRow,
  original: string,
  position: number,
  fit: typeof EDIT_FIT,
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
