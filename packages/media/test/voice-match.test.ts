import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as pathOf } from 'node:path';
import { type HeardLine, heardAs } from '@green-fruit/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { join, speak, toWav, worsen } from '../../../test/support/voice.ts';
import { extractSound, findVoices, runFfmpeg } from '../src/index.ts';

let directory = '';
beforeAll(async () => {
  directory = await mkdtemp(pathOf(tmpdir(), 'green-fruit-voice-'));
});
afterAll(() => rm(directory, { recursive: true, force: true }));

async function save(samples: Float32Array): Promise<string> {
  const path = pathOf(directory, `${crypto.randomUUID()}.wav`);
  await writeFile(path, toWav(samples));
  return path;
}
/** 在 heard 里找几段录音。 */
const search = async (heard: Float32Array, ...clips: Float32Array[]) =>
  findVoices(await save(heard), await Promise.all(clips.map(save)));
const find = async (...sounds: [Float32Array, ...Float32Array[]]) =>
  (await search(...sounds)).places;
/** 差不超过 15 毫秒，不到半帧。 */
const near = (ms: number) => expect.toSatisfy((value: number) => Math.abs(value - ms) <= 15);

const [first, second] = [speak(1, { seconds: 1.2 }), speak(2, { seconds: 1.6 })];

test('整体推迟、句子之间的停顿变短，每一句都找到自己的位置', async () => {
  const heard = join(1.05, first, 0.14, second, 0.8);
  const [one, two] = await find(heard, first, second);
  expect(one).toMatchObject({ startMs: near(1050), alike: expect.toSatisfy((x) => x > 0.95) });
  expect(two).toMatchObject({ startMs: near(2390), alike: expect.toSatisfy((x) => x > 0.95) });
  expect(two?.endMs).toBeGreaterThan(3850);
  expect(two?.endMs).toBeLessThanOrEqual(3990);
});

test('一句话中间的停顿变长、变短，开口和说完的时间都对', async () => {
  const line = join(first, 0.4, second);
  for (const pause of [0.24, 0.75]) {
    const [place] = await find(join(0.9, first, pause, second, 1), line);
    const whole = await find(join(0.9, line, 1), line);
    expect(place?.startMs).toEqual(near(900));
    expect(place?.endMs).toEqual(near((whole[0]?.endMs ?? 0) + (pause - 0.4) * 1000));
    expect(place?.alike).toBeGreaterThan(0.85);
  }
});

test('录音前后的空白不算，说的是真的开口和说完的时间', async () => {
  const [place] = await find(join(0.5, first, 2), join(0.6, first, 0.7));
  expect(place?.startMs).toEqual(near(500));
  expect(place?.endMs).toBeLessThanOrEqual(1715);
  expect(place?.endMs).toBeGreaterThan(1550);
});

test('声音变小、加了杂音，照样找得到', async () => {
  const heard = worsen(join(1.3, first, 0.2, second, 0.5), { volume: 0.2, noise: 0.006 });
  const [one, two] = await find(heard, first, second);
  expect([one?.startMs, two?.startMs]).toEqual([near(1300), near(2700)]);
  expect(Math.min(one?.alike ?? 0, two?.alike ?? 0)).toBeGreaterThan(0.65);
});

test('只剩前面一截，或者后面换成别人念的：说得出缺了多久；完整的一点都不缺', async () => {
  const line = speak(7, { seconds: 3 });
  const part = (seconds: number) => line.slice(0, seconds * 16_000);
  const [whole] = await find(join(1, line, 0.5), line);
  expect(whole).toMatchObject({ missedMs: 0 });
  // 视频到这里就完了。
  for (const seconds of [2.4, 1.8]) {
    const [cut] = await find(join(1, part(seconds)), line);
    const missing = 3000 - seconds * 1000;
    expect(cut?.missedMs, `只剩 ${seconds} 秒`).toBeGreaterThan(Math.max(500, missing - 300));
    expect(cut?.startMs).toEqual(near(whole?.startMs ?? 0));
    expect(cut?.foundAlike).toBeGreaterThan(0.8);
  }
  const other = speak(8, { seconds: 1.2, pitch: 1.4 });
  const [replaced] = await find(join(1, part(1.8), other, 0.5), line);
  expect(replaced?.missedMs).toBeGreaterThan(500);
  // 正好说到最后一刻的是说完了的。
  const [last] = await find(join(1, line), line);
  expect(last).toMatchObject({ missedMs: 0 });
});

test('录音之外还有别的声音：和说话差不多响的才算，很轻的不算', async () => {
  const extra = async (sound: Float32Array) =>
    (await search(join(0.5, first, 0.4, sound, 0.5), first)).extraMs;
  expect(await extra(new Float32Array(16_000))).toBe(0);
  expect(await extra(worsen(second, { volume: 0.1 }))).toBe(0);
  expect(await extra(second)).toBeGreaterThan(800);
});

test('同一句话说了两遍，各找各的，先后不乱', async () => {
  const [one, two] = await find(join(0.4, first, 0.5, first, 0.5), first, first);
  expect([one?.startMs, two?.startMs]).toEqual([near(400), near(2100)]);
});

