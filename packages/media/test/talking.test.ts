import { expect, test } from 'vitest';
import { createRandom } from '../../../test/support/random.ts';
import { join, speak } from '../../../test/support/voice.ts';
import { listenForTalking } from '../src/talking.ts';

/** 合成的声音是每秒 16000 个采样，这里要 8000 个：先平均再隔一个取一个。 */
const half = (samples: Float32Array) =>
  Float32Array.from(
    { length: Math.floor(samples.length / 2) },
    (_, at) => ((samples[at * 2] ?? 0) + (samples[at * 2 + 1] ?? 0)) / 2,
  );
const make = (seconds: number, at: (time: number) => number) =>
  Float32Array.from({ length: seconds * 8000 }, (_, index) => at(index / 8000));
const noise = (level: number, seed = 5) => {
  const random = createRandom(seed);
  return make(5, () => (random.next() - 0.5) * 2 * level);
};
/** 隔一会儿砸一下：一声闷响，加上几个不变的音，像金属相碰。 */
const clangs = make(5, (time) => {
  const since = time % 0.8;
  const tone = [523, 1410, 2233].reduce((sum, hz) => sum + Math.sin(2 * Math.PI * hz * since), 0);
  return 0.2 * tone * Math.exp(-since * 6);
});
const add = (a: Float32Array, b: Float32Array) => a.map((one, at) => one + (b[at] ?? 0));

test.each([2, 3, 4, 5])('有人说话认得出来，底下有风声和打斗声也认得出（第 %i 段）', (seed) => {
  const voice = half(join(0.5, speak(seed, { seconds: 3 }), 1));
  expect(listenForTalking(voice).talkMs).toBeGreaterThan(1000);
  const fight = add(clangs, noise(0.05)).map((one) => one * 0.4);
  expect(listenForTalking(add(voice, fight)).talkMs).toBeGreaterThan(500);
});

/** 从嘴里出来的一声：几个泛音，音高从 from 到 to，两头渐弱。at 和 seconds 是什么时候、多长。 */
const cry = (at: number, seconds: number, from: number, to: number) => {
  let phase = 0;
  return make(5, (time) => {
    const progress = (time - at) / seconds;
    if (progress < 0 || progress > 1) return 0;
    phase += (2 * Math.PI * (from + (to - from) * progress)) / 8000;
    const tone = [1, 2, 3, 4, 5, 6].reduce((sum, n) => sum + Math.sin(n * phase) / n, 0);
    return 0.2 * tone * Math.sin(Math.PI * progress);
  });
};
const all = (...sounds: Float32Array[]) => sounds.reduce(add, noise(0.02));

test.each([
  ['连着怒吼三声', all(cry(0.2, 1.2, 160, 260), cry(1.7, 1.4, 240, 150), cry(3.5, 1.2, 130, 210))],
  ['惨叫', all(cry(0.5, 1.8, 420, 700), cry(2.6, 1.5, 650, 380))],
  [
    '哈哈大笑',
    all(...Array.from({ length: 12 }, (_, at) => cry(0.3 + at * 0.24, 0.16, 250 - at * 5, 200))),
  ],
  [
    '打斗里一声一声短促地喊',
    add(clangs, all(...[0.2, 1.3, 2.5, 3.8].map((at) => cry(at, 0.25, 180, 240)))),
  ],
  [
    '喘气',
    noise(0.3).map((one, at) => one * Math.max(0, Math.sin((2 * Math.PI * at) / 8000 / 0.9))),
  ],
  ['山谷里嗡嗡的风声', all(cry(0, 2.4, 262, 276), cry(2.4, 2.4, 276, 262))],
])('%s，不当成说话', (_name, sound) => {
  expect(listenForTalking(sound)).toEqual({ talkMs: 0, isSilent: false });
});

test('边吼边说话，还是认得出有人说话', () => {
  const voice = half(join(1.8, speak(3, { seconds: 3 }), 0.2));
  expect(listenForTalking(add(voice, cry(0.1, 1.4, 160, 260))).talkMs).toBeGreaterThan(1000);
});

test('风声、脚步和金属相碰不当成说话', () => {
  const steps = noise(0.3).map((one, at) => one * Math.exp(-((at / 8000) % 0.4) * 30));
  for (const sound of [noise(0.2), steps, clangs, add(clangs, add(steps, noise(0.05)))]) {
    expect(listenForTalking(sound)).toEqual({ talkMs: 0, isSilent: false });
  }
});

test('喊一声不算说话；全是静音的认得出来', () => {
  const shout = make(1, (time) => 0.3 * Math.sin(2 * Math.PI * (200 * time + 60 * time * time)));
  expect(listenForTalking(add(noise(0.05), shout)).talkMs).toBe(0);
  expect(listenForTalking(new Float32Array(40_000))).toEqual({ talkMs: 0, isSilent: true });
  expect(listenForTalking(new Float32Array(0)).isSilent).toBe(true);
});
