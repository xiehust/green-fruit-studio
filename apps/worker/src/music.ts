import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from '@green-fruit/db';
import { type ResultFile, transitions } from '@green-fruit/jobs';
import {
  type AudioVideoInfo,
  convertMusic,
  readZip,
  toFlac,
  UnsuitableMediaError,
} from '@green-fruit/media';
import {
  describeResult,
  MachineOffError,
  type MusicInput,
  type MusicVendor,
  PACK_FILES,
  RejectedError,
  RetryLaterError,
  readListening,
} from '@green-fruit/models';
import type { MusicJobKind, SongTiming } from '@green-fruit/shared';
import type { Transaction } from 'kysely';
import { type Context, isDatabaseError, type JobRow, messageOf, persist } from './context.ts';
import { backoff, findReceived, type ResultSource, saveResult } from './results.ts';

/** 收费的遇到限流，最多等几个 retryMs，平常是 10 分钟。 */
const REFUSED_RETRIES = 300;
const describeGivenUp = (ms: number) =>
  `等了 ${Math.max(1, Math.round(ms / 60_000))} 分钟，先不再试，没有交上去。开好之后请再来一次`;

/**
 * 出一首歌、一段配乐，或者给一首歌对歌词、分人声，见 ADR 0040。和出图一样，一次请求就有结果，没有编号：收到的先
 * 原样存进数据库，再拆开、转好、检查和入库，途中断了接着来。
 */
export async function makeMusic(context: Context, job: JobRow, vendor: MusicVendor): Promise<void> {
  const { db, media, signal } = context;
  const { lyrics, style, seconds, seed, source } = job.input as MusicInput;
  let song: Uint8Array | null = null;
  try {
    // 排着的时候可能删掉了。
    if (source && !existsSync(media.localPath(source.mediaId))) {
      await transitions.fail(db, job, '那首歌已经删掉了，没有对');
      return;
    }
    song = source && (await packSong(context, job, source.mediaId));
  } catch (error) {
    // 停止，或数据库暂时不可用：任务还在排队，之后再来。
    if (signal.aborted || isDatabaseError(error)) throw error;
    console.warn(`任务 ${job.id} 要对的歌准备不了：${messageOf(error)}`);
    await transitions.fail(db, job, '要对歌词的那首歌打不开，没有交给机器。请重新上传再试');
    return;
  }
  if (signal.aborted || !(await transitions.startSubmitting(db, job.id))) return;
  const sent = { ...job, status: 'submitting' as const };
  const waiting = watchCancel(context, job.id);
  let made: Awaited<ReturnType<MusicVendor['make']>>;
  try {
    made = await vendor.make({
      ...{ jobId: job.id, kind: job.kind as MusicJobKind },
      ...{ lyrics, style, seconds, seed, song, signal: waiting.signal },
      // 做一首要等一会儿，这时不能还写着机器没开。写不进去也不影响。
      onReady: () =>
        transitions.clearStall(db, sent).catch((error) => {
          console.warn(`任务 ${job.id} 的“机器没开”没有去掉：${messageOf(error)}`);
        }),
    });
  } catch (error) {
    await persist(`任务 ${job.id} 的提交结果`, () =>
      waiting.signal.aborted
        ? transitions.stopMaking(db, sent)
        : writeFailure(context, job, vendor, error),
    );
    return;
  } finally {
    waiting.stop();
  }
  // 供应商给的数字可能离谱，最多按报价的十倍记。
  const cents = Math.min(made.cents ?? job.estimated_cents, job.estimated_cents * 10);
  const received = await persist(`任务 ${job.id} 的音乐`, () =>
    transitions.receiveResult(db, job.id, made.pack, cents),
  );
  if (!received) return;
  await save(context, { ...job, status: 'downloading', attempts: 0 }, async () => made.pack);
}

/** 隔多久看一次人还等不等。 */
const WATCH_MS = 1000;
/** 做一首要几分钟，途中人可能不要了。只有不收费的才给他点。 */
function watchCancel({ db }: Context, jobId: string) {
  const stopped = new AbortController();
  const timer = setInterval(() => {
    transitions.isCancelRequested(db, jobId).then(
      (isCancelled) => isCancelled && stopped.abort(),
      // 数据库暂时连不上，下次再看。
      () => {},
    );
  }, WATCH_MS);
  return { signal: stopped.signal, stop: () => clearInterval(timer) };
}

