import { INTEGER_MAX, YUAN_PER_USD } from '@green-fruit/shared';
import { parseYuan } from '../budget.ts';

export type Currency = 'cny' | 'usd';
export interface PriceForm {
  /** 按哪种钱填的。存下来的总是人民币。 */
  currency: Currency;
  /** 1 美元是多少元。 */
  rate: string;
  /** 每百万 token 多少钱，是元还是美元看 currency。 */
  input: string;
  output: string;
}
type Parsed = { cents: number | null } | { problem: string };

/** 小数点后最多四位的数，换算成一万分之一。写得不对时为 null。 */
function parseTenThousandths(text: string): bigint | null {
  const match = /^(\d{1,6})(?:\.(\d{1,4}))?$/.exec(text.trim());
  return match && BigInt(`${match[1]}${(match[2] ?? '').padEnd(4, '0')}`);
}

/** 把填的单价换算成每百万 token 多少分。美元的不足一分按一分算，宁可多算。 */
export function parseUnitPrice(
  text: string,
  label: string,
  { currency, rate }: Pick<PriceForm, 'currency' | 'rate'>,
): Parsed {
  if (currency === 'cny') return parseYuan(text, label);
  if (text.trim() === '') return { cents: null };
  const usd = parseTenThousandths(text);
  if (usd === null) return { problem: `${label}请填写美元金额，最多四位小数，例如 4 或 0.15` };
  const yuan = parseTenThousandths(rate);
  if (!yuan) return { problem: '汇率请填写 1 美元等于多少元，例如 8 或 7.1' };
  const cents = Number((usd * yuan * 100n + 99_999_999n) / 100_000_000n);
  return cents > INTEGER_MAX ? { problem: `${label}过大` } : { cents };
}

/** 一个模型的官方单价，以美分为单位，每百万 token。 */
export interface OfficialPrice {
  input: number;
  output: number;
}

/**
 * 常用模型的官方单价，2026-12-29 从各家的价目页抄来，只用来发现明显填错的，不参加计算。分时段或者按长短
 * 分档的，写便宜的那一档。
 *
 * https://platform.claude.com/docs/en/about-claude/pricing
 * https://developers.openai.com/api/docs/pricing
 * https://api-docs.deepseek.com/quick_start/pricing
 */
const OFFICIAL: Record<string, [input: number, output: number]> = {
  'claude-fable-5-2': [800, 4000],
  'claude-fable-5-1': [1000, 5000],
  'claude-fable-5': [1000, 5000],
  'claude-opus-5-6': [400, 2000],
  'claude-opus-5-5': [400, 2000],
  'claude-opus-5': [500, 2500],
  'claude-opus-4-8': [500, 2500],
  'claude-opus-4-7': [500, 2500],
  'claude-opus-4-6': [500, 2500],
  'claude-opus-4-5': [500, 2500],
  'claude-sonnet-5-6': [200, 1000],
  'claude-sonnet-5-5': [200, 1000],
  'claude-sonnet-5': [200, 1000],
  'claude-sonnet-4-6': [300, 1500],
  'claude-sonnet-4-5': [300, 1500],
  'claude-haiku-5-5': [10, 50],
  'claude-haiku-4-5': [100, 500],
  'gpt-6.3-astra': [800, 4000],
  'gpt-6.2-astra': [800, 4000],
  'gpt-6.2-sol': [200, 1000],
  'gpt-6.1-terra': [100, 500],
  'gpt-6-luna': [10, 50],
  'gpt-5.6-sol': [500, 3000],
  'gpt-5.6-terra': [200, 1200],
  'gpt-5.6-luna': [20, 120],
  'deepseek-flash': [15, 60],
  'deepseek-v4-pro': [66, 198],
};

/** 按模型名找官方单价。前面可以有供应商或区域，后面可以有日期或版本，别的多一个字都不算。 */
export function officialPrice(name: string): OfficialPrice | null {
  const bare = name
    .toLowerCase()
    .replace(/^.*\//, '')
    .replace(/^([a-z]+\.){0,2}anthropic\./, '')
    .replace(/(-v\d+(:\d+)?|[-@]\d{8}|-\d{4}-\d{2}-\d{2}|:\d+)+$/, '')
    // 有的转售服务把 Claude 的版本写成 5.6。别家的点是名字的一部分，不动。
    .replace(/^claude-.*/, (claude) => claude.replaceAll('.', '-'));
  const found = Object.hasOwn(OFFICIAL, bare) ? OFFICIAL[bare] : undefined;
  return found ? { input: found[0], output: found[1] } : null;
}

/**
 * 比官方的低这么多，才像是把美元当成了元。批量有五折，汇率也可能填得低一些，都不该提醒。
 * 填 0 的是特意不算钱。
 */
const SUSPICIOUS = 0.4;

/** 填的单价明显低于官方的时，返回官方的。 */
export function suspectPrice(model: {
  name: string;
  inputPerMillionCents: number | null;
  outputPerMillionCents: number | null;
}): OfficialPrice | null {
  const official = officialPrice(model.name);
  if (!official) return null;
  const isLow = (cents: number | null, usdCents: number) =>
    cents !== null && cents > 0 && cents < usdCents * YUAN_PER_USD * SUSPICIOUS;
  return isLow(model.inputPerMillionCents, official.input) ||
    isLow(model.outputPerMillionCents, official.output)
    ? official
    : null;
}

/** 美元金额，去掉没有用的零。 */
export const formatUsd = (usdCents: number) => `${usdCents / 100} 美元`;
