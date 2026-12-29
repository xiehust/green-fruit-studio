/** 批量因为余额不足暂停。写进任务的 problem，也靠它认出是不是充值就会接着做，见 resumesOnTopUp。 */
export const PAUSED_FOR_CREDITS =
  'Sand.ai 账户余额不足，它暂停了，还没有扣费。这个已经交给供应商，充值后它会接着做并扣费，改过内容也一样，我们拦不住；到期还没有充值，就算过期，不收费';

/** 供应商暂停的任务，是不是充值就会接着做。因为别的原因暂停的，充值没有用，不能让人去充值。 */
export const resumesOnTopUp = (problem: string): boolean => problem === PAUSED_FOR_CREDITS;