/** 上次没有保存好的，用数据库里留着的内容接着保存。 */
export async function resumeMusic(context: Context, job: JobRow): Promise<void> {
  const received = await findReceived(context, job);
  if (!received) {
    await transitions.failDownload(context.db, job, '收到的内容找不到了');
    return;
  }
  await save(context, job, async () => {
    const { content } = await received.open();
    if (content instanceof Uint8Array) return content;
    const chunks: Uint8Array[] = [];
    for await (const chunk of content) chunks.push(chunk);
    return Buffer.concat(chunks);
  });
}

async function writeFailure(context: Context, job: JobRow, vendor: MusicVendor, error: unknown) {
  const { db, retryMs } = context;
  const sent = { ...job, status: 'submitting' as const };
  const reason = messageOf(error);
  if (error instanceof RejectedError) return transitions.fail(db, sent, reason);
  if (!(error instanceof RetryLaterError)) return transitions.markUnknown(db, job.id, reason);
  const waitedMs = Date.now() - (job.refused_since?.getTime() ?? Date.now());
  const limitMs = vendor.giveUpAfterMs ?? REFUSED_RETRIES * retryMs;
  if (waitedMs >= limitMs) {
    return transitions.fail(db, sent, `${reason}。${describeGivenUp(limitMs)}`);
  }
  const stall = error instanceof MachineOffError ? ('off' as const) : undefined;
  const delayMs = Math.min(backoff(context, job.attempts), limitMs - waitedMs);
  await transitions.returnToQueue(db, sent, reason, delayMs, { stall });
  return transitions.cancelUnsent(db, job.id);
}

