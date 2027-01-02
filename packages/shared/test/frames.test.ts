import { expect, test } from 'vitest';
import { createRandom } from '../../../test/support/random.ts';
import {
  closestFrameRate,
  exactLength,
  FRAME_RATES,
  frameAt,
  frameRateOf,
  msOfFrame,
  toFrame,
} from '../src/index.ts';

test('第几帧换成毫秒再换回来，还是那一帧', () => {
  for (const rate of FRAME_RATES) {
    for (let frame = 0; frame < 5000; frame += 1) {
      expect(frameAt(msOfFrame(frame, rate), rate)).toBe(frame);
      expect(toFrame(msOfFrame(frame, rate), rate)).toBe(msOfFrame(frame, rate));
    }
  }
});

test('几百个镜头接起来，用准的长度加，一帧都不差；取整过的直接加就会差出去', () => {
  const random = createRandom(7);
  for (const rate of FRAME_RATES) {
    // 都是余一帧的，取整的方向都一样，差得最快。
    const frames = Array.from({ length: 300 }, () => 3 * (4 + random.int(36)) + 1);
    const total = frames.reduce((sum, one) => sum + one, 0);
    const lengths = frames.map((one) => msOfFrame(one, rate));
    const exact = lengths.reduce((sum, ms) => sum + exactLength(ms, rate), 0);
    expect(frameAt(Math.round(exact), rate)).toBe(total);
    if (rate === 24) {
      const rounded = lengths.reduce((sum, ms) => sum + ms, 0);
      expect(Math.abs(frameAt(rounded, rate) - total)).toBeGreaterThan(1);
    }
  }
  // 镜头写好的时长只有一位小数，不是整整几帧的，照写的算。
  expect(exactLength(5300, 24)).toBe(5300);
  expect(exactLength(42, 24)).toBeCloseTo(41.667, 2);
});

test('一集照放得最久的那一种帧数来；没有视频时是 25', () => {
  expect([23.976, 24, 25, 29.97, 30, 50, 59.94, 60].map(closestFrameRate)).toEqual([
    24, 24, 25, 30, 30, 25, 30, 30,
  ]);
  expect(frameRateOf([])).toBe(25);
  const videos = [
    { frameRate: 24, lengthMs: 3000 },
    { frameRate: 25, lengthMs: 5000 },
    { frameRate: 23.976, lengthMs: 2500 },
  ];
  expect(frameRateOf(videos)).toBe(24);
  expect(frameRateOf(videos.slice(0, 2))).toBe(25);
});
