import { transitions } from '@green-fruit/jobs';
import type { MusicInput } from '@green-fruit/models';
import { type SongTiming, sungCharacters, toModelLyrics } from '@green-fruit/shared';
import { makeRecording } from './recordings.ts';
import type { Studio } from './studio.ts';

/** 像后台一样，把一首歌标成做好了，连每句的时间一起写。不连机器，只给不看声音的测试用。 */
export async function receiveSong(
  { db, media }: Studio,
  jobId: string,
  { unsure }: { unsure?: string } = {},
): Promise<void> {
  const row = await db
    .selectFrom('jobs')
    .select(['input', 'work_id'])
    .where('id', '=', jobId)
    .executeTakeFirstOrThrow();
  const { lyrics } = row.input as MusicInput;
  await transitions.startSubmitting(db, jobId);
  await transitions.receiveResult(db, jobId, Buffer.from('x'), 0);
  const mediaId = crypto.randomUUID();
  const bytes = await makeRecording({ seconds: 2 });
  await media.write(mediaId, bytes);
  const timing = timingOf(lyrics, unsure);
  await transitions.saveResult(
    db,
    { id: jobId, status: 'downloading', provider_job_id: null },
    {
      ...{ mediaId, contentType: 'audio/wav', byteSize: bytes.length },
      ...{ durationMs: 2000, width: null, height: null },
    },
    '',
    async (trx) => {
      await trx
        .insertInto('song_details')
        .values({
          ...{ media_id: mediaId, work_id: row.work_id, lyrics, timing: JSON.stringify(timing) },
          ...{ vocals_id: null, accompaniment_id: null },
        })
        .execute();
    },
  );
}

function timingOf(lyrics: string, unsure: string | undefined): SongTiming {
  let section = '';
  let at = 0;
  const lines = toModelLyrics(lyrics)
    .split('\n')
    .flatMap((text) => {
      const tag = /^\[(.*)\]$/.exec(text)?.[1];
      if (tag) section = tag;
      if (tag || !text) return [];
      const characters = sungCharacters(text).map((one) => {
        at += 50;
        return { text: one, startMs: at - 50, endMs: at };
      });
      const [first, last] = [characters[0]?.startMs ?? 0, characters.at(-1)?.endMs ?? 0];
      return [{ section, text, startMs: first, endMs: last, clear: 0.9, characters }];
    });
  const all = lines.flatMap(({ characters }) => characters.map(({ text }) => text)).join('');
  return {
    ...{ durationMs: 2000, bpm: 72, beats: [0, 800], downbeats: [0], lines },
    differences: unsure
      ? [{ kind: 'different', at: all.indexOf(unsure), wanted: unsure, heard: '心事' }]
      : [],
  };
}
