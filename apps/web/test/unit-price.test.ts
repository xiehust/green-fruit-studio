import { expect, test } from 'vitest';
import { officialPrice, parseUnitPrice, suspectPrice } from '../src/models/unit-price.ts';

const usd = (text: string, rate = '8') =>
  parseUnitPrice(text, '输入单价', { currency: 'usd', rate });

test('按美元填的换算成分：不足一分按一分算，没有小数误差', () => {
  expect(usd('4')).toEqual({ cents: 3200 });
  expect(usd('0.15', '7.1')).toEqual({ cents: 107 });
  expect(usd('0.0001')).toEqual({ cents: 1 });
  expect(usd('0')).toEqual({ cents: 0 });
  expect(usd('')).toEqual({ cents: null });
  expect(parseUnitPrice('4', '输入单价', { currency: 'cny', rate: '乱写' })).toEqual({
    cents: 400,
  });
});

test('美元金额、汇率填得不对时说明是哪一个', () => {
  expect(usd('四')).toMatchObject({ problem: expect.stringContaining('输入单价') });
  expect(usd('4', '')).toMatchObject({ problem: expect.stringContaining('汇率') });
  expect(usd('4', '0')).toMatchObject({ problem: expect.stringContaining('汇率') });
  expect(usd('999999', '999999')).toMatchObject({ problem: '输入单价过大' });
});

test('按模型名认出官方单价，前后的区域、供应商和日期不影响，相近的名字不混', () => {
  const opus = { input: 400, output: 2000 };
  for (const name of [
    'claude-opus-5-6',
    'global.anthropic.claude-opus-5-6',
    'anthropic/claude-opus-5-6',
    'claude-opus-5.6',
    'anthropic/claude-opus-5.6',
    'us.anthropic.claude-opus-5-6-20260901-v1:0',
  ]) {
    expect(officialPrice(name)).toEqual(opus);
  }
  expect(officialPrice('claude-opus-5')).toEqual({ input: 500, output: 2500 });
  expect(officialPrice('my-claude-opus-5-6')).toBeNull();
  expect(officialPrice('claude-opus-5-6-mini')).toBeNull();
  expect(officialPrice('gpt-6.2-sol')).toEqual({ input: 200, output: 1000 });
  expect(officialPrice('gpt-6-2-sol')).toBeNull();
  expect(officialPrice('constructor')).toBeNull();
});

test('把美元当成元填时提醒；填对了、打五折、特意填 0 和没有填的不提醒', () => {
  const check = (input: number | null, output: number | null) =>
    suspectPrice({
      name: 'global.anthropic.claude-opus-5-6',
      inputPerMillionCents: input,
      outputPerMillionCents: output,
    });
  expect(check(500, 2000)).toEqual({ input: 400, output: 2000 });
  expect(check(3200, 2000)).not.toBeNull();
  expect(check(3200, 16_000)).toBeNull();
  expect(check(1400, 7000)).toBeNull();
  expect(check(0, 0)).toBeNull();
  expect(check(null, null)).toBeNull();
});
