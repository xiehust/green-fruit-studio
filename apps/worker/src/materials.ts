import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  findSpoken,
  fitImage,
  holdImage,
  inspectAudioVideo,
  inspectImage,
  mixSpeech,
  probeFrames,
  shrinkVideo,
  takeFrame,
} from '@green-fruit/media';
import {
  filmedFrames,
  GAPS_MIN_MS,
  gapsMs,
  keptSpans,
  type MaterialFile,
  type SoundInput,
  scheduleLines,
  type VideoCapabilities,
  type VideoInput,
  type VideoSubmission,
  videoModelOf,
} from '@green-fruit/models';
import { PREVIZ_SIZES } from '@green-fruit/shared';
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
  const { source, voice } = job.input as Partial<SoundInput>;
  if (source) {
    const video = await shrink(context, job.work_id, source.mediaId);
    mediaIds.push(await frameOf(context, job.work_id, source), video);
  }
  if (voice) mediaIds.push(voice.mediaId);
  for (const id of request.imageIds) {
    mediaIds.push(await fitForModel(context, job.work_id, id, image));
  }
  if (request.openingId) {
    const { frames } = filmedFrames(request.durationSeconds);
    mediaIds.push(
      await holdOpening(context, job.work_id, request, { fps: model.frameRate, frames }),
    );
  }
  if (request.previzId) mediaIds.push(await renderPreviz(context, request.previzId));
  for (const clips of request.voices ?? []) {
    mediaIds.push(await mixVoice(context, job, clips, model.capabilities.minClipSeconds));
  }
  // 照标准音说的，声音只带那一段。
  if (request.voice) mediaIds.push(request.voice.mediaId);
  else if (request.audio && !request.voices) mediaIds.push(await mixDialogue(context, job));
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
  const { locked, openingId } = (job.input as VideoInput).request;
  return rows.map((row) => ({
    role: row.content_type.startsWith('image/')
      ? 'reference_image'
      : row.content_type.startsWith('video/')
        ? // 从开场图开始拍的不带白模，视频只有那张图做成的。
          openingId
          ? 'source_video'
          : 'reference_video'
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

/** 开场图做成静止的视频，第一帧照它。同一张图、同样长的只做一次。 */
const holdOpening = (
  context: Context,
  workId: string,
  { openingId = '', aspectRatio }: VideoInput['request'],
  { fps, frames }: { fps: number; frames: number },
): Promise<string> =>
  deriveVideo(context, workId, openingId, `still-${frames}`, async (path) => {
    const size = { ...PREVIZ_SIZES[aspectRatio], fps, frames };
    await holdImage(context.media.localPath(openingId), path, size, context.signal);
    return true;
  });

/**
 * 要传给机器重做声音的视频，画面压小：只给它看动作和口型，成片用的还是原来的，传的时间省一大半。声音原样留着。压了不
 * 比原来小的用原来的。同一个视频只压一次。
 */
const shrink = (context: Context, workId: string, mediaId: string): Promise<string> =>
  deriveVideo(context, workId, mediaId, 'small', async (path) => {
    const from = context.media.localPath(mediaId);
    await shrinkVideo(from, path, context.signal);
    return (await stat(path)).size < (await stat(from)).size;
  });

/**
 * 从一个文件做出一段视频，另存为新文件。同一种只做一次。make 写到给它的地方，返回 false 是做出来的不如原来的，就用原来的。
 */
async function deriveVideo(
  { db, media }: Context,
  workId: string,
  mediaId: string,
  derivedAs: string,
  make: (path: string) => Promise<boolean>,
): Promise<string> {
  const find = () =>
    db
      .selectFrom('media_files')
      .select('id')
      .where('derived_from', '=', mediaId)
      .where('derived_as', '=', derivedAs)
      .executeTakeFirst();
  const existing = await find();
  if (existing) return existing.id;
  const directory = await media.createTemporary();
  try {
    const path = join(directory, 'made.mp4');
    if (!(await make(path))) return mediaId;
    const { contentType, durationMs, width, height } = await inspectAudioVideo(path);
    const id = crypto.randomUUID();
    await media.write(id, createReadStream(path));
    await db
      .insertInto('media_files')
      .values({
        ...{ id, request_id: crypto.randomUUID(), work_id: workId, content_type: contentType },
        ...{ byte_size: (await stat(path)).size, duration_ms: durationMs, width, height },
        ...{ derived_from: mediaId, derived_as: derivedAs },
      })
      .onConflict((conflict) => conflict.constraint('media_files_derived_unique').doNothing())
      .execute();
    return (await find())?.id ?? id;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** 拿哪一刻的画面给模型认人和地方。太短的取中间。 */
const FRAME_AT_MS = 1000;

/** 视频里的一帧，存成图片。同一个视频的同一刻只取一次。 */
async function frameOf(
  { db, media, signal }: Context,
  workId: string,
  { mediaId, durationMs, frameAtMs }: NonNullable<SoundInput['source']>,
): Promise<string> {
  const derivedAs = frameAtMs === undefined ? 'frame' : `frame-${frameAtMs}`;
  const find = () =>
    db
      .selectFrom('media_files')
      .select('id')
      .where('derived_from', '=', mediaId)
      .where('derived_as', '=', derivedAs)
      .executeTakeFirst();
  const existing = await find();
  if (existing) return existing.id;
  const atMs = frameAtMs ?? Math.min(FRAME_AT_MS, durationMs / 2);
  const bytes = await takeFrame(media.localPath(mediaId), atMs, signal);
  const info = await inspectImage(bytes);
  const id = crypto.randomUUID();
  await media.write(id, bytes);
  await db
    .insertInto('media_files')
    .values({
      ...{ id, request_id: crypto.randomUUID(), work_id: workId },
      ...{ content_type: info.contentType, byte_size: info.byteSize },
      ...{ width: info.width, height: info.height },
      ...{ derived_from: mediaId, derived_as: derivedAs },
    })
    .onConflict((conflict) => conflict.constraint('media_files_derived_unique').doNothing())
    .execute();
  return (await find())?.id ?? id;
}

/**
 * 给拍好的视频重做声音时，要多传的：视频本身，有几帧，哪几段在说话、不能动。说话的地方每次都从视频里现量，视频不会
 * 变，量出来也一样。照标准音重说的整条都重做，多传那一段标准音。别的任务返回 undefined。
 */
export async function readRedo(
  { media, signal }: Context,
  job: JobRow,
  files: readonly MaterialFile[],
): Promise<VideoSubmission['redo']> {
  const { source, voice } = job.input as Partial<SoundInput>;
  const video = source && files.find(({ role }) => role === 'reference_video');
  if (!video) return undefined;
  const path = media.localPath(video.mediaId);
  if (voice) {
    const own = files.find(({ mediaId }) => mediaId === voice.mediaId);
    if (!own) throw new Error('标准音的文件找不到了');
    return { video, frames: await probeFrames(path), kept: [], voice: own };
  }
  const spoken = await findSpoken(path, signal);
  if (spoken.length === 0) throw new Error('视频里听不到配音，分不清哪里在说话');
  if (gapsMs(spoken, source.durationMs) < GAPS_MIN_MS) {
    throw new Error('从头到尾都在说话，没有空的地方能补');
  }
  return { video, frames: await probeFrames(path), kept: keptSpans(spoken) };
}
