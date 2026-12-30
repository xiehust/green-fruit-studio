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

test.each([1, 2, 3, 4])('有人说话认得出来，被打斗声盖着也认得出（第 %i 段）', (seed) => {
  const voice = half(join(0.5, speak(seed, { seconds: 3 }), 1));
  expect(listenForTalking(voice).talkMs).toBeGreaterThan(600);
  expect(listenForTalking(add(voice, add(clangs, noise(0.05)))).talkMs).toBeGreaterThan(300);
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
