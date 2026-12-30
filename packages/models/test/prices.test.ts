import {
  addCents,
  estimateUsage,
  maxBreakdownCents,
  modeOf,
  SIMULATED_SPEECH,
  textCents,
} from '@green-fruit/models';
import { INTEGER_MAX } from '@green-fruit/shared';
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
  expect(SIMULATED_SPEECH.characters(text)).toBe(characters);
  expect(SIMULATED_SPEECH.cents(characters)).toBe(cents);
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

const PRICE = { inputPerMillionCents: 1_000_000, outputPerMillionCents: 2_000_000 };

test('文字模型的花费：不足一分按一分算；离谱的用量封顶在数据库存得下的金额', () => {
  expect(textCents(PRICE, { inputTokens: 100, outputTokens: 50 })).toBe(200);
  expect(
    textCents({ ...PRICE, inputPerMillionCents: 1 }, { inputTokens: 1, outputTokens: 0 }),
  ).toBe(1);
  expect(textCents(null, { inputTokens: 100, outputTokens: 50 })).toBe(0);
  const absurd = textCents(PRICE, { inputTokens: 3_000_000_000, outputTokens: Number.MAX_VALUE });
  expect(absurd).toBe(INTEGER_MAX);
  expect(addCents([absurd, absurd])).toBe(INTEGER_MAX);
});

test('拆一集最多可能花多少：两次都写到输出上限，第二次还要带上第一次的回答', () => {
  const request = { system: '一'.repeat(500), user: '二'.repeat(500), maxOutputTokens: 10_000 };
  const stored = { ...request, schema: { name: 'breakdown', json: {} } };
  const most = maxBreakdownCents(PRICE, stored);
  // 输入 1200 和 1200 + 10000 + 列出的错误，输出各 10000。
  expect(most).toBeGreaterThanOrEqual(1200 + 11_200 + 2 * 20_000);
  expect(most).toBeLessThan(1200 + 11_200 + 2 * 20_000 + 10_000);
  expect(maxBreakdownCents(null, stored)).toBe(0);
  // 预计的输出也不会超过上限，所以不会比“最多”还多。
  const long = { ...stored, user: '二'.repeat(100_000) };
  expect(estimateUsage(long).outputTokens).toBe(10_000);
  expect(textCents(PRICE, estimateUsage(long))).toBeLessThan(maxBreakdownCents(PRICE, long));
});
