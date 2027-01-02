import { setTimeout as sleep } from 'node:timers/promises';
import type { Database } from '@green-fruit/db';
import type { Ears, MediaStore } from '@green-fruit/media';
import type {
  ImageVendor,
  MusicVendor,
  SpeechVendor,
  TextModel,
  VendorIdentity,
  VideoVendor,
} from '@green-fruit/models';
import type { ImageJobIdentity } from '@green-fruit/models/images';
import type { SpeechJobIdentity } from '@green-fruit/models/minimax';
import type { ModelRuntime, UnusableVendor, VideoJobIdentity } from '@green-fruit/models/sand-ai';
import type { Kysely, Selectable } from 'kysely';
import pg from 'pg';

/** 打开任务自己的视频供应商。不能用时返回原因，例如密钥已经删掉。 */
export type OpenVideo = (job: VideoJobIdentity) => Promise<VideoVendor | UnusableVendor>;

/** 打开任务自己的图片供应商。不能用时返回原因。 */
export type OpenImage = (job: ImageJobIdentity) => Promise<ImageVendor | { problem: string }>;

/** 打开任务自己的配音供应商。不能用时返回原因。 */
export type OpenSpeech = (job: SpeechJobIdentity) => Promise<SpeechVendor | { problem: string }>;

/** 打开任务自己的做音乐的供应商。不能用时返回原因。 */
export type OpenMusic = (
  job: VendorIdentity & { provider_id: string | null },
) => Promise<MusicVendor | { problem: string }>;

export interface Context {
  db: Kysely<Database>;
  media: MediaStore;
  openVideo: OpenVideo;
  openSpeech: OpenSpeech;
  openImage: OpenImage;
  openMusic: OpenMusic;
  /** 看供应商现在能不能用，自动补现场声时用。没有时不自动补，例如只做模拟的。 */
  runtime?: ModelRuntime;
  /** 失败之后，第一次隔多久再试。之后每次加倍。 */
  retryMs: number;
  /** 打开任务提交时选的文字模型。现在用不了时抛出 TextModelError，还没有联系供应商。 */
  openTextModel(
    job: Pick<JobRow, 'model' | 'model_label' | 'simulated' | 'text_model_id'>,
  ): Promise<TextModel>;
  /** 现在能不能听写，每次用到时再问：模型可能刚下载好。没有时，重说的台词写成没有核对。 */
  openEars?: () => Ears | null;
  /** 停止时中断查询、下载和准备素材，它们之后都能重新来。已经发给供应商的请求不受它影响。 */
  signal: AbortSignal;
}

export type JobRow = Selectable<Database['jobs']>;

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const isDatabaseError = (error: unknown) =>
  error instanceof pg.DatabaseError || /connection|connect|ECONN|terminat/i.test(messageOf(error));

/** 数据库拒绝了这条内容，重试也没有用。其余的都是暂时连不上。 */
const isPermanent = (error: unknown) =>
  error instanceof pg.DatabaseError && /^(22|23|42)/.test(error.code ?? '');

/** 数据库暂时连不上，或者正在重启，等它恢复就好。 */
const isUnavailable = (error: unknown) =>
  error instanceof pg.DatabaseError
    ? /^(08|40|53|57)/.test(error.code ?? '')
    : /connect|terminat|getaddrinfo|ECONN|ETIMEDOUT|EPIPE/i.test(messageOf(error));

/** 已经拿到、正在等数据库恢复才能保存的结果。停止时要告诉用户在等什么。 */
export const unsaved = new Set<string>();

/**
 * 保存已经花了钱的结果。数据库暂时连不上时一直重试，因为放弃就意味着丢掉它。
 * 可以重复执行：每一步都会先核对状态。
 *
 * onlyWhileUnavailable：结果已经存下，剩下的步骤以后还能补做。只在数据库连不上时重试，别的错误马上抛出。
 */
export async function persist<T>(
  what: string,
  action: () => Promise<T>,
  { onlyWhileUnavailable = false } = {},
): Promise<T> {
  try {
    while (true) {
      try {
        return await action();
      } catch (error) {
        if (onlyWhileUnavailable ? !isUnavailable(error) : isPermanent(error)) throw error;
        unsaved.add(what);
        console.error(`${what}还没有保存，1 秒后重试：${messageOf(error)}`);
        await sleep(1000);
      }
    }
  } finally {
    unsaved.delete(what);
  }
}

/** 排队的时候，造型或地点删掉了，或者停用了，或者这种图不再出了：不再为它花钱。返回原因，照常时为 null。 */
export async function findRemoved(
  { db }: Pick<Context, 'db'>,
  {
    look_id: lookId,
    location_id: locationId,
    image_target: target,
  }: Pick<JobRow, 'look_id' | 'location_id' | 'image_target'>,
): Promise<string | null> {
  // 更新之前排着的。
  if (target === 'plate' || target === 'opening') {
    return '“舞台”去掉了，不再出空景和开场图，没有提交';
  }
  if (!lookId && !locationId) return '造型或地点已经删掉，没有提交';
  const row = lookId
    ? await db
        .selectFrom('looks')
        .innerJoin('characters', 'characters.id', 'looks.character_id')
        .select((eb) => eb.fn.coalesce('looks.disabled_at', 'characters.disabled_at').as('at'))
        .where('looks.id', '=', lookId)
        .executeTakeFirst()
    : await db
        .selectFrom('locations')
        .select('disabled_at as at')
        .where('id', '=', locationId ?? '')
        .executeTakeFirst();
  if (!row) return '造型或地点已经删掉，没有提交';
  return row.at ? '已经停用，没有提交' : null;
}
