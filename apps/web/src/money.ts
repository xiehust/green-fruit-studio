import type { Job, Spending } from '@green-fruit/shared';
import { spentCents } from '@green-fruit/shared';

/** 金额，总是两位小数，方便比较。 */
export const formatYuan = (cents: number) => `${(cents / 100).toFixed(2)} 元`;

/** 凡是显示模拟的金额，都要带上这句。 */
export const SIMULATED_NOTE = '模拟，没有花钱';

const withNote = (text: string, simulated: boolean) =>
  simulated ? `${text}（${SIMULATED_NOTE}）` : text;

export const formatPrice = (cents: number, simulated: boolean) =>
  withNote(formatYuan(cents), simulated);

/** 一个任务的费用现在算在哪里。 */
export function describeCost({ costState, costCents, simulated }: Job): string {
  if (costState === 'released') return '没有花费，预算已释放';
  const label = costState === 'reserved' ? '占用预算' : '花费';
  return withNote(`${label} ${formatYuan(costCents)}`, simulated);
}

/** 花费的简短写法，占用中的另外说明。 */
export function describeSpending(spending: Spending, simulated: boolean): string {
  const { reservedCents } = spending;
  const reserved = reservedCents > 0 ? `，其中 ${formatYuan(reservedCents)} 还在占用` : '';
  return withNote(`${formatYuan(spentCents(spending))}${reserved}`, simulated);
}
