import type { Music, SongCut, SongTiming, Work, WorkSummary } from '@green-fruit/shared';
import { removedFrom, sungCharacters } from '@green-fruit/shared';
import { call } from './image-settings.ts';
import { makeRecording } from './recordings.ts';
import type { Studio } from './studio.ts';

type Client = Awaited<ReturnType<Studio['signedIn']>>;

/** 84 BPM，四拍一小节。 */
const BAR_MS = (4 * 60_000) / 84;
/** 一首编出来的歌：11 秒开始唱，中间没有空着的地方，最后一句是尾奏。 */
export const MV_SONG = {
  durationMs: 64_300,
  lines: [
    ['Verse', '旧收音机还在窗边转', 11_200, 15_000],
    ['Verse', '我把频道调到你那端', 15_900, 19_900],
    ['Verse', '海风路过吹乱了发线', 21_000, 25_000],
    ['Verse', '一句晚安说了好几遍', 26_000, 30_300],
    ['Chorus', '听我唱 这片海', 32_500, 36_000],
    ['Chorus', '把灯塔 都点开', 37_300, 40_700],
    ['Chorus', '你若在 就回来', 42_100, 45_800],
    ['Chorus', '浪花替我 等到现在', 46_800, 52_500],
    ['Outro', '等到现在', 57_000, 61_400],
  ] as [string, string, number, number][],
};

/** 每个字一样长。 */
export function timingOf({ durationMs, lines }: typeof MV_SONG): SongTiming {
  return {
    ...{ durationMs, bpm: 84, beats: [], differences: [] },
    downbeats: Array.from({ length: Math.floor(durationMs / BAR_MS) + 1 }, (_, index) =>
      Math.round(index * BAR_MS),
    ),
    lines: lines.map(([section, text, startMs, endMs]) => {
      const words = sungCharacters(text);
      const each = (endMs - startMs) / words.length;
      const characters = words.map((one, index) => ({
        text: one,
        startMs: Math.round(startMs + index * each),
        endMs: Math.round(startMs + (index + 1) * each),
      }));
      return { section, text, startMs, endMs, clear: 0.9, characters };
    }),
  };
}

/** 像 deploy/yue2 的 listening.json 那样写，给假的机器用。 */
export function listeningFile(song: typeof MV_SONG): string {
  const { durationMs, bpm, downbeats, lines } = timingOf(song);
  const seconds = (ms: number) => ms / 1000;
  return JSON.stringify({
    ...{ version: 1, seconds: seconds(durationMs), bpm, differences: [] },
    ...{ beats: downbeats.map(seconds), downbeats: downbeats.map(seconds) },
    heard: lines.map(({ text }) => sungCharacters(text).join('')).join(''),
    lines: lines.map(({ section, text, startMs, endMs, clear, characters }) => ({
      ...{ section, text, start: seconds(startMs), end: seconds(endMs), clear },
      characters: characters.map((one) => ({
        ...{ text: one.text, start: seconds(one.startMs), end: seconds(one.endMs) },
      })),
    })),
  });
}

const RATE = 16_000;
/** 听得出节奏的一首假歌，和它的人声：每个字响一下，长短不一，波形看起来才像在唱。 */
export async function makeSong(song: typeof MV_SONG): Promise<{ song: Buffer; vocals: Buffer }> {
  const { lines, downbeats, durationMs } = timingOf(song);
  const length = Math.round((durationMs / 1000) * RATE);
  const vocals = new Float32Array(length);
  const pitches = [262, 294, 330, 392, 440, 392, 330, 294];
  lines
    .flatMap(({ characters }) => characters)
    .forEach(({ startMs, endMs }, index) => {
      const from = Math.round((startMs / 1000) * RATE);
      const count = Math.round(((endMs - startMs) / 1000) * RATE);
      const pitch = pitches[(index * 5) % pitches.length] ?? 330;
      const loud = 0.25 + 0.3 * Math.abs(Math.sin(index * 1.7));
      for (let at = 0; at < count && from + at < length; at += 1) {
        const shape = Math.sin((Math.PI * at) / count) ** 0.6;
        vocals[from + at] = loud * shape * Math.sin((2 * Math.PI * pitch * at) / RATE);
      }
    });
  const whole = vocals.slice();
  const beat = ((downbeats[1] ?? 2000) - (downbeats[0] ?? 0)) / 4;
  for (let atMs = 0; atMs < durationMs; atMs += beat) {
    const from = Math.round((atMs / 1000) * RATE);
    for (let at = 0; at < RATE * 0.12 && from + at < length; at += 1) {
      const fading = Math.exp(-at / (RATE * 0.03));
      whole[from + at] =
        (whole[from + at] ?? 0) + 0.3 * fading * Math.sin((2 * Math.PI * 70 * at) / RATE);
    }
  }
  return { song: toWav(whole), vocals: toWav(vocals) };
}

