import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { RevoicingsTable } from '@green-fruit/db';
import { isKeptVoice, submitJobs } from '@green-fruit/jobs';
import {
  checkSpeech,
  composeVoices,
  inspectAudioVideo,
  measureQuietness,
} from '@green-fruit/media';
import { type SoundInput, type VideoInput, type VoiceInput, withSeed } from '@green-fruit/models';
import {
  isShortLine,
  judgeSpeech,
  type RevoicedLine,
  type SpeechCheck,
  type TimeSpan,
} from '@green-fruit/shared';
import { type Insertable, sql } from 'kysely';
import { type Context, isDatabaseError, messageOf } from './context.ts';

/*
 * 照角色的标准音重说之后，见 ADR 0031：听写核对一遍，再把几个人的接成一条。拍的时候就照标准音说的（ADR 0032）也一样，
 * 那个视频自己就是那个人的一条，sourceJobId 就是它自己。
 */

type Own = Pick<Context, 'db' | 'media' | 'signal' | 'openEars'>;
export interface RevoicedJob {
  id: string;
  work_id: string;
  input: object;
  sourceJobId: string;
  speakerId: string;
}

/** 照着谁说、说哪几句。重说的写在外面，拍的时候就照着说的写在请求里。 */
const voiceOf = (input: object): VoiceInput =>
  (input as SoundInput).voice ?? ((input as VideoInput).request.voice as VoiceInput);

/** 听写和台词对一遍，量像不像标准音。没有模型的不核对；做不成的写明原因，声音照样留着。 */
export async function checkTake(
  { media, signal, openEars }: Own,
  { id, input, speakerId, sourceJobId }: RevoicedJob,
  sound: string,
): Promise<{ speech: SpeechCheck | null; problem: string }> {
  const listen = openEars?.();
  if (!listen) return { speech: null, problem: '' };
  const { lines, mediaId } = voiceOf(input);
  const reference = media.localPath(mediaId);
  // 太短的不拿来比。一句长的都没有时是空的，就不看像不像。
  const compared = lines.filter(
    ({ characterId, text }) => characterId === speakerId && !isShortLine(text),
  );
  // 拍的时候就照标准音说的，几时说只是按字数估的。
  const isEstimated = sourceJobId === id;
  try {
    const listenTo = (spans: TimeSpan[]) => listen({ path: sound, reference, spans }, signal);
    const heard = await listenTo(compared.map(timesOf));
    let speech = checkSpeech(
      heard,
      lines.map((line) => ({ ...line, isOwn: line.characterId === speakerId })),
      { isEstimated },
    );
    const spans = compared.map((line) =>
      timesOf(speech.lines.find(({ lineId }) => lineId === line.lineId) ?? line),
    );
    // 估得差得多时，量的那几段里可能是别人在说，照真的时间再量一次。
    const isOff = spans.some(
      ({ startMs, endMs }, at) =>
        Math.abs(startMs - (compared[at]?.startMs ?? 0)) > OFF_MS ||
        Math.abs(endMs - (compared[at]?.endMs ?? 0)) > OFF_MS,
    );
    if (isEstimated && isOff) speech = { ...speech, alike: (await listenTo(spans)).alike };
    const gaps = await measureQuietness(sound, reference, speech.lines, signal);
    const measured = speech.lines.map((line, at) => ({ ...line, quieterDb: gaps[at] ?? 0 }));
    return { speech: { ...speech, lines: measured }, problem: '' };
  } catch (error) {
    if (signal.aborted || isDatabaseError(error)) throw error;
    console.error(`任务 ${id} 重说的台词没有核对成`, messageOf(error));
    return { speech: null, problem: messageOf(error).slice(0, 500) };
  }
}

/** 估的时间差这么多以内，量相似度的那几段不用重新取。 */
const OFF_MS = 250;

/** 这一条是谁的声音。拍的时候就照标准音说的视频，写在请求里。现场声和别的视频没有。 */
const SPEAKER = sql<string | null>`coalesce(
  jobs.speaker_id::text, jobs.input #>> '{request,voice,speakerId}')`;

interface Take {
  id: string;
  speakerId: string;
  soundId: string;
  speech: SpeechCheck | null;
}

/**
 * 核对没有过的，换一个种子自动再做一次：真的机器上，二十句里有一句会完全说成别人的声音，换个种子就好。只再做一次，还不行
 * 就等主人听。已经有好的、标准音换过、台词改过、别处又做过的都不做，主人听过选定的也不做。
 */
