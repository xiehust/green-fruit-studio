import { createReadStream, existsSync } from 'node:fs';
import { readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import {
  CueError,
  cutSound,
  drawCaption,
  drawLabel,
  drawTitle,
  encodePiece,
  inspectAudioVideo,
  joinPieces,
  type MediaStore,
  MusicError,
  mixSound,
  requireFrames,
  StalledError,
  StorageFullError,
  saveTrack,
  writeZip,
  type ZipFile,
  ZipTooLargeError,
} from '@green-fruit/media';
import {
  CUE_FADE_MS,
  captionBox,
  type ExportCue,
  type ExportPiece,
  type ExportPlan,
  type MediaContentType,
  mediaIdsOf,
  neededBytes,
  PACK_TOO_LARGE,
  type PackEntry,
  packBytes,
  packEntries,
  piecesOf,
  planFrameRate,
  planFrames,
  SPACE_RESERVE,
  titleBox,
  ZIP_MAX_BYTES,
} from '@green-fruit/shared';
import { sql } from 'kysely';
import { type Context, isDatabaseError, messageOf } from './context.ts';

/** 隔多久写一次进度，顺便看看有没有要取消。 */
const REPORT_MS = 1000;
/** 数据库断了之类的，隔多久再来。 */
const RETRY_MS = 5000;
/** 开始这么多次都没有一点进展，就不再重来。 */
const MAX_ATTEMPTS = 3;
/** 各做到哪里：画面占大头，之后混声音、接起来或者打包。 */
const PIECES_SHARE = 0.95;
const SOUND_SHARE = 0.02;
/** 用一半的处理器，另一半留给网页和别的任务。 */
const THREADS = Math.max(1, Math.floor(availableParallelism() / 2));

type Exporting = Pick<Context, 'db' | 'media' | 'signal'>;
interface ExportRow {
  id: string;
  work_id: string;
  kind: 'video' | 'pack';
  created_at: Date;
  plan: ExportPlan;
  attempts: number;
}

/** 有一个镜头，或者背景音乐，做不出来。why 给主人看，写明怎么办。 */
class SourceError extends Error {
  readonly why: string;
  constructor(who: string, why: string, cause: unknown) {
    super(`${who} 没有做成：${messageOf(cause)}`, { cause });
    this.why = `${who}${why}`;
  }
}
const shotName = (numbers: readonly number[]) => `镜头 ${numbers.join('、')} `;
const MUSIC = '背景音乐';
const CHANGE_VIDEO = '请到分镜页换一个候选，或者重新生成，再导出';
const CHANGE_VOICE = '请到分镜页重新配音，或者换一个候选，再导出';
const CHANGE_LAYER = '请在成片页的“现场声”里重做一条，或者把它调成 0，再导出';
/** 坏的是补的声音时，不能让人去重新配音，白花钱。 */
const changeSound = ({ layer }: ExportCue) => (layer ? CHANGE_LAYER : CHANGE_VOICE);
const CHANGE_MUSIC = '请到成片页的“音乐”里换一段，再导出';

/** 主人取消了。 */
class CancelledError extends Error {}

/**
 * 导出成片，一次做一份，在别的任务旁边做。不花钱，所以中断了就接着做：每个镜头编好的小段留在自己的目录里，重启
 * 之后只补没有做完的。停止时马上放下，不用等它。
 */
export function createExporter(context: Exporting) {
  let working: Promise<void> | null = null;
  let retryAt = 0;
  let isTidied = false;
  const work = async () => {
    if (!isTidied) await removeAbandoned(context);
    isTidied = true;
    await exportNext(context);
  };
  return {
    /** 有等着的就开始做一份。正在做时什么都不做。 */
    next() {
      if (working || Date.now() < retryAt) return;
      working = work()
        .catch((error) => {
          if (context.signal.aborted) return;
          retryAt = Date.now() + RETRY_MS;
          console.error('导出中断了，稍后接着做', messageOf(error));
        })
        .finally(() => {
          working = null;
        });
    },
    finished: async () => {
      await working;
    },
  };
}

/** 做完了、取消了，却没来得及删的目录。 */
async function removeAbandoned({ db, media }: Exporting) {
  const names = await media.listWorkspaces();
  if (names.length === 0) return;
  const rows = await db
    .selectFrom('exports')
    .select('id')
    .where('id', 'in', names)
    .where('status', 'in', ['queued', 'running'])
    .execute();
  const kept = new Set(rows.map(({ id }) => id));
  for (const name of names) if (!kept.has(name)) await media.removeWorkspace(name);
}

async function exportNext(context: Exporting): Promise<void> {
  const { db, media, signal } = context;
  const row = await db
    .selectFrom('exports')
    .select(['id', 'work_id', 'kind', 'created_at', 'plan', 'attempts'])
    .where('status', 'in', ['queued', 'running'])
    .orderBy('created_at')
    .orderBy('id')
    .limit(1)
    .executeTakeFirst();
  if (!row || signal.aborted) return;
  if (row.attempts >= MAX_ATTEMPTS) {
    return finish(context, row, 'failed', '试了几次都在同一个地方中断，没有做成');
  }
  const started = await db
    .updateTable('exports')
    .set({ status: 'running', remaining_ms: null })
    .set((eb) => ({ attempts: eb('attempts', '+', 1) }))
    .where('id', '=', row.id)
    .where('status', 'in', ['queued', 'running'])
    .returning('cancel_requested_at')
    .executeTakeFirst();
  if (!started) return;
  if (started.cancel_requested_at) return finish(context, row, 'cancelled');

  const cancelled = new AbortController();
  const progress = trackProgress(context, row, () => cancelled.abort(new CancelledError()));
  try {
    const make = row.kind === 'pack' ? makePack : makeVideo;
    const output = await make(
      { db, media, signal: AbortSignal.any([signal, cancelled.signal]) },
      row,
      progress.report,
    );
    await progress.stop();
    await saveResult(context, row, output);
  } catch (error) {
    await progress.stop();
    // 停止时不算一次，下次启动接着做。
    if (signal.aborted) {
      await db.updateTable('exports').set({ attempts: 0 }).where('id', '=', row.id).execute();
      throw error;
    }
    if (cancelled.signal.aborted) return finish(context, row, 'cancelled');
    if (!(error instanceof SourceError) && isDatabaseError(error)) throw error;
    console.error(`导出 ${row.id} 没有做成`, messageOf(error));
    return finish(context, row, 'failed', await explain(context, error));
  }
}

const STALLED = '做到一半一直没有进展，已经停下。请再导出一次';

async function explain({ media, signal }: Exporting, error: unknown): Promise<string> {
  const cause = error instanceof SourceError ? error.cause : error;
  const code = (cause as NodeJS.ErrnoException | null)?.code ?? '';
  const isFull =
    cause instanceof StorageFullError ||
    ['ENOSPC', 'EDQUOT'].includes(code) ||
    /No space left/i.test(messageOf(cause));
  if (error instanceof ZipTooLargeError) return PACK_TOO_LARGE;
  if (isFull) return '磁盘空间不够，请腾出一些再导出';
  // 文件不对的，不用 FFmpeg 也看得出来。别的先看它自己是不是好的，不能怪到镜头上，让人白白花钱重新生成。
  if (!(cause instanceof WrongFileError) && !(await canUseFfmpeg(media, signal))) {
    return '做视频用的 FFmpeg 用不了，和镜头没有关系，不用重新生成。请重新启动 studio 再导出，它会说明怎么办';
  }
  if (error instanceof SourceError) return `没有做成：${error.why}`;
  if (cause instanceof StalledError) return STALLED;
  // FFmpeg 的原文里有文件的位置，写在日志里就够了。
  return '做视频时出错了。请再导出一次；还是不行的话，日志里有原因';
}

/** 用一段自己做的黑画面试一下，和主人的文件无关。 */
async function canUseFfmpeg(media: MediaStore, signal: AbortSignal): Promise<boolean> {
  const directory = await media.createTemporary();
  const output = join(directory, 'try.mp4');
  const frames = 5;
  const piece: ExportPiece = {
    ...{ number: 0, startFrame: 0, endFrame: frames, picture: { kind: 'blank' } },
    ...{ captions: [], titles: [] },
  };
  const options = { signal, threads: 1, stalledMs: 20_000 };
  try {
    const plan = { aspectRatio: '16:9' as const, brightness: [] };
    const files = { picture: null, captions: [], titles: [], label: null };
    await encodePiece(piece, files, plan, output, options);
    await requireFrames(output, frames);
    return true;
  } catch (error) {
    console.error('FFmpeg 用不了', messageOf(error));
    return false;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** 文件不见了，或者和存下时不一样大。 */
class WrongFileError extends Error {}

/**
 * 要用的文件都在、都和存下时一样大，才开始做。只剩一截的视频照样放得出来，后面会停在最后一帧，不查就没有人知道。
 * 返回每个文件是什么。
 */
async function checkFiles({ db, media }: Exporting, plan: ExportPlan) {
  const ids = mediaIdsOf(plan);
  const files =
    ids.length === 0
      ? []
      : await db
          .selectFrom('media_files')
          .select(['id', 'content_type', 'byte_size'])
          .where('id', 'in', ids)
          .execute();
  const fileOf = new Map(files.map((file) => [file.id, file]));
  const check = async (mediaId: string, who: string, what: string, how: string) => {
    const size = await stat(media.localPath(mediaId)).then(
      (found) => found.size,
      () => null,
    );
    if (size !== null && size === fileOf.get(mediaId)?.byte_size) return;
    const why = size === null ? '不见了' : '不完整，可能坏了';
    throw new SourceError(who, `${what}${why}。${how}`, new WrongFileError(`${mediaId} ${why}`));
  };
  for (const { number, picture } of plan.shots) {
    const who = shotName([number]);
    if (picture.kind === 'video') await check(picture.mediaId, who, '的视频文件', CHANGE_VIDEO);
    if (picture.kind === 'still') {
      await check(picture.mediaId, who, '用的地点图', '请到设定里换一张，再导出');
    }
  }
  for (const cue of plan.cues) {
    await check(cue.mediaId, shotName(numbersOf(plan, cue)), '有一段声音的文件', changeSound(cue));
  }
  if (plan.music) await check(plan.music.mediaId, MUSIC, '的文件', CHANGE_MUSIC);
  return fileOf;
}
const numbersOf = ({ shots }: ExportPlan, { shotIds }: ExportCue) =>
  shots.flatMap(({ shotId, number }) => (shotIds.includes(shotId) ? number : []));

/** 每隔一会儿把进度写进数据库，按这一次的速度估计还要多久。主人要取消时说一声。 */
function trackProgress({ db }: Exporting, { id }: ExportRow, onCancel: () => void) {
  const startedAt = Date.now();
  let first: number | null = null;
  let now = 0;
  let isMoving = false;
  const write = async () => {
    const done = first === null ? 0 : now - first;
    // 刚开始时量不准，先不说。
    const isKnown = done > 0.02 && Date.now() - startedAt > 2 * REPORT_MS;
    const remaining = isKnown ? ((Date.now() - startedAt) / done) * (1 - now) : null;
    const row = await db
      .updateTable('exports')
      .set({
        progress: Math.min(1, now),
        remaining_ms: remaining === null ? null : Math.round(remaining),
        ...(isMoving ? { attempts: 0 } : {}),
      })
      .where('id', '=', id)
      .where('status', '=', 'running')
      .returning('cancel_requested_at')
      .executeTakeFirst();
    // 途中连同那一集一起删掉了，也不用再做。
    if (!row || row.cancel_requested_at) onCancel();
  };
  let writing = Promise.resolve();
  const timer = setInterval(() => {
    // 写不进去时先不管，下一次再写。真的断了的话，最后保存时会知道。
    writing = write().catch(() => {});
  }, REPORT_MS);
  return {
    /** progress 是 0 到 1。isDone：又做好了一段，之后中断也不用重做。 */
    report(progress: number, isDone = false) {
      first ??= progress;
      now = Math.max(now, progress);
      isMoving ||= isDone;
    },
    async stop() {
      clearInterval(timer);
      await writing;
    },
  };
}

type Report = (progress: number, isDone?: boolean) => void;

/** 做好的文件在哪里。做到一半中断时，已经做好的小段都留着。 */
async function makeVideo(
  context: Exporting,
  { id, plan }: ExportRow,
  report: Report,
): Promise<string> {
  const { media, signal } = context;
  await checkFiles(context, plan);
  if ((await media.freeBytes()) < neededBytes(plan) + SPACE_RESERVE) throw new StorageFullError();
  const directory = await openWorkspace(media, id);
  const names = await encodePieces({ media, signal }, directory, plan, piecesOf(plan), report);

  const sound = join(directory, 'sound.f32');
  await mixVoices(media, plan, sound, signal);
  report(PIECES_SHARE + SOUND_SHARE, true);
  const list = join(directory, 'pieces.txt');
  await writeFile(list, names.map((name) => `file '${name}'\n`).join(''));
  const output = join(directory, 'final.mp4');
  await joinPieces({ list, sound, output }, { signal });
  await requireFrames(output, planFrames(plan));
  report(1);
  return output;
}

/** 素材包：镜头裁好、统一好，什么都不盖；声音另外放。 */
async function makePack(
  context: Exporting,
  { id, plan, created_at: createdAt }: ExportRow,
  report: Report,
): Promise<string> {
  const { media, signal } = context;
  const fileOf = await checkFiles(context, plan);
  const entries = packEntries(plan, createdAt);
  const originalBytes = entries.reduce(
    (sum, { source }) =>
      sum + (source.kind === 'media' ? (fileOf.get(source.mediaId)?.byte_size ?? 0) : 0),
    0,
  );
  if (packBytes(plan, originalBytes) > ZIP_MAX_BYTES) throw new ZipTooLargeError();
  if ((await media.freeBytes()) < neededBytes(plan, originalBytes) + SPACE_RESERVE) {
    throw new StorageFullError();
  }
  const directory = await openWorkspace(media, id);
  const pieces = piecesOf({ ...plan, captions: [], titles: [] });
  const names = await encodePieces({ media, signal }, directory, plan, pieces, report);

  const track = async (of: 'voices' | 'location' | 'music') => {
    const [raw, path] = [join(directory, `${of}.f32`), join(directory, `${of}.wav`)];
    const own = {
      ...plan,
      music: of === 'music' ? plan.music : null,
      cues: plan.cues.filter(({ layer }) => of === (layer ? 'location' : 'voices')),
    };
    await mixVoices(media, own, raw, signal);
    await saveTrack(raw, path, { signal });
    await rm(raw);
    return path;
  };
  const voice = async (index: number) => {
    const cue = plan.cues[index];
    if (!cue) throw new Error('没有这段声音');
    const path = join(directory, `voice-${index}.wav`);
    const fadeMs = cue.isCut ? CUE_FADE_MS : 0;
    await cutSound(media.localPath(cue.mediaId), path, { ...cue, fadeMs }, signal).catch(
      (error) => {
        throw signal.aborted ? signal.reason : toSourceError(plan, new CueError(cue, error));
      },
    );
    return path;
  };
  const open = async ({ name, source }: PackEntry): Promise<ZipFile> => {
    switch (source.kind) {
      case 'text':
        return { name, from: source };
      case 'clip':
        return { name, from: { path: join(directory, names[source.piece] ?? '') } };
      case 'track':
        return { name, from: { path: await track(source.of) } };
      case 'voice':
        return { name, from: { path: await voice(source.cue) } };
      case 'media': {
        const type = fileOf.get(source.mediaId)?.content_type;
        if (!type || type === 'application/x-previz') throw new Error('要用的文件没有了');
        const path = media.localPath(source.mediaId);
        return { name: `${name}.${EXTENSIONS[type]}`, from: { path } };
      }
    }
  };
  const zipped: ZipFile[] = [];
  for (const entry of entries) zipped.push(await open(entry));
  report(PIECES_SHARE + SOUND_SHARE, true);

  const output = join(directory, 'pack.zip');
  await writeZip(output, zipped, { at: createdAt, signal });
  report(1);
  return output;
}

const EXTENSIONS: Record<MediaContentType | 'application/zip', string> = {
  ...{ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' },
  ...{ 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'video/mp4': 'mp4' },
  'application/zip': 'zip',
};

/** 做到一半的目录。上次中断留下的，只有编好的小段还用得上，别的可能只写了一半，都删掉重做。 */
async function openWorkspace(media: MediaStore, id: string): Promise<string> {
  const directory = await media.openWorkspace(id);
  for (const name of await readdir(directory)) {
    if (!/^part-\d+\.mp4$/.test(name)) await rm(join(directory, name), { force: true });
  }
  return directory;
}

/** 每个镜头编成一小段，返回各自的文件名。已经编好的不再编。 */
async function encodePieces(
  { media, signal }: Pick<Exporting, 'media' | 'signal'>,
  directory: string,
  plan: ExportPlan,
  pieces: readonly ExportPiece[],
  report: Report,
): Promise<string[]> {
  const total = planFrames(plan);
  const label = plan.labeled ? join(directory, 'label.png') : null;
  if (label) await writeFile(label, await drawLabel(plan.aspectRatio));
  report(0);
  let done = 0;
  const names: string[] = [];
  for (const [index, piece] of pieces.entries()) {
    signal.throwIfAborted();
    // 以前叫 piece-，每一帧的时间单位和现在的不一样，不能接在一起，所以换了名字。再改写法时也要换。
    const name = `part-${index}.mp4`;
    names.push(name);
    const path = join(directory, name);
    const progressAt = (frames: number) => ((done + frames) / total) * PIECES_SHARE;
    const frames = piece.endFrame - piece.startFrame;
    // 没有编完的叫别的名字。断电之后，名字对的也可能只写进去一半，所以要数过。
    const isMade = async () =>
      existsSync(path) &&
      (await requireFrames(path, frames).then(
        () => true,
        () => false,
      ));
    if (!(await isMade())) {
      const unfinished = `${path}.unfinished`;
      const files = {
        picture: piece.picture.kind === 'blank' ? null : media.localPath(piece.picture.mediaId),
        captions: await drawCaptions(directory, index, piece, plan),
        titles: await drawTitles(directory, index, piece, plan),
        label,
      };
      const options = {
        ...{ signal, threads: THREADS },
        onFrame: (frame: number) => report(progressAt(frame)),
      };
      await encodePiece(piece, files, plan, unfinished, options)
        .then(() => requireFrames(unfinished, frames))
        .catch(async (error) => {
          if (signal.aborted) throw error;
          throw new SourceError(
            shotName([piece.number]),
            await whyNotPiece(piece, files.picture, error),
            error,
          );
        });
      await rename(unfinished, path);
    }
    done += frames;
    report(progressAt(0), true);
  }
  return names;
}

/** 一个镜头的画面为什么做不出来，再看一遍它的文件就知道。 */
async function whyNotPiece(
  { picture }: ExportPiece,
  path: string | null,
  error: unknown,
): Promise<string> {
  if (error instanceof StalledError) return STALLED;
  const isBroken =
    path !== null &&
    picture.kind === 'video' &&
    (await inspectAudioVideo(path).then(
      () => false,
      () => true,
    ));
  return isBroken
    ? `的视频读不出来，可能坏了。${CHANGE_VIDEO}`
    : '的画面做不出来，日志里有原因。请改一下它的裁切，或者到分镜页换一个候选，再导出';
}

/** 混成一条。有一段读不出来时，写明在哪个镜头。 */
const mixVoices = (
  media: MediaStore,
  plan: ExportPlan,
  output: string,
  signal: AbortSignal,
): Promise<void> =>
  mixSound(plan, (mediaId) => media.localPath(mediaId), output, signal).catch((error) => {
    if (error instanceof CueError) throw toSourceError(plan, error);
    if (!(error instanceof MusicError)) throw error;
    throw new SourceError(MUSIC, `读不出来，可能坏了。${CHANGE_MUSIC}`, error);
  });

const toSourceError = (plan: ExportPlan, error: CueError) =>
  new SourceError(
    shotName(numbersOf(plan, error.cue)),
    `有一段声音读不出来，可能坏了。${changeSound(error.cue)}`,
    error,
  );

async function drawCaptions(
  directory: string,
  piece: number,
  { captions }: ExportPiece,
  { aspectRatio, captionStyle }: ExportPlan,
) {
  const drawn: { path: string; top: number }[] = [];
  for (const [index, { lines }] of captions.entries()) {
    const path = join(directory, `caption-${piece}-${index}.png`);
    await writeFile(path, await drawCaption(lines, aspectRatio, captionStyle.size));
    drawn.push({ path, top: captionBox(aspectRatio, captionStyle, lines.length).top });
  }
  return drawn;
}

async function drawTitles(
  directory: string,
  piece: number,
  { titles }: ExportPiece,
  { aspectRatio }: ExportPlan,
) {
  const drawn: { path: string; top: number }[] = [];
  for (const [index, { title }] of titles.entries()) {
    const path = join(directory, `title-${piece}-${index}.png`);
    await writeFile(path, await drawTitle(title.lines, aspectRatio, title));
    drawn.push({ path, top: titleBox(aspectRatio, title, title.lines.length).top });
  }
  return drawn;
}

/** 做好的是什么样。视频从头到尾检查一遍；包里的每一样，放进去之前已经查过。 */
async function describe({ kind, plan }: ExportRow, path: string) {
  if (kind === 'pack') {
    return {
      ...{ content_type: 'application/zip' as const, duration_ms: null },
      ...{ width: null, height: null },
    };
  }
  const expectedMs = (planFrames(plan) * 1000) / planFrameRate(plan);
  const info = await inspectAudioVideo(path, expectedMs, '计划里的');
  const { contentType, durationMs, width, height } = info;
  return { content_type: contentType, duration_ms: durationMs, width, height };
}

/** 存成媒体文件，标为做好。 */
async function saveResult(context: Exporting, row: ExportRow, path: string): Promise<void> {
  const { db, media } = context;
  const found = await describe(row, path);
  const mediaId = crypto.randomUUID();
  await media.write(mediaId, createReadStream(path));
  const { size } = await stat(path);
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('media_files')
      .values({
        ...{ id: mediaId, request_id: crypto.randomUUID(), work_id: row.work_id },
        ...{ ...found, byte_size: size },
      })
      .execute();
    const { numUpdatedRows } = await trx
      .updateTable('exports')
      .set({
        ...{ status: 'succeeded', progress: 1, remaining_ms: 0, problem: '', media_id: mediaId },
        finished_at: sql<Date>`now()`,
      })
      .where('id', '=', row.id)
      .where('status', '=', 'running')
      .executeTakeFirst();
    // 途中连同那一集一起删掉了：撤销，刚写的文件由 media:clean 清理。
    if (numUpdatedRows === 0n) throw new CancelledError();
    await trx.deleteFrom('export_files').where('export_id', '=', row.id).execute();
  });
  await media.removeWorkspace(row.id);
}

/** 不再做了。先改状态，再删做到一半的文件。 */
async function finish(
  { db, media }: Exporting,
  { id }: Pick<ExportRow, 'id'>,
  status: 'failed' | 'cancelled',
  problem = '',
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('exports')
      .set({ status, problem, remaining_ms: null, finished_at: sql<Date>`now()` })
      .where('id', '=', id)
      .where('status', 'in', ['queued', 'running'])
      .execute();
    await trx.deleteFrom('export_files').where('export_id', '=', id).execute();
  });
  await media.removeWorkspace(id);
}
