import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  extractSound,
  findRespoken,
  findTalking,
  findVoices,
  inspectAudioVideo,
  StorageFullError,
  type VoicePlace,
} from '@green-fruit/media';
import type { SpeechInput, VideoInput } from '@green-fruit/models';
import { type HeardLine, heardAs } from '@green-fruit/shared';
import { type Context, isDatabaseError, messageOf } from './context.ts';

/** 算法改了，结果会不一样时加 1，以前的视频会重新比。 */
const VERSION = 7;
/** 暂时做不成时，隔多久再试，例如磁盘满了。 */
const RETRY_MS = 60_000;

type Checked = Pick<Context, 'db' | 'media' | 'signal'>;

/**
 * 真的生成的视频做好之后，把它的声音取出来，和发出去的录音比，记下每句台词实际几时说（heard_voices）。波形对不上的，
 * 再当作照着重新说了一遍找一次。没有台词的，听里面有没有人说话：模型自己编出话来的，不能直接放进成片。以前的视频也一样，所以没有另外的补做。比不成也不影响视频本身。
 *
 * 一次只比一个，在别的任务旁边慢慢做。
 */
export function createVoiceChecks(context: Checked) {
  let working: Promise<void> | null = null;
  let retryAt = 0;
  return {
    /** 有没有比过的视频就开始比一个。正在比时什么都不做。 */
    next() {
      if (working || Date.now() < retryAt) return;
      working = checkNext(context)
        .catch((error) => {
          if (context.signal.aborted) return;
          retryAt = Date.now() + RETRY_MS;
          console.error('没有比成视频里的声音，稍后再试', messageOf(error));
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

async function checkNext(context: Checked): Promise<void> {
  const { db, signal } = context;
  const job = await db
    .selectFrom('jobs')
    .innerJoin('job_files as file', (join) =>
      join.onRef('file.job_id', '=', 'jobs.id').on('file.role', '=', 'result'),
    )
    .leftJoin('heard_voices as heard', 'heard.job_id', 'jobs.id')
    .select(['jobs.id', 'jobs.work_id', 'jobs.input', 'file.media_id'])
    .where('jobs.kind', '=', 'video')
    .where('jobs.status', '=', 'succeeded')
    // 模拟的画面里没有口型，声音又正好是我们放进去的，比了也没有意义。
    .where('jobs.simulated', '=', false)
    .where((eb) => eb.or([eb('heard.version', 'is', null), eb('heard.version', '<', VERSION)]))
    // 新做好的先比，主人正在等着看。
    .orderBy('jobs.created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!job || signal.aborted) return;

  const { snapshot } = job.input as VideoInput;
  const lines = snapshot.shots.flatMap((shot) => shot.lines);
  let found: Heard & { problem: string };
  try {
    found = { ...(await listen(context, job, lines)), problem: '' };
  } catch (error) {
    // 停止了、数据库断了、磁盘满了，以后再来。别的再试也一样，记下原因，不要一直重复。
    if (signal.aborted || isDatabaseError(error) || error instanceof StorageFullError) throw error;
    console.error(`任务 ${job.id} 的声音没有比成`, messageOf(error));
    found = { ...nothing(lines), problem: messageOf(error).slice(0, 500) };
  }
  const values = {
    version: VERSION,
    sound_id: found.soundId,
    lines: JSON.stringify(found.lines),
    extra_ms: found.extraMs,
    problem: found.problem,
    talk_ms: found.talkMs,
    is_silent: found.isSilent,
  };
  await db
    .insertInto('heard_voices')
    .values({ job_id: job.id, work_id: job.work_id, ...values })
    .onConflict((conflict) => conflict.column('job_id').doUpdateSet(values))
    .execute();
}

type SentLine = Pick<VideoInput['snapshot']['shots'][number]['lines'][number], 'id' | 'speech'>;

const notHeard = ({ id, speech }: SentLine): HeardLine => ({
  lineId: id,
  mediaId: speech?.mediaId ?? null,
  startMs: 0,
  endMs: 0,
  alike: 0,
  missedMs: 0,
  foundAlike: 0,
});

interface Heard {
  soundId: string | null;
  lines: HeardLine[];
  extraMs: number;
  /** 没有台词的才听里面有没有人说话，别的为 null。 */
  talkMs: number | null;
  isSilent: boolean;
}
const nothing = (lines: readonly SentLine[]): Heard => ({
  soundId: null,
  lines: lines.map(notHeard),
  extraMs: 0,
  talkMs: null,
  isSilent: false,
});

/** 取出视频的声音，在里面找每一句的录音。 */
async function listen(
  context: Checked,
  job: { work_id: string; media_id: string },
  lines: readonly SentLine[],
): Promise<Heard> {
  const { media, signal } = context;
  const directory = await media.createTemporary();
  try {
    const sound = join(directory, 'sound.wav');
    if (!(await extractSound(media.localPath(job.media_id), sound, signal))) {
      return nothing(lines);
    }
    if (lines.length === 0) {
      const { talkMs, isSilent } = await findTalking(sound, signal);
      return { ...nothing(lines), soundId: await keepSound(context, job, sound), talkMs, isSilent };
    }
    const recorded = lines.flatMap(({ id, speech }) => (speech ? { id, ...speech } : []));
    const clips = recorded.map(({ mediaId }) => media.localPath(mediaId));
    const sounds = await readSounds(context, recorded);
    const { places, extraMs } = await findVoices(sound, clips, signal, sounds);
    const placeOf = new Map<string, VoicePlace | undefined>(
      recorded.map(({ id }, index) => [id, places[index]]),
    );
    const found = lines.map((line): HeardLine => ({ ...notHeard(line), ...placeOf.get(line.id) }));
    // 都原样留着的，不用再找。
    const isWhole = found.every((line) => heardAs(line) === 'whole');
    const respoken =
      isWhole || clips.length === 0 ? null : await findRespoken(sound, clips, signal, sounds);
    const againOf = new Map(recorded.map(({ id }, index) => [id, respoken?.[index]]));
    return {
      soundId: await keepSound(context, job, sound),
      lines: found.map((line) => {
        const again = againOf.get(line.lineId);
        return again ? { ...line, respoken: again } : line;
      }),
      extraMs,
      talkMs: null,
      isSilent: false,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** 每句配音里另外加进去的声音各在几成的地方，例如最后笑一声是 1。视频里没有照着留下的，不能算话没有说完。 */
async function readSounds({ db }: Checked, recorded: readonly { jobId: string }[]) {
  if (recorded.length === 0) return [];
  const jobs = await db
    .selectFrom('jobs')
    .select(['id', 'input'])
    .where(
      'id',
      'in',
      recorded.map(({ jobId }) => jobId),
    )
    .execute();
  const placesOf = new Map(
    jobs.map(({ id, input }) => {
      const { text, delivery } = input as SpeechInput;
      return [id, (delivery?.sounds ?? []).map(({ at }) => at / Math.max(1, text.length))];
    }),
  );
  return recorded.map(({ jobId }) => placesOf.get(jobId) ?? []);
}

const DERIVED_AS = 'sound';

/** 把取出来的声音另存为文件。同一个视频只存一份。 */
async function keepSound(
  { db, media }: Checked,
  { work_id, media_id }: { work_id: string; media_id: string },
  path: string,
): Promise<string> {
  const find = () =>
    db
      .selectFrom('media_files')
      .select('id')
      .where('derived_from', '=', media_id)
      .where('derived_as', '=', DERIVED_AS)
      .executeTakeFirst();
  const existing = await find();
  if (existing) return existing.id;
  const { contentType, durationMs } = await inspectAudioVideo(path);
  const id = crypto.randomUUID();
  await media.write(id, createReadStream(path));
  await db
    .insertInto('media_files')
    .values({
      id,
      request_id: crypto.randomUUID(),
      work_id,
      content_type: contentType,
      byte_size: (await stat(path)).size,
      duration_ms: durationMs,
      derived_from: media_id,
      derived_as: DERIVED_AS,
    })
    .execute();
  return id;
}
