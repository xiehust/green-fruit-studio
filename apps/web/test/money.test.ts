import { expect, test } from 'vitest';
import { describeShots, formatPrice } from '../src/money.ts';

const none = { reservedCents: 0, settledCents: 0 };
const spent = (cents: number) => ({ reservedCents: 0, settledCents: cents });

test('一集的花费写明只算视频和配音；没有花过时不写成没有花钱，出图可能花了', () => {
  expect(describeShots({ simulated: none, real: none })).toBe('视频和配音还没有花费');
  expect(describeShots({ simulated: spent(250), real: none })).toBe(
    '视频和配音：花费 2.50 元（模拟，没有花钱）',
  );
  expect(describeShots({ simulated: spent(250), real: spent(150) })).toBe(
    '视频和配音：真实花费 1.50 元；花费 2.50 元（模拟，没有花钱）',
  );
});

test('不另外计费由模型定，不看金额：要花钱的全部取消之后也是 0，不能写成不收钱', () => {
  expect(formatPrice(0, false)).toBe('0.00 元');
  expect(formatPrice(250, false)).toBe('2.50 元');
  expect(formatPrice(0, false, true)).toBe('不另外计费');
  expect(formatPrice(0, true)).toBe('0.00 元（模拟，没有花钱）');
});
