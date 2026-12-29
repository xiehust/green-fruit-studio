import { INTEGER_MAX, type TextTokens } from '@green-fruit/shared';
import type { StoredTextRequest } from './breakdown-prompt.ts';

/** 每百万个 token 多少分，由主人填写。 */
export interface TextPrice {
  inputPerMillionCents: number;
  outputPerMillionCents: number;
}

/** 选好的文字模型。提交任务时一起存下。 */
export interface TextModelChoice {
  /** text_models 的编号。模拟的为 null。 */
  id: string | null;
  model: string;
  label: string;
  simulated: boolean;
  /** 没有填单价时为 null，只记用量，不算花费。 */
  price: TextPrice | null;
}

/**
 * 从缓存读取的部分通常更便宜，但没有单独的单价，所以都按输入算，只会多算，不会少算。
 * 供应商报告的用量可能离谱，所以封顶在数据库存得下的最大值，否则这个任务结不了账。
 */
export const textCents = (
  price: TextPrice | null,
  { inputTokens, outputTokens }: Pick<TextTokens, 'inputTokens' | 'outputTokens'>,
): number =>
  price
    ? capCents(
        Math.ceil(
          (inputTokens * price.inputPerMillionCents + outputTokens * price.outputPerMillionCents) /
            1_000_000,
        ),
      )
    : 0;
const capCents = (cents: number) => Math.min(INTEGER_MAX, cents);
export const addCents = (amounts: readonly number[]): number =>
  capCents(amounts.reduce((sum, cents) => sum + cents, 0));

export const addUsage = (a: TextTokens | null, b: TextTokens | null): TextTokens | null =>
  a && b
    ? {
        inputTokens: a.inputTokens + b.inputTokens,
        outputTokens: a.outputTokens + b.outputTokens,
        cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
      }
    : (a ?? b);

/** 拆一集一共问几次。第二次带着第一次的回答和具体的错误。 */
export const BREAKDOWN_REQUESTS_MAX = 2;

const TOKENS_PER_CHARACTER = 1.2;
const inputTokensOf = ({ system, user }: StoredTextRequest) =>
  Math.ceil((system.length + user.length) * TOKENS_PER_CHARACTER);

/** 估计一次请求的用量：1 个汉字约 1.2 个 token，输出约是剧本的 3 倍。实际按供应商给的用量结算。 */
export function estimateUsage(request: StoredTextRequest): TextTokens {
  return {
    inputTokens: inputTokensOf(request),
    outputTokens:
      request.expectedOutputTokens ??
      Math.min(request.maxOutputTokens, 1000 + request.user.length * 3),
    cachedInputTokens: 0,
  };
}

/**
 * 供应商报告的用量合不合理。输出不会比要求的上限多很多，输入也不会比发出去的字多很多。离谱的不能拿来
 * 记账：金额会占满这部作品的预算，之后什么都提交不了，又没有办法改。放得很宽，只挡明显错的。
 */
export function isPlausibleUsage(
  { system, user, maxOutputTokens }: StoredTextRequest,
  { inputTokens, outputTokens }: Pick<TextTokens, 'inputTokens' | 'outputTokens'>,
): boolean {
  const sent = system.length + user.length;
  return inputTokens <= 10_000 + sent * 10 && outputTokens <= 10_000 + maxOutputTokens * 10;
}

/** 列给模型看的错误最多约这么多 token。 */
const PROBLEMS_TOKENS = 5000;

/**
 * 拆一集最多可能要多少分：每次都写到输出上限，而且第一次不合格、又问了一次。
 * 输入的 token 数仍然是按字数估计的。
 */
export function maxBreakdownCents(price: TextPrice | null, request: StoredTextRequest): number {
  const { maxOutputTokens: outputTokens } = request;
  const first = inputTokensOf(request);
  const again = first + outputTokens + PROBLEMS_TOKENS;
  return addCents(
    [first, again].map((inputTokens) => textCents(price, { inputTokens, outputTokens })),
  );
}
