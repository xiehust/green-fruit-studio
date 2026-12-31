import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import { judgeSpeech } from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { join, speak, toWav, worsen } from '../../../test/support/voice.ts';
import {
  inspectAudioVideo,
  measureLoudness,
  probeFrames,
  readSamples,
  runFfmpeg,
  shrinkVideo,
} from '../src/audio-video.ts';
import { EAR_MODELS } from '../src/ear-models.ts';
import { type HeardWord, openEars } from '../src/ears.ts';
import { spokenIn } from '../src/location-sound.ts';
import { measureQuietness } from '../src/quietness.ts';
import { composeVoices, joinVoice } from '../src/reference-voice.ts';
import { checkSpeech } from '../src/speech-check.ts';

let directory = '';
beforeAll(async () => {
  directory = await mkdtemp(path(tmpdir(), 'green-fruit-revoice-'));
});
afterAll(() => rm(directory, { recursive: true, force: true }));
const save = async (name: string, samples: Float32Array) => {
  const file = path(directory, name);
  await writeFile(file, toWav(samples));
  return file;
};

const words = (text: string, atMs: number): HeardWord[] =>
  [...text].map((char, index) => ({ text: char, atMs: atMs + index * 200 }));
const LINES = [
  { lineId: 'a', text: '末班车，还有 7 分钟。', isOwn: true, startMs: 500, endMs: 2300 },
  { lineId: 'b', text: '你怎么现在才来？', isOwn: false, startMs: 3000, endMs: 4500 },
];
const check = (heard: HeardWord[], lines = LINES) =>
  checkSpeech({ words: heard, alike: 0.8 }, lines);

test('同音字、数字的写法、平翘舌都不算错；只看本人的几句，别人那几段说错、多说都不管', () => {
  const { lines, extra } = check([...words('末班车海有七分中', 400), ...words('完全别的话', 3200)]);
  expect(lines).toMatchObject([{ lineId: 'a', wrong: 0, total: 8, missed: '' }]);
  expect(extra).toBe('');
});

test('同一个音写成别的字也对得上，例如“罢，罢，罢”听成“巴巴巴”', () => {
  const line = { lineId: 'a', text: '罢，罢，罢！', isOwn: true, startMs: 500, endMs: 1500 };
  expect(check(words('巴巴巴', 400), [line]).lines[0]).toMatchObject({ wrong: 0, total: 3 });
});

test('漏了几个字、说错了、多说了话，都写清是哪些；连着错几个也算得出', () => {
  const missed = check([...words('末班车', 400), ...words('你怎么现在才来', 3200)]);
  expect(missed.lines[0]).toMatchObject({ missed: '还有七分钟', wrong: 5, wrongInRow: 5 });
  expect(judgeSpeech(missed, () => '第 1 句').verdict).toBe('bad');
  const wrong = check([...words('末班车还有八分钟', 400), ...words('你怎么现在才来', 3200)]);
  expect(wrong.lines[0]).toMatchObject({ missed: '七', wrong: 1, wrongInRow: 1 });
  expect(judgeSpeech(wrong, () => '').verdict).toBe('ok');
  const more = check([...words('末班车还有七分钟快跑啊', 400), ...words('你怎么现在才来', 3200)]);
  expect(more.extra).toBe('快跑啊');
  expect(check([]).lines[0]).toMatchObject({ said: '', wrong: 8, wrongInRow: 8 });
});

test('字幕的时间：和请它说的差不多就照请它说的，差得多才照听写的；头尾没有听出来的那一头不猜，听得到还在说的都算', () => {
  const timeOf = (heard: HeardWord[]) => {
    const [line] = check(heard).lines;
    return [line?.startMs, line?.endMs];
  };
  expect(timeOf(words('末班车还有七分钟', 450))).toEqual([500, 2300]);
  // 晚了一秒才开口。
  expect(timeOf(words('末班车还有七分钟', 1500))).toEqual([1660, 3120]);
  expect(timeOf(words('班车还有七分', 700))).toEqual([500, 2300]);
  expect(timeOf(words('班车还有七分', 1500))).toEqual([500, 2720]);
  // 大吼一个字，听写只给出开口的时刻，字幕要留到请它喊完的时候。
  const shout = { lineId: 'a', text: '长！', isOwn: true, startMs: 500, endMs: 2000 };
  expect(check(words('长', 440), [shout]).lines[0]).toMatchObject({ startMs: 500, endMs: 2000 });
  expect(check(words('长', 1200), [shout]).lines[0]).toMatchObject({ startMs: 1360, endMs: 2000 });
});

test('说得比请它说的慢，和后一句叠着也不截；时间只是估的，照真的说的记，别人的几句也记下', () => {
  const slow = [...'末班车还有七分钟'].map((char, index) => ({
    text: char,
    atMs: 400 + index * 400,
  }));
  // 别人那几句没有听出来：不拿请他说的时间来截。
  expect(check(slow).lines[0]).toMatchObject({ startMs: 500, endMs: 3420 });
  const both = [...slow, ...words('你怎么现在才来', 3300)];
  const estimated = checkSpeech({ words: both, alike: 0.8 }, LINES, { isEstimated: true });
  expect(estimated).toMatchObject({
    lines: [{ lineId: 'a', startMs: 560, endMs: 3420 }],
    others: [{ lineId: 'b', startMs: 3460, endMs: 4720 }],
  });
});

