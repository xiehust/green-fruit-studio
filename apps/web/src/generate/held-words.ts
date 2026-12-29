import type { HeldCancellation } from '@green-fruit/shared';
import { formatYuan } from '../money.ts';

/** 取消停下的几个之后，每一个怎么样了，一行一种。没有取消到的写明钱会不会花。 */
export function describeCancellation(
  done: Omit<HeldCancellation, 'held'>,
  /** 状态不明的去哪里处理。 */
  where = '在下面“等你处理”里',
): string[] {
  const { cancelled, submitting, submitted, submittedCents, unknown, ended } = done;
  return [
    cancelled > 0 ? `取消了 ${cancelled} 个，预算已经释放。` : '一个都没有取消到。',
    submitted > 0 &&
      `${submitted} 个已经交上去了，取消不了，花费照算，一共 ${formatYuan(submittedCents)}。`,
    submitting > 0 &&
      `${submitting} 个正好在提交，已经记下要取消：没有交成就取消，交成了会照常生成并扣费，弄不清的会请你决定。`,
    unknown > 0 && `${unknown} 个不确定有没有交上去、有没有扣费，${where}。`,
    ended > 0 && `${ended} 个之前已经取消，或者没有做成。`,
  ].filter((line) => line !== false);
}
