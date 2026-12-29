import { isPaidModel, type VideoModelOption } from '@green-fruit/shared';
import { formatYuan } from '../money.ts';
import { useSession } from '../session.tsx';
import { useConfirm } from '../ui/Dialog.tsx';

interface Agreement {
  /** 这一次问过，不是以前同意的。 */
  asked: boolean;
  remember: () => void;
}

/**
 * 一部作品第一次用会真的花钱的模型时，明确确认一次：以前为模拟设的预算上限，从这时起就是真钱的上限。
 * 换模型和提交之前都要问，因为默认的模型可能是别人、或者在别的浏览器里换的。
 *
 * 只记在这个浏览器里，每个账户分开记，连同那时的上限：换了账户、或者上限变高了，就再问一次。
 */
export function useRealModelConfirm(workId: string, limitCents: number | null) {
  const confirm = useConfirm();
  const { user } = useSession();
  const key = `real-model:${workId}:${user.id}`;
  /** 没有设上限时还不能花钱，所以按 0 记，设好之后会再问。 */
  const limit = limitCents ?? 0;
  /**
   * 不同意时返回 null。同意时，真的换好、或者要提交了，再调用 remember 记下来。
   *
   * 提交时还有别的要问，就用 submitting 一起问完，不连着弹两个框：按钮在同一个位置，双击会把两个都点过去。
   */
  return async (
    model: (Parameters<typeof isPaidModel>[0] & Pick<VideoModelOption, 'label'>) | undefined,
    submitting?: { risks: string; confirm: string },
  ): Promise<Agreement | null> => {
    const agreed = readAgreed(key);
    if (!model || !isPaidModel(model) || (agreed !== null && limit <= agreed))
      return { asked: false, remember: () => {} };
    const about =
      limitCents === null
        ? '这部作品还没有设置预算上限，设好之后才能生成。'
        : `这部作品的预算上限是 ${formatYuan(limitCents)}，从现在起也是真实花费的上限，之前模拟的花费不算在内。想少花一些，请先到作品设置里改小。`;
    const isAgreed = await confirm({
      title: `${model.label} 会真的花钱，要用它吗？`,
      body: `每生成一次，都会从供应商账户扣钱。${about}${submitting?.risks ?? ''}`,
      confirm: submitting?.confirm ?? `用 ${model.label}`,
      paid: submitting !== undefined,
    });
    if (!isAgreed) return null;
    return {
      asked: true,
      remember: () => {
        try {
          localStorage.setItem(key, String(limit));
        } catch {
          // 浏览器不让存，就每次都问。
        }
      },
    };
  };
}

/** 同意时的上限。没有问过，或者浏览器不让读时为 null。 */
function readAgreed(key: string): number | null {
  try {
    const stored = localStorage.getItem(key);
    const cents = stored === null ? Number.NaN : Number(stored);
    return Number.isFinite(cents) ? cents : null;
  } catch {
    return null;
  }
}
