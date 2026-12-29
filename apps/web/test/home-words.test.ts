import { expect, test } from 'vitest';
import { describeAmount } from '../src/home/words.ts';

test('作品卡片上的金额：还在占用的写明是占用，不说成花掉的', () => {
  const amount = (reservedCents: number, settledCents: number) =>
    describeAmount({ reservedCents, settledCents });
  expect(amount(0, 0)).toBe('');
  expect(amount(0, 500)).toBe('5.00 元');
  expect(amount(250, 0)).toBe('占用 2.50 元');
  expect(amount(250, 500)).toBe('7.50 元，其中占用 2.50 元');
});
