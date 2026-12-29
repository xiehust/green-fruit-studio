import { expect, test } from 'vitest';
import { describeShots } from '../src/money.ts';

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
