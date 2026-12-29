import type { TextTokens } from '@green-fruit/shared';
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

/** 从缓存读取的部分通常更便宜，但没有单独的单价，所以都按输入算，只会多算，不会少算。 */
export const textCents = (
  price: TextPrice | null,
  { inputTokens, outputTokens }: Pick<TextTokens, 'inputTokens' | 'outputTokens'>,
): number =>
  price
    ? Math.ceil(
        (inputTokens * price.inputPerMillionCents + outputTokens * price.outputPerMillionCents) /
          1_000_000,
      )
    : 0;

export const addUsage = (a: TextTokens | null, b: TextTokens | null): TextTokens | null =>
  a && b
    ? {
        inputTokens: a.inputTokens + b.inputTokens,
        outputTokens: a.outputTokens + b.outputTokens,
        cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
      }
    : (a ?? b);

/** 估计一次请求的用量：1 个汉字约 1.2 个 token，输出约是剧本的 3 倍。实际按供应商给的用量结算。 */
export function estimateUsage({ system, user }: StoredTextRequest): TextTokens {
  return {
    inputTokens: Math.ceil((system.length + user.length) * 1.2),
    outputTokens: 1000 + user.length * 3,
    cachedInputTokens: 0,
  };
}
