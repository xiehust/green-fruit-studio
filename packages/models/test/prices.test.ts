import { modeOf, SPEECH_MODEL } from '@green-fruit/models';
import { expect, test } from 'vitest';
import { H3 } from './fixtures.ts';

test.each([
  ['', 0, 0],
  ['好', 2, 1],
  ['你好。', 5, 1],
  ['OK 好', 5, 1],
  ['字'.repeat(142), 284, 10],
  ['字'.repeat(143), 286, 11],
  // 官方价：每万字符 3.5 元。
  ['字'.repeat(5000), 10_000, 350],
  ['a'.repeat(10_000), 10_000, 350],
])('配音按字符计费，汉字算 2 个，不足一分按一分算（%#）', (text, characters, cents) => {
  expect(SPEECH_MODEL.characters(text)).toBe(characters);
  expect(SPEECH_MODEL.cents(characters)).toBe(cents);
});

test.each([
  [5, 0, 250],
  [5, 5, 250],
  [5, 6, 270],
  [4, 9, 280],
  [15, 9, 830],
])('视频 %d 秒、%d 张图是 %d 分：每秒 0.5 元，超过 5 张后每张 0.2 元', (seconds, images, cents) => {
  expect(modeOf(H3, null).cents({ seconds, images })).toBe(cents);
});
