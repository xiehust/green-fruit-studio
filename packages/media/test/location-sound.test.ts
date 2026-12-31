import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import type { ExportCue } from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createRandom } from '../../../test/support/random.ts';
import { join, speak, toWav, worsen } from '../../../test/support/voice.ts';
import { measureLoudness, readSamples } from '../src/audio-video.ts';
import {
  findSpoken,
  keepOnlyField,
  muteSpans,
  prepareBed,
  spokenIn,
} from '../src/location-sound.ts';
import { mixSound } from '../src/mix.ts';

let directory = '';
beforeAll(async () => {
  directory = await mkdtemp(path(tmpdir(), 'green-fruit-location-'));
});
afterAll(() => rm(directory, { recursive: true, force: true }));
const save = async (name: string, samples: Float32Array) => {
  const file = path(directory, name);
  await writeFile(file, toWav(samples));
  return file;
};
const hiss = (seconds: number, level: number) => {
  const random = createRandom(3);
  return Float32Array.from({ length: seconds * 16_000 }, () => (random.next() - 0.5) * 2 * level);
};
const signal = new AbortController().signal;
const peak = (samples: Float32Array) =>
  samples.reduce((most, one) => Math.max(most, Math.abs(one)), 0);

test('量出哪几段在说话：字和字中间不断开，停半秒以上的分开；很轻的人声也认得；没有声音的没有', async () => {
  const voice = join(0.6, speak(3, { seconds: 1.5 }), 0.8, speak(5, { seconds: 1 }), 1.1);
  const spans = await findSpoken(await save('voice.wav', voice));
  expect(spans).toHaveLength(2);
  expect(Math.abs((spans[0]?.startMs ?? 0) - 600)).toBeLessThan(40);
  expect(spans[1]?.startMs).toBeGreaterThan(2700);
  const quiet = spokenIn(worsen(voice, { volume: 0.1 }), 16_000);
  expect(quiet).toHaveLength(2);
  expect(Math.abs((quiet[0]?.startMs ?? 0) - (spans[0]?.startMs ?? 0))).toBeLessThan(40);
  expect(spokenIn(new Float32Array(16_000), 16_000)).toEqual([]);
  // 编码留下的“嗒”一下不算。
  const click = new Float32Array(16_000);
  click[8000] = 0.3;
  expect(spokenIn(click, 16_000)).toEqual([]);
});

test('只留下补出来的：人声那几段一点都不剩，两头渐变，别处一个采样都不动', async () => {
  const output = path(directory, 'field.wav');
  await keepOnlyField(await save('hiss.wav', hiss(4, 0.2)), output, [
    { startMs: 1000, endMs: 2000 },
  ]);
  const samples = await readSamples(output, 48_000, { channels: 2 });
  const at = (from: number, to: number) => samples.slice(from * 96_000, to * 96_000);
  expect(peak(at(1, 2))).toBe(0);
  expect(peak(at(0, 0.9))).toBeGreaterThan(0.1);
  expect(peak(at(2.1, 4))).toBeGreaterThan(0.1);
  const flat = new Float32Array(96_000 * 2).fill(1);
  muteSpans(flat, [{ startMs: 500, endMs: 600 }]);
  expect(flat[Math.round(0.47 * 48_000) * 2]).toBeCloseTo(0.5, 1);
  expect([flat[0], flat.at(-1)]).toEqual([1, 1]);
});

test('环境声统一响度，太响和太轻的都一样；全是静音的不要', async () => {
  for (const level of [0.4, 0.01]) {
    const output = path(directory, `bed-${level}.wav`);
    expect(await prepareBed(await save('raw.wav', hiss(6, level)), output)).toBe(true);
    expect(Math.abs(((await measureLoudness(['-i', output])) ?? 0) + 28)).toBeLessThan(0.6);
    expect((await readSamples(output, 48_000)).length / 48_000).toBeCloseTo(5.4, 1);
  }
  const silent = await save('silent.wav', new Float32Array(16_000 * 3));
  expect(await prepareBed(silent, path(directory, 'none.wav'))).toBe(false);
});

test('混音照折线变化音量，跨过分段的地方也接得上', async () => {
  const tone = await save('one.wav', new Float32Array(16_000 * 14).fill(0.5));
  const cue: ExportCue = {
    ...{ key: '环境声', mediaId: 'tone', startMs: 0, endMs: 14_000, offsetMs: 0, lengthMs: 14_000 },
    ...{ isCut: true, layer: 'bed', shotIds: [] },
    levels: [
      { atMs: 0, level: 0 },
      { atMs: 1000, level: 1 },
      { atMs: 9000, level: 1 },
      { atMs: 11_000, level: 0.2 },
    ],
  };
  const output = path(directory, 'mixed.f32');
  const plan = { cues: [cue], music: null, durationMs: 14_000 };
  await mixSound(plan, () => tone, output, signal);
  const { readFile } = await import('node:fs/promises');
  const bytes = await readFile(output);
  const mixed = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  const at = (seconds: number) => (mixed[Math.round(seconds * 48_000) * 2] ?? 0) / 0.5;
  for (const [seconds, level] of [
    [0.5, 0.5],
    [5, 1],
    [9.999, 0.6],
    [10.001, 0.6],
    [12, 0.2],
  ] as const) {
    expect(Math.abs(at(seconds) - level)).toBeLessThan(0.01);
  }
});
