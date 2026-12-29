import type { VideoModelOption } from '@green-fruit/shared';
import { formatYuan } from '../money.ts';
import { useConfirm } from '../ui/Dialog.tsx';

const keyOf = (workId: string) => `real-model:${workId}`;

/** 只记在这个浏览器里。记不住也没有关系，下次再问一遍。 */
const isConfirmed = (workId: string) => {
  try {
    return localStorage.getItem(keyOf(workId)) !== null;
  } catch {
    return false;
  }
};
const remember = (workId: string) => {
  try {
    localStorage.setItem(keyOf(workId), 'yes');
  } catch {
    // 浏览器不让存，就每次都问。
  }
};

/**
 * 一部作品第一次换成会真的花钱的模型时，明确确认一次：以前为模拟设的预算上限，从这时起就是真钱的
 * 上限。返回一个函数，不同意时得到 false。
 */
export function useRealModelConfirm(workId: string, limitCents: number | null) {
  const confirm = useConfirm();
  return async (model: VideoModelOption | undefined): Promise<boolean> => {
    if (!model || model.simulated || isConfirmed(workId)) return true;
    const limit =
      limitCents === null
        ? '这部作品还没有设置预算上限，设好之后才能生成。'
        : `这部作品的预算上限是 ${formatYuan(limitCents)}，从现在起也是真实花费的上限，之前模拟的花费不算在内。想少花一些，请先到作品设置里改小。`;
    const agreed = await confirm({
      title: `${model.label} 会真的花钱，要用它吗？`,
      body: `每生成一次，都会从供应商账户扣钱。${limit}`,
      confirm: `用 ${model.label}`,
    });
    if (agreed) remember(workId);
    return agreed;
  };
}