test('比标准音轻多少：只看正在说话的时候，停顿不算；一声没有的轻到底', async () => {
  const voice = speak(3, { seconds: 2 });
  const reference = await save('normal.wav', join(1, voice, 1));
  const said = await save(
    'said.wav',
    join(1, voice, 1, worsen(voice, { volume: 0.1 }), 1, worsen(voice, { volume: 2 }), 2),
  );
  const spans = [1000, 4000, 7000, 9100].map((startMs) => ({ startMs, endMs: startMs + 1900 }));
  const [same, faint, loud, silent] = await measureQuietness(said, reference, spans);
  expect(Math.abs(same ?? 9)).toBeLessThanOrEqual(1);
  expect(Math.abs((faint ?? 0) - 20)).toBeLessThanOrEqual(1);
  expect(Math.abs((loud ?? 0) + 6)).toBeLessThanOrEqual(1);
  expect(silent).toBeGreaterThan(60);
});

test('压小的视频：帧数和声音都不变，小得多', async () => {
  const [from, to] = [path(directory, 'big.mp4'), path(directory, 'small.mp4')];
  await runFfmpeg(
    [
      ...[
        '-f',
        'lavfi',
        '-i',
        'testsrc2=s=640x360:r=24:d=2',
        '-i',
        await save('own.wav', speak(3)),
      ],
      ...['-c:v', 'libx264', '-qp', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', '2'],
    ],
    from,
  );
  await shrinkVideo(from, to);
  expect(await probeFrames(to)).toBe(await probeFrames(from));
  expect((await stat(to)).size).toBeLessThan((await stat(from)).size / 2);
  expect(await readSamples(to, 8000)).toEqual(await readSamples(from, 8000));
});

test('标准音：去掉头尾的安静，几句之间隔四分之一秒，统一响度；没有声音的说明', async () => {
  const first = await save('first.wav', join(1, speak(3, { seconds: 2 }), 1.5));
  const quiet = worsen(join(0.5, speak(5, { seconds: 1.5 })), { volume: 0.2 });
  const output = path(directory, 'reference.wav');
  const { durationMs } = await joinVoice([first, await save('second.wav', quiet)], output);
  const spoken = spokenIn(await readSamples(output, 16_000), 16_000);
  expect(spoken[0]?.startMs).toBeLessThan(300);
  expect(durationMs - (spoken.at(-1)?.endMs ?? 0)).toBeLessThan(320);
  expect(durationMs).toBeLessThan(2000 + 1500 + 3 * 250 + 100);
  expect(await inspectAudioVideo(output)).toMatchObject({ contentType: 'audio/wav', durationMs });
  const loudness = (await measureLoudness(['-i', output])) ?? 0;
  expect(Math.abs(loudness + 18)).toBeLessThan(1.5);
  const silent = await save('silent.wav', join(2));
  expect(await joinVoice([silent], path(directory, 'none.wav'))).toEqual({ durationMs: 0 });
});

test('几个人的接成一条：各用各的那几段，在空隙里换，别人说话时一点也听不到他的那一条', async () => {
  const tone = (hertz: number) =>
    Float32Array.from(
      { length: 5 * 16_000 },
      (_, at) => 0.3 * Math.sin((at * hertz * 2 * Math.PI) / 16_000),
    );
  const pathOf = new Map([
    ['甲', await save('low.wav', tone(300))],
    ['乙', await save('high.wav', tone(1200))],
  ]);
  const output = path(directory, 'composed.wav');
  const said = (speakerId: string, startMs: number, endMs: number) => ({
    speakerId,
    startMs,
    endMs,
  });
  await composeVoices([said('甲', 500, 1500), said('乙', 2500, 4000)], pathOf, output);
  const samples = await readSamples(output, 8000);
  expect(samples.length).toBe(5 * 8000);
  /** 每秒过零多少次，就知道是谁。 */
  const pitchAt = (fromMs: number, toMs: number) => {
    const part = samples.slice(fromMs * 8, toMs * 8);
    const crossed = part.filter((one, at) => at > 0 && one >= 0 !== (part[at - 1] ?? 0) >= 0);
    return (crossed.length * 500) / (toMs - fromMs);
  };
  expect(Math.abs(pitchAt(0, 1900) - 300)).toBeLessThan(5);
  expect(Math.abs(pitchAt(2100, 5000) - 1200)).toBeLessThan(5);
});

test('没有放好听写的模型就不听；模型是坏的说明没有做成，不带走自己', async () => {
  expect(openEars('')).toBeNull();
  expect(openEars(directory)).toBeNull();
  const models = await mkdtemp(path(directory, 'models-'));
  for (const name of Object.values(EAR_MODELS)) await writeFile(path(models, name), 'broken');
  const ears = openEars(models);
  const sound = await save('ears.wav', speak(3, { seconds: 1 }));
  const request = { path: sound, reference: sound, spans: [{ startMs: 0, endMs: 1000 }] };
  await expect(ears?.(request)).rejects.toThrow('听写没有做成');
});
