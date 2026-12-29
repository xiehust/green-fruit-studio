/**
 * 官方按美元收费的，记账时换算成人民币。汇率写死在这里，故意比实际的高（2026 年底大约是 7），宁可多算：
 * 预算是给主人把关用的，少算会不知不觉超过。实际花了多少以供应商的账单为准。
 *
 * 任务提交时就把换算好的金额存下，所以以后改了汇率，以前的花费不变。
 */
export const YUAN_PER_USD = 8;

/** 美分换算成人民币的分，不足一分按一分算。 */
export const usdCentsToCents = (usdCents: number) => Math.ceil(usdCents * YUAN_PER_USD);

/** 写明是怎么换算的，例如“0.07 美元一张，按 1 美元 = 8 元算”。 */
export const describeUsd = (usdCents: number, unit: string) =>
  `${(usdCents / 100).toFixed(2)} 美元一${unit}，按 1 美元 = ${YUAN_PER_USD} 元算`;
