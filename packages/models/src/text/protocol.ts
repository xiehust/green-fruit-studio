import type { FormatLevel } from '@green-fruit/shared';
import type { TextUsage } from '../text.ts';

export interface Prompt {
  system: string;
  user: string;
  schema: { name: string; json: Record<string, unknown> };
  maxOutputTokens: number;
}

/** 正在收的回答。边收边写，中途断开时已经收到的仍然在。 */
export interface Reply {
  text: string;
  usage: TextUsage | null;
  requestId: string | null;
  /** 对方已经开始回答，可能已经扣费。 */
  started: boolean;
  /**
   * 对方说明的结束原因。stopped 是没写完就停下，或原因不认识；一直是 null 就是没有说明。
   * 只有确实认识的原因才算 complete。
   */
  finish: 'complete' | 'truncated' | 'refused' | 'schema_not_matched' | 'stopped' | null;
}

export interface Call extends Prompt {
  level: FormatLevel;
  reply: Reply;
  signal: AbortSignal;
  onBytes(size: number): void;
  /** 收到正文。 */
  onText(text: string): void;
  /** 收到正文以外的新内容，例如思考。 */
  onContent(): void;
}

/** 一种接口的写法。 */
export interface Protocol {
  /** 有哪几级格式约束，从最可靠的排起。 */
  levels: readonly FormatLevel[];
  /**
   * 发一次请求，把回答写进 call.reply。供应商明确回答的错误抛出 ReportedError，
   * 不自动重试。返回时要关掉连接。
   */
  send(call: Call): Promise<void>;
}

/** 取出数字，没有或不对时为 null。 */
export const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