test('换了一个人念、说的是别的话、只有杂音、没有声音，都不像', async () => {
  const alike = async (heard: Float32Array) => (await find(heard, first))[0]?.alike;
  expect(await alike(join(0.3, speak(1, { seconds: 1.2, pitch: 1.12 }), 1))).toBeLessThan(0.6);
  for (const seed of [3, 4, 5]) expect(await alike(speak(seed, { seconds: 5 }))).toBeLessThan(0.6);
  expect(await alike(worsen(new Float32Array(48_000), { noise: 0.1 }))).toBeLessThan(0.4);
  expect(await alike(new Float32Array(48_000))).toBe(0);
});

test('比视频还长的录音、空的录音，不出错，只是不像', async () => {
  const [long, empty] = await find(speak(6, { seconds: 1 }), second, new Float32Array(16_000));
  expect(long?.alike).toBeLessThan(0.6);
  expect(empty?.alike).toBe(0);
});

test('15 秒的视频、好几句台词，几秒之内算完，途中别的事照样能做', async () => {
  const lines = Array.from({ length: 6 }, (_, index) => speak(20 + index, { seconds: 1.8 }));
  const heard = join(1, ...lines.flatMap((line) => [line, 0.3]), 1.2);
  let [last, longest] = [performance.now(), 0];
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 1);
  const start = performance.now();
  const places = await find(heard, ...lines);
  clearInterval(timer);
  expect(places.every(({ alike }) => alike > 0.9)).toBe(true);
  expect(performance.now() - start).toBeLessThan(10_000);
  expect(longest).toBeLessThan(500);
});

test('从视频里取声音：时间和画面一样，声音开始得晚的前面补静音；没有声音时说没有', async () => {
  const picture = ['-f', 'lavfi', '-i', 'color=c=teal:s=64x64:r=25:d=4'];
  const encode = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
  const late = pathOf(directory, 'late.mp4');
  const sound = await save(first);
  await runFfmpeg(
    [...picture, '-itsoffset', '1.5', '-i', sound, ...encode, '-c:a', 'aac', '-ar', '44100'],
    late,
  );
  const output = pathOf(directory, 'sound.wav');
  expect(await extractSound(late, output)).toBe(true);
  const [place] = (await findVoices(output, [sound])).places;
  // AAC 开头会多出一点，留 40 毫秒，也就是一帧。
  expect(Math.abs((place?.startMs ?? 0) - 1500)).toBeLessThanOrEqual(40);

  const mute = pathOf(directory, 'mute.mp4');
  await runFfmpeg([...picture, ...encode], mute);
  expect(await extractSound(mute, pathOf(directory, 'none.wav'))).toBe(false);
});

/** 台词里没有写、配音时加进去的一声笑。 */
const laugh = speak(70, { seconds: 0.7, pitch: 1.9 });
const talk = join(first, 0.1, second);
describe('配音里加了一声笑', () => {
  const search = async (heard: Float32Array, clip: Float32Array, places?: number[]) => {
    const found = await findVoices(
      await save(heard),
      [await save(clip)],
      undefined,
      places && [places],
    );
    return { place: found.places[0], kind: heardAs({ ...found.places[0] } as HeardLine) };
  };

  test('视频原样留着：就是我们的录音，和没有加的一样', async () => {
    const clip = join(talk, 0.15, laugh);
    const { place, kind } = await search(join(0.8, clip, 0.5), clip, [1]);
    expect(kind).toBe('whole');
    expect(place).toMatchObject({ startMs: near(800), missedMs: 0 });
  });

  test.each([
    ['开头', [0], join(laugh, 0.15, talk), join(0.8, talk, 0.5)],
    ['中间', [0.43], join(first, 0.15, laugh, 0.15, second), join(0.8, first, 0.3, second, 0.5)],
    ['最后', [1], join(talk, 0.15, laugh), join(0.8, talk, 0.5)],
  ])('视频里没有%s那一声：台词都在，不算没有说完', async (_name, places, clip, heard) => {
    expect((await search(heard, clip)).kind).not.toBe('whole');
    const { place, kind } = await search(heard, clip, places);
    expect(kind).toBe('whole');
    // 块有 0.3 秒长，挨着那一声的停顿可能也算进来。
    expect(place?.startMs).toSatisfy((ms: number) => ms >= 600 && ms <= 850);
    const talking = (talk.length / 16_000) * 1000;
    expect(place?.endMs).toEqual(expect.closeTo(800 + talking, -3));
  });

  test('少的是话，或者全都不一样，照旧说出来', async () => {
    const clip = join(laugh, 0.15, talk);
    const cut = join(0.8, laugh, 0.15, first);
    expect((await search(cut, clip, [0])).kind).toBe('partial');
    expect((await search(join(0.8, speak(40, { seconds: 3 })), clip, [0])).kind).toBe('different');
    const short = speak(3, { seconds: 0.8 });
    expect((await search(join(0.5, speak(41)), short, [1])).kind).toBe('different');
  });
});
