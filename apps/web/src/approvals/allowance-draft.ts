import type { Allowance, AllowanceTerms } from '@green-fruit/shared';
import { budgetToInput, parseYuan } from '../budget.ts';

/** 表单里填的。 */
export interface AllowanceDraft {
  yuan: string;
  /** 到哪天为止，例如 2026-12-31。没有期限为空。 */
  until: string;
  includesFree: boolean;
}
export const EMPTY_DRAFT: AllowanceDraft = { yuan: '20', until: '', includesFree: false };

/** 主人这里的那一天，不是按世界时间算的。 */
const dayOf = (iso: string) => {
  const at = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
};
export const today = () => dayOf(new Date().toISOString());

export const draftOf = ({ limitCents, expiresAt, includesFree }: Allowance): AllowanceDraft => ({
  yuan: budgetToInput(limitCents),
  until: expiresAt ? dayOf(expiresAt) : '',
  includesFree,
});

/** 换成要提交的。到那一天的最后一刻为止，当天还能用。 */
export function termsOf(
  { yuan, until, includesFree }: AllowanceDraft,
  /** 现在这一笔。日子没有改过的，照原来的时间，一秒都不变。 */
  now: Allowance | null = null,
): { terms: AllowanceTerms } | { problem: string } {
  const amount = parseYuan(yuan, '额度', '20 或 20.50');
  if ('problem' in amount) return amount;
  const cents = amount.cents ?? 0;
  if (cents === 0 && !includesFree) return { problem: '请填写额度' };
  if (until && until < today()) return { problem: '到期的日子已经过了' };
  const isKept = now?.expiresAt && dayOf(now.expiresAt) === until;
  const lastMoment = until ? new Date(`${until}T23:59:59.999`).toISOString() : null;
  const expiresAt = isKept ? now.expiresAt : lastMoment;
  return { terms: { cents, expiresAt, includesFree } };
}

/** 顺手再给一笔时先填好的：期限和自己的机器要不要问，都照原来的。 */
export const draftToAdd = (now: Allowance | null): AllowanceDraft =>
  now ? { ...draftOf(now), yuan: EMPTY_DRAFT.yuan } : EMPTY_DRAFT;

export const describeUntil = ({ expiresAt }: Pick<Allowance, 'expiresAt'>): string =>
  expiresAt ? `到 ${new Date(expiresAt).toLocaleDateString('zh-CN')} 为止` : '没有期限';
