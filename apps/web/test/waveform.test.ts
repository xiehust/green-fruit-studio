import { expect, test } from 'vitest';
import { toPeaks } from '../src/shot/waveform.ts';

test('按声音的大小分成几份，最响的是 1；几乎没有声音的不放大', () => {
  const samples = new Float32Array(400);
  samples.fill(0.25, 100, 200);
  samples.fill(-0.5, 200, 300);
  expect(toPeaks(samples, 4)).toEqual([0, 0.5, 1, 0]);
  const quiet = toPeaks(new Float32Array(400).fill(0.01), 4);
  expect(Math.max(...quiet)).toBeLessThan(0.02);
  expect(toPeaks(new Float32Array(2).fill(1), 4)).toHaveLength(4);
  expect(toPeaks(new Float32Array(0), 4)).toEqual([0, 0, 0, 0]);
});