export async function retryOnce({ db }: Pick<Own, 'db'>, job: RevoicedJob): Promise<void> {
  const row = await db
    .selectFrom('jobs')
    .innerJoin('heard_voices as heard', 'heard.job_id', 'jobs.id')
    .select(['jobs.model', 'jobs.model_label', 'jobs.simulated', 'jobs.provider_id'])
    .select(['jobs.segment_id', 'jobs.shot_id', 'jobs.shot_number', 'jobs.created_by'])
    .select(['jobs.kind', 'heard.speech'])
    .where('jobs.id', '=', job.id)
    .executeTakeFirst();
  const input = job.input as SoundInput;
  const { voice } = input;
  if (row?.kind !== 'sound' || !voice || voice.retryOf) return;
  if (judgeSpeech(row.speech, () => '').verdict !== 'bad') return;
  const others = await db
    .selectFrom('jobs')
    .leftJoin('heard_voices as heard', 'heard.job_id', 'jobs.id')
    .select(['jobs.id', 'heard.speech'])
    .where('jobs.source_job_id', '=', job.sourceJobId)
    .where('jobs.speaker_id', '=', job.speakerId)
    .where('jobs.id', '<>', job.id)
    .execute();
  const isDone = others.some(
    ({ id, speech }) => id > job.id || judgeSpeech(speech, () => '').verdict === 'ok',
  );
  const approved = await db
    .selectFrom('reference_voices')
    .select('id')
    .where('character_id', '=', job.speakerId)
    .where('approved_at', 'is not', null)
    .orderBy('approved_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  const { segment_id: segmentId, shot_id: shotId, shot_number: number } = row;
  if (isDone || approved?.id !== voice.referenceId || !segmentId || !shotId || number === null) {
    return;
  }
  const now = await db
    .selectFrom('lines')
    .innerJoin('shots', 'shots.id', 'lines.shot_id')
    .select(['lines.id', 'lines.text'])
    .where('shots.segment_id', '=', segmentId)
    .execute();
  const isSame =
    now.length === voice.lines.length &&
    now.every(({ id, text }) =>
      voice.lines.some((line) => line.lineId === id && line.text === text),
    );
  const kept = await db
    .selectFrom('revoicings')
    .select('id')
    .where('source_job_id', '=', job.sourceJobId)
    .where(sql<boolean>`${job.id} = any(take_ids)`)
    .where(isKeptVoice)
    .executeTakeFirst();
  if (!isSame || kept) return;
  const { model, model_label: label, simulated } = row;
  await submitJobs(db, {
    ...{ requestId: crypto.randomUUID(), workId: job.work_id, userId: row.created_by, agent: null },
    jobs: [
      {
        ...{ kind: 'sound', item: `voice:${segmentId}:${job.speakerId}`, estimatedCents: 0 },
        ...{ model: { model, label, simulated }, providerId: row.provider_id, locationId: null },
        field: {
          ...{ sourceJobId: job.sourceJobId, segmentId, shot: { id: shotId, number } },
          speakerId: job.speakerId,
        },
        input: withSeed(row, { ...input, voice: { ...voice, retryOf: job.id } }),
      },
    ],
  });
}

/**
 * 每个人都有了，就接成一条。每人用最新一条核对过没有问题的，没有这样的用最新的：重做得更差，不会把好的换掉。还缺人时，拍
 * 的时候就照标准音说的先把视频自己的声音记下，凑齐之前放它。没有要记的，或者选出来的正好已经接过，时间也没有变，返回
 * null。时间变了，换人的地方也要跟着变，所以重新接；主人听过选定的那一条不动。own 是刚核对完、还没有写进数据库的这一条。
 */
export async function combineTakes(
  { db, media, signal }: Own,
  job: RevoicedJob,
  own: Pick<Take, 'soundId' | 'speech'>,
): Promise<Insertable<RevoicingsTable> | null> {
  const { lines } = voiceOf(job.input);
  const rows = await db
    .selectFrom('jobs')
    .innerJoin('heard_voices as heard', 'heard.job_id', 'jobs.id')
    .select(['jobs.id', 'heard.sound_id', 'heard.speech'])
    .select(SPEAKER.as('speaker_id'))
    .where((eb) =>
      eb.or([eb('jobs.source_job_id', '=', job.sourceJobId), eb('jobs.id', '=', job.sourceJobId)]),
    )
    .where(SPEAKER, 'is not', null)
    .where('jobs.id', '<>', job.id)
    .where('jobs.status', '=', 'succeeded')
    .where('heard.sound_id', 'is not', null)
    .execute();
  const takes: Take[] = [
    ...rows.map((row) => ({
      ...{ id: row.id, speech: row.speech },
      ...{ speakerId: row.speaker_id ?? '', soundId: row.sound_id ?? '' },
    })),
    { id: job.id, speakerId: job.speakerId, ...own },
  ].toSorted((a, b) => (a.id < b.id ? 1 : -1));
  const isGood = ({ speech }: Take) => judgeSpeech(speech, () => '').verdict === 'ok';
  const speakers = [...new Set(lines.map(({ characterId }) => characterId))];
  const best = speakers.flatMap((speakerId) => {
    const all = takes.filter((take) => take.speakerId === speakerId);
    return all.find(isGood) ?? all[0] ?? [];
  });
  const isNative = job.sourceJobId === job.id;
  if (best.length < speakers.length && !isNative) return null;
  const picked = best.length === speakers.length ? best : takes.filter(({ id }) => id === job.id);
  const takeIds = picked.map(({ id }) => id);
  const existing = await db
    .selectFrom('revoicings')
    .select(['take_ids', 'lines', isKeptVoice.as('kept')])
    .where('source_job_id', '=', job.sourceJobId)
    .execute();
  const same = existing.find((one) => one.take_ids.join() === takeIds.join());

  const source = await db
    .selectFrom('job_files as file')
    .innerJoin('media_files as media', 'media.id', 'file.media_id')
    .select('media.duration_ms')
    .where('file.job_id', '=', job.sourceJobId)
    .where('file.role', '=', 'result')
    .executeTakeFirst();
  const spoken = inOrder(
    lines.map(({ lineId, text, characterId, startMs, endMs }) => {
      const take = picked.find(({ speakerId }) => speakerId === characterId);
      const said =
        take?.speech?.lines.find((line) => line.lineId === lineId) ??
        // 还没有照自己的标准音说过的，照他在视频里说的时候。
        picked[0]?.speech?.others?.find((line) => line.lineId === lineId);
      return { lineId, text, characterId, ...(said ? timesOf(said) : { startMs, endMs }) };
    }),
    source?.duration_ms ?? Number.POSITIVE_INFINITY,
  );
  const timed = spoken.map(({ lineId, text, startMs, endMs }) => ({
    ...{ lineId, text, startMs, endMs },
  }));
  const key = (all: readonly RevoicedLine[]) =>
    all.map(({ startMs, endMs }) => `${startMs}-${endMs}`).join();
  const [only] = picked.length === 1 ? picked : [];
  if (same && (key(same.lines) === key(timed) || (same.kept && !only))) return null;
  return {
    ...{ work_id: job.work_id, source_job_id: job.sourceJobId, take_ids: takeIds },
    media_id: only?.soundId ?? (await compose({ media, db, signal }, job, spoken, picked)),
    lines: JSON.stringify(timed),
  };
}

const timesOf = ({ startMs, endMs }: { startMs: number; endMs: number }) => ({ startMs, endMs });
/** 一句至少留这么长，见 packages/shared 的 SPOKEN_MIN_MS。 */
const LINE_MIN_MS = 100;
/** 几个人的时间是各量各的，前后可能差一点：后一句不早于前一句说完。量出来的可能比视频还长一点，不超过它。 */
function inOrder<Line extends RevoicedLine>(lines: Line[], totalMs: number): Line[] {
  let lastEndMs = 0;
  return lines.map((line, index) => {
    // 后面每一句都要留得下。
    const latest = totalMs - (lines.length - index) * LINE_MIN_MS;
    const startMs = Math.max(lastEndMs, Math.min(latest, line.startMs));
    lastEndMs = Math.max(startMs + LINE_MIN_MS, Math.min(latest + LINE_MIN_MS, line.endMs));
    return { ...line, startMs, endMs: lastEndMs };
  });
}

async function compose(
  { db, media, signal }: Pick<Own, 'db' | 'media' | 'signal'>,
  job: RevoicedJob,
  lines: readonly (RevoicedLine & { characterId: string })[],
  takes: readonly Take[],
): Promise<string> {
  const directory = await media.createTemporary();
  try {
    const path = join(directory, 'revoiced.wav');
    await composeVoices(
      lines.map(({ characterId, ...line }) => ({ ...line, speakerId: characterId })),
      new Map(takes.map(({ speakerId, soundId }) => [speakerId, media.localPath(soundId)])),
      path,
      signal,
    );
    const { contentType, durationMs } = await inspectAudioVideo(path);
    const id = crypto.randomUUID();
    await media.write(id, createReadStream(path));
    await db
      .insertInto('media_files')
      .values({
        ...{ id, request_id: crypto.randomUUID(), work_id: job.work_id },
        ...{ content_type: contentType, byte_size: (await stat(path)).size },
        duration_ms: durationMs,
      })
      .execute();
    return id;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
