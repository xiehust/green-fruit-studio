import { type MinimaxSite, usdCentsToCents } from '@green-fruit/shared';

/** 一个站点和另一个不一样的地方。都照 2026-12-30 的官方文档，见 docs/research/minimax-api.md。 */
interface SiteSpec {
  baseUrl: string;
  /** 充值用户每分钟能合成几次。 */
  requestsPerMinute: number;
  /** speech-2.8-hd 合成这么多计费字符，一共多少分，不足一分按一分算。 */
  speechCents(characters: number): number;
  /** 给人看的价格。 */
  speechPriceNote: string;
  /** 看余额和记录的地方。 */
  consoleUrl: string;
}

export const MINIMAX: Record<MinimaxSite, SiteSpec> = {
  cn: {
    baseUrl: 'https://api.minimax.cn',
    requestsPerMinute: 20,
    speechCents: (characters) => Math.ceil((characters * 350) / 10_000),
    speechPriceNote: '3.5 元一万字符，1 个汉字算 2 个字符',
    consoleUrl: 'https://platform.minimax.cn/user-center/payment/balance',
  },
  intl: {
    baseUrl: 'https://api.minimax.io',
    requestsPerMinute: 60,
    // 100 美元一百万字符，就是一百个字符 1 美分。
    speechCents: (characters) => usdCentsToCents(characters / 100),
    speechPriceNote: '1 美元一万字符，1 个汉字算 2 个字符，按 1 美元 = 8 元算',
    consoleUrl: 'https://platform.minimax.io/user-center/payment/balance',
  },
};