/** 存好的歌压成 FLAC 再传，经过隧道时省一半时间。 */
async function packSong(
  { media, signal }: Context,
  job: JobRow,
  mediaId: string,
): Promise<Uint8Array> {
  const directory = await media.createTemporary();
  try {
    const output = join(directory, `${job.id}.flac`);
    await toFlac(media.localPath(mediaId), output, signal);
    return await readFile(output);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// ---- 保存 ----

/** 转好、写好文件，还没有入库的一条声音。 */
type Converted = ResultFile & AudioVideoInfo;

/**
 * 拆开收到的一份：主要的声音走 saveResult，和别的任务一样检查和入库；歌词的时间、分出来的另一条在同一个事务里写。哪一步
 * 出错，收到的都还在，过一会儿再试。
 */
async function save(context: Context, job: JobRow, read: () => Promise<Uint8Array>) {
  const { media } = context;
  const input = job.input as MusicInput;
  const kind = job.kind as MusicJobKind;
  const directory = await media.createTemporary();
  let extra: Converted | null = null;
  const details: Details = { timing: null, problem: '', notes: '' };

  /** 转成和上传的音乐一样的 WAV，选用之后成片能直接用。 */
  const convert = async (content: Uint8Array, name: string) => {
    const source = join(directory, name);
    const output = `${source}.wav`;
    await writeFile(source, content);
    const info = await convertMusic(source, output).catch((error) => {
      // 原话是说给上传的人听的，让他另存一份；这里没有东西可以另存。
      if (!(error instanceof UnsuitableMediaError)) throw error;
      throw new UnsuitableMediaError('机器交回来的声音不完整，或者打不开', { cause: error });
    });
    return { output, info };
  };
  const source: ResultSource = {
    open: async () => {
      // 再试的时候从头来，上次转到一半的不要。
      await rm(directory, { recursive: true, force: true });
      await mkdir(directory, { recursive: true });
      const pack = await read();
      if (kind === 'score') {
        const { output } = await convert(pack, 'score');
        return { content: createReadStream(output), bytes: (await stat(output)).size };
      }
      const files = readZip(pack, PACK_FILES[kind]) as Record<string, Buffer | undefined>;
      const main = files[kind === 'song' ? 'song.flac' : 'vocals.flac'];
      if (!main) throw new Error('机器交回来的一份里没有声音');
      const { output, info } = await convert(main, 'main');
      if (kind === 'song_parts') {
        const rest = files['accompaniment.flac'];
        if (!rest) throw new Error('机器交回来的一份里没有伴奏');
        extra = await keepExtra(context, await convert(rest, 'rest'));
      }
      Object.assign(details, readDetails(files, { durationMs: info.durationMs, input }));
      return { content: createReadStream(output), bytes: (await stat(output)).size };
    },
    attach: (trx, { workId }, file) =>
      writeDetails(trx, { workId, kind, input, file, extra, ...details }),
  };
  try {
    await saveResult(context, job, source);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

interface Details {
  timing: SongTiming | null;
  /** 没有对成的原因。 */
  problem: string;
  /** 歌本身要告诉主人的。 */
  notes: string;
}

/** 伴奏先写好文件，入库时才加记录。没有用上的，以后由 media:clean 清理。 */
async function keepExtra(
  { media }: Context,
  { output, info }: { output: string; info: AudioVideoInfo },
): Promise<Converted> {
  const mediaId = crypto.randomUUID();
  await media.write(mediaId, createReadStream(output));
  return { ...info, mediaId, byteSize: (await stat(output)).size };
}

function readDetails(
  files: Record<string, Buffer | undefined>,
  { durationMs, input }: { durationMs: number; input: MusicInput },
): Details {
  const notes = describeResult(files['result.json']?.toString('utf8') ?? '');
  const listening = files['listening.json'];
  if (!listening) return { timing: null, problem: whyNotListened(files['result.json']), notes };
  const read = readListening(listening.toString('utf8'), { durationMs, lyrics: input.lyrics });
  return 'problem' in read
    ? { timing: null, problem: read.problem, notes }
    : { timing: read, problem: '', notes };
}

/** 机器没有对成的原因。原文是程序的报错，不给主人看，只认得出旧的服务和真的出错。 */
function whyNotListened(result: Buffer | undefined): string {
  const text = result?.toString('utf8') ?? '';
  return text.includes('listening_problem') && !text.includes('prepare.sh')
    ? '歌出好了，但是机器对歌词的时候出错了。选用之后能再对一次'
    : '歌出好了，但是这台机器还不会对歌词。请用新的 deploy/yue2 再运行一次 prepare.sh';
}

async function writeDetails(
  trx: Transaction<Database>,
  {
    workId,
    kind,
    input,
    file,
    extra,
    timing,
    problem,
    notes,
  }: Details & {
    workId: string;
    kind: MusicJobKind;
    input: MusicInput;
    file: ResultFile;
    extra: Converted | null;
  },
) {
  if (kind === 'score') return;
  const json = timing && JSON.stringify(timing);
  if (kind === 'song') {
    await trx
      .insertInto('song_details')
      .values({
        ...{ media_id: file.mediaId, work_id: workId, lyrics: input.lyrics },
        ...{ timing: json, problem, notes, vocals_id: null, accompaniment_id: null },
      })
      .execute();
    return;
  }
  const { source } = input;
  if (!extra || !source) throw new Error('没有写是给哪首歌分的');
  await transitions.insertMedia(trx, workId, extra);
  // 那首歌可能刚刚删掉了，它的时间也就不用记了，分出来的还在任务上。
  const exists = await trx
    .selectFrom('media_files')
    .select('id')
    .where('id', '=', source.mediaId)
    .forKeyShare()
    .executeTakeFirst();
  if (!exists) return;
  const parts = { vocals_id: file.mediaId, accompaniment_id: extra.mediaId };
  await trx
    .insertInto('song_details')
    .values({
      ...{ media_id: source.mediaId, work_id: workId, lyrics: input.lyrics },
      ...{ timing: json, problem, ...parts },
    })
    .onConflict((conflict) =>
      conflict.column('media_id').doUpdateSet((eb) => ({
        lyrics: eb.ref('excluded.lyrics'),
        // 这一次没有对成的，以前对好的还留着，只要词没有变。
        timing: eb
          .case()
          .when(
            eb.and([
              eb('excluded.timing', 'is', null),
              eb('song_details.lyrics', '=', eb.ref('excluded.lyrics')),
            ]),
          )
          .then(eb.ref('song_details.timing'))
          .else(eb.ref('excluded.timing'))
          .end(),
        problem: eb.ref('excluded.problem'),
        vocals_id: eb.ref('excluded.vocals_id'),
        accompaniment_id: eb.ref('excluded.accompaniment_id'),
        updated_at: new Date(),
      })),
    )
    .execute();
}
