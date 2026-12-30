import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as pathOf } from 'node:path';
import { type HeardLine, isRespoken } from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { join, speak, toWav, worsen } from '../../../test/support/voice.ts';
import { findRespoken, findVoices } from '../src/index.ts';

let directory = '';
beforeAll(async () => {
  directory = await mkdtemp(pathOf(tmpdir(), 'green-fruit-respoken-'));
});
afterAll(() => rm(directory, { recursive: true, force: true }));

async function save(samples: Float32Array): Promise<string> {
  const path = pathOf(directory, `${crypto.randomUUID()}.wav`);
  await writeFile(path, toWav(samples));
  return path;
}
const find = async (heard: Float32Array, ...clips: Float32Array[]) =>
  findRespoken(await save(heard), await Promise.all(clips.map(save)));
type Found = Awaited<ReturnType<typeof find>>;
const isFound = (lines: Found) =>
  lines?.every((respoken) => isRespoken({ respoken } as HeardLine)) ?? false;
const near = (ms: number) => expect.toSatisfy((value: number) => Math.abs(value - ms) <= 80);

/*
 * 照真的那一条造的：两句录音约 3.8 秒和 1.8 秒。视频里第一句从 0.32 秒说到 4.81 秒，拉长了，停顿也长了；第二句从
 * 6.05 秒说到 7.87 秒，比我们排的晚了 1.3 秒。
 */
const [first, second] = [speak(1, { seconds: 3.8 }), speak(2, { seconds: 1.8 })];
const again = speak(1, { seconds: 3.8, pace: 1.15, pause: 1.4, pitch: 1.04 });
const slower = again.length / 16_000;
const after = 6.05 - 0.32 - slower;
const other = speak(2, { seconds: 1.8, pitch: 0.97, pace: 1.02 });
/** 最后面没有一点空的。 */
const untilEnd = other.slice(
  0,
  other.findLastIndex((one) => Math.abs(one) > 0.05),
);
const video = join(0.32, again, after, other, 0.3);

test('照着重新说了一遍，第一句拉长了，第二句晚了 1.3 秒：认得出来，开口和说完的时间都对', async () => {
  const found = await find(video, first, second);
  expect(isFound(found)).toBe(true);
  expect(found).toMatchObject([
    { startMs: near(320), endMs: near((0.32 + slower) * 1000) },
    { startMs: near(6050), endMs: near(7870) },
  ]);
  // 按波形找不到第一句，所以才要这样认。
  const { places } = await findVoices(await save(video), [await save(first), await save(second)]);
  expect(places[0]?.alike).toBeLessThan(0.65);
});

test('小声、有轻轻的杂音，照样认得出来', async () => {
  const found = await find(worsen(video, { volume: 0.4, noise: 0.003 }), first, second);
  expect(isFound(found)).toBe(true);
  expect(found?.[1]).toMatchObject({ startMs: near(6050) });
});

/** 不是说话的一声，例如喘气，或者碰到了什么。 */
const thud = worsen(new Float32Array(6400), { noise: 0.3 });

test('话说完之后、开口之前，另外响了不到半秒：不算进台词，记下响了多久', async () => {
  const after1 = await find(join(0.32, again, 0.2, thud, 0.7, other, 0.3), first, second);
  expect(isFound(after1)).toBe(true);
  expect(after1).toMatchObject([
    { endMs: near((0.32 + slower) * 1000), extraMs: expect.closeTo(400, -2) },
    { startMs: near((0.32 + slower + 1.3) * 1000), extraMs: 0 },
  ]);
  const before = await find(join(0.2, thud, 0.5, again, 1, other, 0.3), first, second);
  expect(isFound(before)).toBe(true);
  expect(before).toMatchObject([{ startMs: near(1100), extraMs: expect.closeTo(400, -2) }, {}]);
});

/** 从第一句的中间剪掉 0.4 秒。连着缺的不长，要看断断续续缺了多少。 */
const short = join(again.slice(0, 0.8 * 16_000), again.slice(1.2 * 16_000));

test.each([
  ['第二句说的是别的话', join(0.32, again, after, speak(30, { seconds: 1.8 }), 0.3)],
  ['少了第二句', join(0.32, again, 3)],
  ['后面多说了一句', join(video, 0.5, speak(31, { seconds: 1.5 }), 0.3)],
  ['中间多说了一句', join(0.32, again, 0.4, speak(32, { seconds: 1.5 }), 0.4, other, 0.3)],
  ['先后反了', join(0.32, other, 1, again, 0.3)],
  ['第一句中间少了几个字', join(0.32, short, 1.2, other, 0.3)],
  ['第二句说到一半就完了', join(0.32, again, after, other.slice(0, 16_000))],
  ['第二句最后一个字被切掉', join(0.32, again, after, other.slice(0, -0.35 * 16_000))],
  ['一直说到视频最后一刻，不知道说完没有', join(0.32, again, after, untilEnd)],
])('不能认错：%s', async (_, heard) => {
  expect(isFound(await find(heard, first, second))).toBe(false);
});

test('没有声音、只有杂音：不出错，也不当成台词', async () => {
  expect(await find(new Float32Array(48_000), first)).toBeNull();
  expect(await find(video, new Float32Array(16_000))).toBeNull();
  expect(isFound(await find(worsen(new Float32Array(64_000), { noise: 0.1 }), first))).toBe(false);
});

/** 台词里没有写、配音时加进去的一声笑，视频里没有照着念出来。 */
const laugh = speak(70, { seconds: 0.7, pitch: 1.9 });
test.each([
  ['开头，视频里没有', [0], join(laugh, 0.2, first), join(0.32, again, 0.5)],
  ['最后，视频里没有', [1], join(first, 0.2, laugh), join(0.32, again, 0.5)],
])('配音里加了一声笑，在%s：照样认得出是同样的话', async (_name, places, clip, heard) => {
  const paths = [await save(clip), await save(second)];
  const all = await save(join(heard, 0.5, other, 0.3));
  const found = await findRespoken(all, paths, undefined, [places, []]);
  expect(isFound(found)).toBe(true);
  expect(found?.[0]).toMatchObject({ extraMs: 0 });
});

test('视频里说的是别的话，不因为配音里有笑声就放过', async () => {
  const wrong = await save(join(0.32, speak(30, { seconds: 3.8 }), 0.5, other, 0.3));
  const paths = [await save(join(first, 0.2, laugh)), await save(second)];
  expect(isFound(await findRespoken(wrong, paths, undefined, [[1], []]))).toBe(false);
});
