import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fitImage, inspectAudioVideo, inspectImage, mixSpeech } from '@green-fruit/media';
import {
  type MaterialFile,
  scheduleLines,
  type VideoCapabilities,
  type VideoInput,
  videoModelOf,
} from '@green-fruit/models';
import type { Context, JobRow } from './context.ts';
import { renderPreviz } from './previzes.ts';

/**
 * 准备要发给供应商的文件，并记下实际用了哪些、什么顺序。中断后再来时，已经准备好的直接用。
 * 参考图按模型的要求转正和缩小，整段配音按时间排好；都另存为新文件，原文件不变。
 */
export async function prepareMaterials(context: Context, job: JobRow): Promise<MaterialFile[]> {
  const ready = await readMaterials(context, job);
  if (ready.length > 0) return ready;

  const { request } = job.input as VideoInput;
  const model = videoModelOf(job);
  if (!model) throw new Error(`没有 ${job.model_label} 这个模型了`);
  const { image } = model.capabilities;
  const mediaIds: string[] = [];
  for (const id of request.imageIds) {
    mediaIds.push(await fitForModel(context, job.work_id, id, image));
  }
  if (request.previzId) mediaIds.push(await renderPreviz(context, request.previzId));
  for (const clips of request.voices ?? []) {
    mediaIds.push(await mixVoice(context, job, clips, model.capabilities.minClipSeconds));
  }
  if (request.audio && !request.voices) mediaIds.push(await mixDialogue(context, job));
  await context.db
    .insertInto('job_files')
    .values(
      mediaIds.map((media_id, index) => ({
        job_id: job.id,
        work_id: job.work_id,
        role: 'material' as const,
        position: index + 1,
        media_id,
      })),
    )
    .execute();
  return readMaterials(context, job);
}

/** 这个任务发给供应商的全部文件。 */
export const materialIds = async (context: Context, job: JobRow) =>
  (await readMaterials(context, job)).map((file) => file.mediaId);

async function readMaterials({ db }: Context, job: JobRow): Promise<MaterialFile[]> {
  const rows = await db
    .selectFrom('job_files as file')
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .select(['media.id', 'media.content_type', 'media.duration_ms'])
    .where('file.job_id', '=', job.id)
    .where('file.role', '=', 'material')
    .orderBy('file.position')
    .execute();
  const { locked } = (job.input as VideoInput).request;
  return rows.map((row) => ({
    role: row.content_type.startsWith('image/')
      ? 'reference_image'
      : row.content_type.startsWith('video/')
        ? 'reference_video'
        : locked
          ? 'source_audio'
          : 'reference_audio',
    mediaId: row.id,
    contentType: row.content_type,
    ...(row.duration_ms === null ? {} : { seconds: row.duration_ms / 1000 }),
  }));
}

/** 返回能直接发送的图片：原图合适就是原图，否则是转正、缩小后的那一份，同一张图只处理一次。 */
export async function fitForModel(
  { db, media, signal }: Context,
  workId: string,
  sourceId: string,
  limits: Pick<VideoCapabilities['image'], 'maxSide' | 'maxPixels' | 'maxBytes'>,
) {
  signal.throwIfAborted();
  const { maxSide, maxPixels, maxBytes } = limits;
  // 限制不同的模型各用一份。
  const derivedAs = `upright-max-${maxSide}-${maxPixels ?? 'any'}-${maxBytes}`;
  const findFitted = () =>
    db
      .selectFrom('media_files')
      .select('id')
      .where('derived_from', '=', sourceId)
      .where('derived_as', '=', derivedAs)
      .executeTakeFirst();
  const existing = await findFitted();
  if (existing) return existing.id;

  const bytes = await fitImage(media.localPath(sourceId), limits);
  if (!bytes) return sourceId;
  const info = await inspectImage(bytes);
  const id = crypto.randomUUID();
  await media.write(id, bytes);
  await db
    .insertInto('media_files')
    .values({
      id,
      request_id: crypto.randomUUID(),
      work_id: workId,
      content_type: info.contentType,
      byte_size: info.byteSize,
      width: info.width,
      height: info.height,
      derived_from: sourceId,
      derived_as: derivedAs,
    })
    .onConflict((conflict) => conflict.constraint('media_files_derived_unique').doNothing())
    .execute();
  return (await findFitted())?.id ?? id;
}

/** 把这一段的台词按时间排成一条和视频等长的音轨，两句之间是静音。原样留在视频里的，照模型的要求准备。 */
async function mixDialogue(context: Context, job: JobRow): Promise<string> {
  const { snapshot, request } = job.input as VideoInput;
  const { media } = context;
  const clips = scheduleLines(request.silent ? [] : snapshot.shots)
    .flatMap(({ lines }) => lines)
    .map(({ speech, startMs, text }) => {
      if (!speech) throw new Error(`这句台词没有配音：${text}`);
      return { path: media.localPath(speech.mediaId), startMs };
    });
  const sound = request.locked ? videoModelOf(job)?.lockedSound : undefined;
  const totalMs = request.durationSeconds * 1000 + (sound?.tailMs ?? 0);
  return mix(context, job, clips, totalMs, sound?.sampleRate(totalMs / 1000));
}

/** 一段最多这么长，太长的截掉。 */
const VOICE_MAX_MS = 30_000;

/** 把一个人的几句配音接在一起，当作他的声音样本。太短的后面补静音。 */
async function mixVoice(
  context: Context,
  job: JobRow,
  mediaIds: readonly string[],
  minSeconds: number,
): Promise<string> {
  let endMs = 0;
  const clips: Clip[] = [];
  for (const id of mediaIds) {
    const path = context.media.localPath(id);
    clips.push({ path, startMs: endMs });
    endMs += (await inspectAudioVideo(path)).durationMs;
  }
  const totalMs = Math.min(VOICE_MAX_MS, Math.max(minSeconds * 1000, endMs));
  return mix(context, job, clips, totalMs);
}

type Clip = Parameters<typeof mixSpeech>[0][number];

/** 合成一条音轨，另存为新文件。 */
async function mix(
  { db, media, signal }: Context,
  job: JobRow,
  clips: Clip[],
  totalMs: number,
  sampleRate?: number,
): Promise<string> {
  const directory = await media.createTemporary();
  try {
    const path = join(directory, 'dialogue.wav');
    await mixSpeech(clips, totalMs, path, { signal, sampleRate });
    const info = await inspectAudioVideo(path);
    const id = crypto.randomUUID();
    await media.write(id, createReadStream(path));
    await db
      .insertInto('media_files')
      .values({
        id,
        request_id: crypto.randomUUID(),
        work_id: job.work_id,
        content_type: info.contentType,
        byte_size: (await stat(path)).size,
        duration_ms: info.durationMs,
      })
      .execute();
    return id;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
