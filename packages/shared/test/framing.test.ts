import { expect, test } from 'vitest';
import { type AspectRatio, fillsFrame } from '../src/index.ts';

const fills = (size: string, aspectRatio: AspectRatio) => {
  const [width = 0, height = 0] = size.split('x').map(Number);
  return fillsFrame({ width, height }, aspectRatio);
};

test('和成片的比例只差一点点的铺满，差得多的整个放进去', () => {
  for (const size of ['1920x1080', '1280x720', '1344x768', '1248x704', '832x480', '1280x704']) {
    expect(fills(size, '16:9'), size).toBe(true);
    const tall = size.split('x').reverse().join('x');
    expect(fills(tall, '9:16'), tall).toBe(true);
    // 横的放进竖的，竖的放进横的，都不能裁。
    expect(fills(size, '9:16'), size).toBe(false);
    expect(fills(tall, '16:9'), tall).toBe(false);
  }
  for (const size of ['1024x768', '1000x1000', '2560x1080', '1408x768', '1344x720']) {
    expect(fills(size, '16:9'), size).toBe(false);
  }
});

test('还不知道多大的，不裁', () => {
  expect(fillsFrame({ width: 0, height: 0 }, '16:9')).toBe(false);
});
