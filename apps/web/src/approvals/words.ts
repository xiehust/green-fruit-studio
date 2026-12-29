import type { Approval, ApprovalItem, ApprovalSummary } from '@green-fruit/shared';
import { formatYuan } from '../money.ts';
import type { Tone } from '../ui/Badge.tsx';

/** 一份一共多少钱。 */
export const describeTotal = ({ kind, cents, free }: ApprovalSummary): string =>
  kind === 'cancel' ? '不花钱' : free ? '不另外收费' : formatYuan(cents);

/** 批准页的标题，先说钱，例如“花 3.00 元，做 2 个视频”。 */
export const titleOf = (approval: ApprovalSummary): string =>
  approval.free
    ? `${approval.what}，${describeTotal(approval)}`
    : `花 ${formatYuan(approval.cents)}，${approval.what}`;

/** 现在怎么样了。 */
export function lookOf({ status, isExpired, fromAllowance, maybeDone }: ApprovalSummary): {
  text: string;
  tone?: Tone;
} {
  switch (status) {
    case 'approved':
      return { text: fromAllowance ? '从额度里花的' : '批准了', tone: 'ok' };
    case 'declined':
      return { text: '没有批准' };
    case 'withdrawn':
      return { text: 'agent 撤回了' };
    case 'void':
      return maybeDone ? { text: '要核对', tone: 'warn' } : { text: '作废了' };
    default:
      return isExpired ? { text: '过了 24 小时，作废了' } : { text: '等你批准', tone: 'warn' };
  }
}

/** 恢复备份之后，不确定的是什么。 */
export const describeUnsure = ({ kind, free }: ApprovalSummary): string =>
  kind === 'cancel' ? '不确定有没有取消过' : free ? '不确定做没做过' : '不确定有没有花过钱';

/** 批准的按钮上写什么。花钱的写清金额。 */
export const approveLabel = ({ kind, free, cents }: Approval): string =>
  kind === 'cancel' ? '批准取消' : free ? '批准，不另外收费' : `批准，花 ${formatYuan(cents)}`;

/** 一项多少钱。 */
export const describeItemCost = (
  { simulated, free, cents }: ApprovalItem,
  kind: Approval['kind'],
): string =>
  kind === 'cancel' ? '不花钱' : simulated ? '模拟' : free ? '不另外收费' : formatYuan(cents);

export interface ModelTotal {
  model: string;
  kind: 'paid' | 'free' | 'simulated';
  items: number;
  cents: number;
}
/** 用了哪几个模型，各多少钱。项很多时先看它。 */
export function totalsOf(items: readonly ApprovalItem[]): ModelTotal[] {
  const totals = new Map<string, ModelTotal>();
  for (const { modelLabel: model, simulated, free, cents } of items) {
    const kind = simulated ? 'simulated' : free ? 'free' : 'paid';
    const key = `${kind} ${model}`;
    const total = totals.get(key) ?? { model, kind, items: 0, cents: 0 };
    totals.set(key, { ...total, items: total.items + 1, cents: total.cents + cents });
  }
  return [...totals.values()];
}
export const describeBilling = ({ kind, cents }: ModelTotal): string =>
  kind === 'paid'
    ? `真的花钱，${formatYuan(cents)}`
    : kind === 'free'
      ? '你自己的机器，不另外收费'
      : '模拟，不花钱';
