import type { Job, Spending, SpendingByMode } from '@green-fruit/shared';
import { spentCents } from '@green-fruit/shared';

/** 金额，总是两位小数，方便比较。 */
export const formatYuan = (cents: number) => `${(cents / 100).toFixed(2)} 元`;

/** 文件多大，只要个大概。 */
export const formatBytes = (bytes: number) =>
  bytes < 1024 ** 3
    ? `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
    : `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/** 凡是显示模拟的金额，都要带上这句。 */
export const SIMULATED_NOTE = '模拟，没有花钱';

/** 用自己部署的模型时，在选模型和提交的地方写明。 */
export const FREE_NOTE = '按你自己的机器计时，studio 不另外计费';

const withNote = (text: string, simulated: boolean) =>
  simulated ? `${text}（${SIMULATED_NOTE}）` : text;

/** free：用自己部署的模型。要由模型来定，不能看金额是不是 0：要花钱的全部取消之后也是 0。 */
export const formatPrice = (cents: number, simulated: boolean, free = false) =>
  free ? '不另外计费' : withNote(formatYuan(cents), simulated);

/** 一个任务的费用现在算在哪里。 */
export function describeCost({ costState, costCents, simulated, uploaded, free }: Job): string {
  if (uploaded) return '没有花费';
  if (free) return '不另外计费';
  if (costState === 'released') return '没有花费，预算已释放';
  const label = costState === 'reserved' ? '占用预算' : '花费';
  return withNote(`${label} ${formatYuan(costCents)}`, simulated);
}

/** 模拟的和真实的分开写。真实的花过才写。 */
export function describeBoth({ simulated, real }: SpendingByMode): string {
  const parts = [
    ...(spentCents(real) > 0 ? [`真实花费 ${describeSpending(real, false)}`] : []),
    ...(spentCents(simulated) > 0 || spentCents(real) === 0
      ? [`花费 ${describeSpending(simulated, true)}`]
      : []),
  ];
  return parts.join('；');
}

/** 一集里镜头的花费。出图和拆剧本不算在里面，所以写明是哪两样，不能像整部作品没有花钱。 */
export function describeShots(spending: SpendingByMode, isMv = false): string {
  // MV 唱的是歌，没有配音。
  const what = isMv ? '视频' : '视频和配音';
  return spentCents(spending.simulated) + spentCents(spending.real) === 0
    ? `${what}还没有花费`
    : `${what}：${describeBoth(spending)}`;
}

/** 放在列表里的一小段，只写总数。真的花过钱的只写真的，全部的用 describeBoth。没有花过时为空。 */
export function describeBriefly({ simulated, real }: SpendingByMode): string {
  if (spentCents(real) > 0) return formatYuan(spentCents(real));
  return spentCents(simulated) > 0 ? `模拟 ${formatYuan(spentCents(simulated))}` : '';
}

/** 花费的简短写法，占用中的另外说明。 */
export function describeSpending(spending: Spending, simulated: boolean): string {
  const { reservedCents } = spending;
  const reserved = reservedCents > 0 ? `，其中 ${formatYuan(reservedCents)} 还在占用` : '';
  return withNote(`${formatYuan(spentCents(spending))}${reserved}`, simulated);
}