function toWav(samples: Float32Array): Buffer {
  const bytes = Buffer.alloc(44 + samples.length * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(36 + samples.length * 2, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(RATE, 24);
  bytes.writeUInt32LE(RATE * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((value, at) => {
    bytes.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32_000), 44 + at * 2);
  });
  return bytes;
}

/** 新建一支 MV，返回它和那一集的编号。 */
export async function newMv(
  client: Client,
  changes: object = {},
): Promise<{ work: Work; episodeId: string }> {
  const work = await call<Work>(client, 'POST', '/api/works', {
    ...{ requestId: crypto.randomUUID(), name: '海风电台', kind: 'mv', aspectRatio: '16:9' },
    ...{ styleType: 'anime', styleDescription: '' },
    ...changes,
  });
  const summary = await call<WorkSummary>(client, 'GET', `/api/works/${work.id}/summary`);
  return { work, episodeId: summary.episodes[0]?.id ?? '' };
}

/** 放一首对好了歌词的歌进作品的音乐。bytes 不写时，是一段一样长的嘟嘟声。 */
export async function addSong(
  { db }: Studio,
  client: Client,
  workId: string,
  {
    song = MV_SONG,
    isTimed = true,
    name = '海风电台',
    bytes,
    vocals,
  }: {
    song?: typeof MV_SONG;
    isTimed?: boolean;
    name?: string;
    bytes?: Buffer;
    /** 分出来的人声。 */
    vocals?: Buffer;
  } = {},
): Promise<Music> {
  const upload = async (content: Buffer, title: string) => {
    const query = new URLSearchParams({ requestId: crypto.randomUUID(), name: title });
    const response = await client.send('POST', `/api/works/${workId}/musics?${query}`, {
      body: content,
      headers: { 'content-type': 'application/octet-stream' },
    });
    if (response.statusCode !== 201) throw new Error(response.body);
    return response.json<Music>();
  };
  const music = await upload(
    bytes ?? (await makeRecording({ seconds: song.durationMs / 1000 })),
    name,
  );
  const voice = vocals && (await upload(vocals, '人声'));
  if (voice) await db.deleteFrom('musics').where('id', '=', voice.id).execute();
  if (isTimed) {
    await db
      .insertInto('song_details')
      .values({
        ...{ media_id: music.mediaId, work_id: workId, timing: JSON.stringify(timingOf(song)) },
        lyrics: song.lines.map(([, text]) => text).join('\n'),
        vocals_id: voice?.mediaId ?? null,
        accompaniment_id: voice?.mediaId ?? null,
      })
      .execute();
  }
  return music;
}

/** 像“照歌切”那一页一样读和写。 */
export function cutClient(client: Client, episodeId: string) {
  const url = `/api/episodes/${episodeId}`;
  return {
    url,
    read: () => call<SongCut>(client, 'GET', `${url}/song-cut`),
    choose: (musicId: string, replaces: string | null = null, saveId = crypto.randomUUID()) =>
      client.send('POST', `${url}/song`, { body: { musicId, replaces, saveId } }),
    write: (now: SongCut, shots: object[], changes: object = {}) =>
      client.send('POST', `${url}/song-cut`, {
        body: {
          ...{ version: now.version, saveId: crypto.randomUUID(), musicId: now.song?.musicId },
          // 和页面一样：now 里有、这一版里没有的，写明是看着它去掉的。
          ...{ shots, removes: removedFrom(now.shots, shots as { id: string }[]) },
          ...changes,
        },
      }),
  };
}
/** 一个新镜头。 */
export const newCut = (startMs: number, changes: object = {}) => ({
  ...{ id: crypto.randomUUID(), startMs, singerId: null, locationId: null },
  content: { action: `从 ${startMs} 开始的画面` },
  ...changes,
});
