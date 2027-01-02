import { z } from 'zod';
import { BUDGET_LIMIT_MAX_CENTS } from './works.ts';

/** 给多少、到什么时候。用自己的机器不收钱，本来就不用问，所以不在里面。 */
export const allowanceTermsSchema = z.strictObject({
  cents: z.int().min(1, '请填写额度').max(BUDGET_LIMIT_MAX_CENTS, '额度过大'),
  /** 没有期限为 null。 */
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
});
export type AllowanceTerms = z.input<typeof allowanceTermsSchema>;

/** 页面上看到的那一笔是什么样。 */
const seenAllowanceSchema = z.strictObject({
  id: z.uuid(),
  limitCents: z.int().min(0),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
});
export type SeenAllowance = z.input<typeof seenAllowanceSchema>;
export const seenOf = ({ id, limitCents, expiresAt }: Allowance): SeenAllowance => ({
  ...{ id, limitCents, expiresAt },
});

/** 给一笔，或者改现在这一笔：cents 是一共多少，用掉的也算在里面。 */
export const allowanceInputSchema = z.strictObject({
  terms: allowanceTermsSchema,
  /** 别处改过就先看新的。没有时为 null。 */
  seen: seenAllowanceSchema.nullable(),
});
export type AllowanceInput = z.input<typeof allowanceInputSchema>;

/** 一部作品现在能用的额度。 */
export interface Allowance {
  id: string;
  work: { id: string; name: string };
  /** 一共给了多少分。 */
  limitCents: number;
  /** 用掉的。还没有结果的按占用算，退回的已经加回来。 */
  usedCents: number;
  /** 还能花多少：额度剩下的，和作品预算剩下的，取小的那个。不会小于 0。 */
  leftCents: number;
  /** 作品的预算剩得更少，所以 leftCents 是预算剩下的。 */
  isCappedByBudget: boolean;
  /** 里面有几张图因为供应商太忙没有收，可能扣过费，按最坏的占着，所以用掉的可能超过给的。处理好之前不能再花。 */
  busyJobs: number;
  expiresAt: string | null;
  grantedBy: string;
  grantedAt: string;
}
