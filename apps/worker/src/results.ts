import { readFile, stat } from 'node:fs/promises';
import type { Database } from '@green-fruit/db';
import { type ResultFile, removeIfUnreferenced, transitions } from '@green-fruit/jobs';
import {
  describeAudioVideo,
  inspectAudioVideo,
  inspectImage,
  StorageFullError,
  UnsuitableMediaError,
} from '@green-fruit/media';
import { NeedsPersonError } from '@green-fruit/models';
import type { JobKind } from '@green-fruit/shared';
import type { Transaction } from 'kysely';
import { type Context, type JobRow, messageOf, persist } from './context.ts';

/** 自动试这么多次还不行，就等人手动重试。 */
const MAX_ATTEMPTS = 3;
const MAX_BACKOFF_MS = 60_000;
/** 只防止意外写满磁盘，15 秒的 2K 视频远小于它。 */
const MAX_BYTES = 2 * 1024 ** 3;

export const backoff = ({ retryMs }: Pick<Context, 'retryMs'>, attempts: number) =>
  Math.min(MAX_BACKOFF_MS, retryMs * 2 ** Math.min(attempts, 10));

/** 一份已经付了钱的结果从哪里来。 */
export interface ResultSource {
  open(): Promise<{
    content: Uint8Array | AsyncIterable<Uint8Array>;
    /** 供应商说的大小，没有说时为 null。 */
    bytes: number | null;
  }>;
  /** 供应商说的时长，没有说时不填。 */
  expectedMs?: number | undefined;
  /** expectedMs 是谁说的。不填就是供应商。 */
  expectedBy?: string | undefined;
  /** 保存好之后，在步骤记录里另外说明的话。 */
  describe?: ((durationMs: number) => string) | undefined;
  /** 在入库的同一个事务里另外要写的，例如歌词的时间。 */
  attach?: (
    trx: Transaction<Database>,
    job: { id: string; workId: string },
    file: ResultFile,
  ) => Promise<void>;
}

/**
 * 保存一份结果：写文件 → 核对大小 → 从头到尾解码 → 入库并标为完成。视频、配音和图片都走
 * 这里。钱已经花了，所以哪一步失败都留着收到的内容，过一会儿再试；试了几次还不行就等人处理。
 */
export async function saveResult(
  context: Context,
  job: JobRow,
  source: ResultSource,
): Promise<void> {
  const { db, media, signal } = context;
  const mediaId = crypto.randomUUID();
  let written = false;
  try {
    const { content, bytes } = await source.open();
    await media.write(mediaId, content instanceof Uint8Array ? content : limit(content));
    written = true;
    const path = media.localPath(mediaId);
    const { size } = await stat(path);
    if (bytes !== null && size !== bytes) {
      throw new UnsuitableMediaError(`文件不完整：收到 ${size} 字节，供应商说有 ${bytes} 字节`);
    }
    const info =
      job.kind === 'image'
        ? { ...(await inspectImage(await readFile(path))), durationMs: null }
        : await inspectAudioVideo(path, source.expectedMs, source.expectedBy);
    requireKind(job.kind, info.contentType);
    const file = { ...info, mediaId, byteSize: size };
    const saved = await persist(`任务 ${job.id} 的结果`, () =>
      transitions.saveResult(
        db,
        job,
        file,
        source.describe?.(info.durationMs ?? 0),
        source.attach && ((trx, one) => source.attach?.(trx, one, file) ?? Promise.resolve()),
      ),
    );
    // 没有写成。可能是任务已经变了，也可能上一次其实写好了、只是确认没有传回来，以记录为准。
    if (!saved) await discard(context, mediaId);
  } catch (error) {
    // 停止时中断的，下次启动接着来，不算失败。
    if (signal.aborted && !written) throw error;
    if (written) await keep(context, job, mediaId, messageOf(error));
    const reason = messageOf(error);
    const needsPerson = error instanceof StorageFullError || error instanceof NeedsPersonError;
    if (job.attempts + 1 >= MAX_ATTEMPTS || needsPerson) {
      await transitions.failDownload(db, job, reason);
      return;
    }
    const problem = `还没有保存好，会再试：${reason}`;
    await transitions.postpone(db, job, problem, backoff(context, job.attempts));
  }
}

/** 用不上的文件。删不掉就先留着，以后由 media:clean 清理。 */
async function discard({ db, media }: Context, mediaId: string) {
  await removeIfUnreferenced(db, media, mediaId).catch((error) =>
    console.warn(`用不上的文件 ${mediaId} 先留着：${messageOf(error)}`),
  );
}

/** 没有通过检查的文件先留着，给人看或听。每个任务只留最好的一份。 */
async function keep(context: Context, job: JobRow, mediaId: string, problem: string) {
  const { db, media } = context;
  const path = media.localPath(mediaId);
  // 图片通不过检查就是打不开或者尺寸不对，没有“放一遍看看能不能用”这回事。
  const playable = job.kind === 'image' ? null : await describeAudioVideo(path);
  const info =
    playable && isOfKind(job.kind, playable.contentType)
      ? {
          ...playable,
          byteSize: (await stat(path)).size,
          intact: await inspectAudioVideo(path).then(
            () => true,
            () => false,
          ),
        }
      : null;
  const unwanted = await persist(`任务 ${job.id} 没有通过检查的文件`, () =>
    transitions.keepRejected(db, job, { mediaId, info, problem }),
  );
  if (unwanted) await discard(context, unwanted);
}

/** 先前留下的内容：数据库里的，或者没有通过检查的文件。 */
export async function findReceived({ db, media }: Context, job: JobRow) {
  const row = await db
    .selectFrom('received_results')
    .select(['content', 'expected_ms', 'media_id'])
    .where('job_id', '=', job.id)
    .executeTakeFirst();
  if (row?.content) {
    const { content, expected_ms } = row;
    return {
      expectedMs: expected_ms ?? undefined,
      open: async () => ({ content, bytes: null }),
    } satisfies ResultSource;
  }
  if (!row?.media_id) return null;
  const { media_id } = row;
  return {
    open: async () => {
      const content = await media.read(media_id);
      if (!content) throw new Error('留下的文件找不到了');
      return { content, bytes: null };
    },
  } satisfies ResultSource;
}

/** 拆剧本和写提示词的结果是文字，直接存进数据库，不会走到这里。 */
const TYPES: Partial<Record<JobKind, string>> = {
  video: 'video/',
  speech: 'audio/',
  voice_sample: 'audio/',
  // 交回来的是视频，后台再取出声音，见 voices.ts。
  sound: 'video/',
  image: 'image/',
  song: 'audio/',
  score: 'audio/',
  // 分出来的人声。
  song_parts: 'audio/',
};
const isOfKind = (kind: JobKind, contentType: string) =>
  contentType.startsWith(TYPES[kind] ?? 'none/');
function requireKind(kind: JobKind, contentType: string) {
  if (isOfKind(kind, contentType)) return;
  throw new UnsuitableMediaError(`收到的文件类型不对：${contentType}`);
}

async function* limit(content: AsyncIterable<Uint8Array>) {
  let total = 0;
  for await (const chunk of content) {
    total += chunk.byteLength;
    if (total > MAX_BYTES) throw new Error('文件过大');
    yield chunk;
  }
}
