import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { RevoicingsTable } from '@green-fruit/db';
import { checkSpeech, composeVoices, inspectAudioVideo } from '@green-fruit/media';
import type { SoundInput, VoiceInput } from '@green-fruit/models';
import {
  judgeSpeech,
  type RevoicedLine,
  type SpeechCheck,
  splitBySpeaker,
} from '@green-fruit/shared';
import type { Insertable } from 'kysely';
import { type Context, isDatabaseError, messageOf } from './context.ts';

/*
 * 照角色的标准音重说之后，见 ADR 0031：听写核对一遍，再把几个人的接成一条。
 */

type Own = Pick<Context, 'db' | 'media' | 'signal' | 'openEars'>;
export interface RevoicedJob {
  id: string;
  work_id: string;
  input: object;
  sourceJobId: string;
  speakerId: string;
}

const voiceOf = (input: object) => (input as SoundInput).voice as VoiceInput;

/** 听写和台词对一遍，量像不像标准音。没有模型的不核对；做不成的写明原因，声音照样留着。 */
export async function checkTake(
  { media, signal, openEars }: Own,
  { id, input, speakerId }: RevoicedJob,
  sound: string,
): Promise<{ speech: SpeechCheck | null; problem: string }> {
  const listen = openEars?.();
  if (!listen) return { speech: null, problem: '' };
  const { lines, mediaId } = voiceOf(input);
  try {
    const heard = await listen(
      {
        path: sound,
        reference: media.localPath(mediaId),
        spans: lines
          .filter(({ characterId }) => characterId === speakerId)
          .map(({ startMs, endMs }) => ({ startMs, endMs })),
      },
      signal,
    );
    const parts = splitBySpeaker(
      lines.map(({ characterId, ...line }) => ({ ...line, speakerId: characterId })),
      Number.POSITIVE_INFINITY,
    );
    const speech = checkSpeech(
      heard,
      lines.map((line) => ({ ...line, isOwn: line.characterId === speakerId })),
      (atMs) => parts.findLast(({ startMs }) => startMs <= atMs)?.speakerId === speakerId,
    );
    return { speech, problem: '' };
  } catch (error) {
    if (signal.aborted || isDatabaseError(error)) throw error;
    console.error(`任务 ${id} 重说的台词没有核对成`, messageOf(error));
    return { speech: null, problem: messageOf(error).slice(0, 500) };
  }
}

interface Take {
  id: string;
  speakerId: string;
  soundId: string;
  speech: SpeechCheck | null;
}

/**
 * 每个人都有了，就接成一条。每人用最新一条核对过没有问题的，没有这样的用最新的：重做得更差，不会把好的换掉。还缺人，或
 * 者选出来的正好已经接过，时间也没有变，返回 null。own 是刚核对完、还没有写进数据库的这一条。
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
    .select(['jobs.id', 'jobs.speaker_id', 'heard.sound_id', 'heard.speech', 'jobs.created_at'])
    .where('jobs.source_job_id', '=', job.sourceJobId)
    .where('jobs.speaker_id', 'is not', null)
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
  const picked = speakers.flatMap((speakerId) => {
    const all = takes.filter((take) => take.speakerId === speakerId);
    return all.find(isGood) ?? all[0] ?? [];
  });
  if (picked.length < speakers.length) return null;
  const takeIds = picked.map(({ id }) => id);
  const existing = await db
    .selectFrom('revoicings')
    .select(['take_ids', 'media_id', 'lines'])
    .where('source_job_id', '=', job.sourceJobId)
    .execute();
  const same = existing.find((one) => one.take_ids.join() === takeIds.join());

  const spoken = inOrder(
    lines.map(({ lineId, text, characterId, startMs, endMs }) => {
      const take = picked.find(({ speakerId }) => speakerId === characterId);
      const said = take?.speech?.lines.find((line) => line.lineId === lineId);
      return { lineId, text, characterId, ...(said ? timesOf(said) : { startMs, endMs }) };
    }),
  );
  const timed = spoken.map(({ lineId, text, startMs, endMs }) => ({
    ...{ lineId, text, startMs, endMs },
  }));
  const key = (all: readonly RevoicedLine[]) =>
    all.map(({ startMs, endMs }) => `${startMs}-${endMs}`).join();
  if (same && key(same.lines) === key(timed)) return null;
  return {
    ...{ work_id: job.work_id, source_job_id: job.sourceJobId, take_ids: takeIds },
    media_id:
      same?.media_id ??
      (picked.length === 1 && picked[0]
        ? picked[0].soundId
        : await compose({ media, db, signal }, job, spoken, picked)),
    lines: JSON.stringify(timed),
  };
}

const timesOf = ({ startMs, endMs }: { startMs: number; endMs: number }) => ({ startMs, endMs });
/** 一句至少留这么长，见 packages/shared 的 SPOKEN_MIN_MS。 */
const LINE_MIN_MS = 100;
/** 几个人的时间是各量各的，前后可能差一点：后一句不早于前一句说完。 */
function inOrder<Line extends RevoicedLine>(lines: Line[]): Line[] {
  let lastEndMs = 0;
  return lines.map((line) => {
    const startMs = Math.max(lastEndMs, line.startMs);
    lastEndMs = Math.max(startMs + LINE_MIN_MS, line.endMs);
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
