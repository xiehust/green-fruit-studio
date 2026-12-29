import { useState } from 'react';

/** 按下去会买什么。 */
export interface Priced {
  /** 买的是什么、多少钱，变了就要重新看过。 */
  key: string;
  /** 写给人看的，例如“MAGI-2（批量），1.50 元”。 */
  label: string;
}

/**
 * 会花钱的按钮，价格不能自己变了还照样能按：人正要点下去时，刷新、别的窗口的改动、任务做完了，都可能
 * 让它在原来的位置变成另一个价格。变了就先不能按，等人看过、点了“按现在的”再说。
 *
 * basis 是人自己选的那些（选项、改过的内容），它变了，价格跟着变是意料之中的，不用再问。
 */
export function useSteadyPrice(price: Priced | null, basis: string) {
  const [seen, setSeen] = useState<(Priced & { basis: string }) | null>(null);
  if (price && seen?.basis !== basis) setSeen({ ...price, basis });
  const isChanged = price !== null && seen?.basis === basis && seen.key !== price.key;
  return {
    /** 变之前的，没有变时为 null。 */
    before: isChanged ? seen.label : null,
    accept: () => {
      if (price) setSeen({ ...price, basis });
    },
  };
}
