/** 请文字模型按给定的格式回答一次。 */
export interface TextRequest {
  /** 固定不变的说明，放在最前面，方便供应商缓存。 */
  system: string;
  /** 这一次的内容。 */
  user: string;
  /** 输出必须符合的格式，由 Zod 转成 JSON Schema。 */
  schema: { name: string; json: Record<string, unknown> };
  maxOutputTokens: number;
  signal?: AbortSignal;
  /** 收到新内容时报告累计字数，用来显示进度。 */
  onProgress?: (receivedChars: number) => void;
}

export interface TextUsage {
  /** 全部输入，包括从缓存读取和写进缓存的部分。 */
  inputTokens: number;
  outputTokens: number;
  /** 输入里从缓存读取的部分。 */
  cachedInputTokens: number;
}

export interface TextResult {
  /** 解析出来的 JSON。只保证是合法 JSON，业务规则由调用方核对。 */
  value: unknown;
  /** 模型返回的原文，出问题时用来查。 */
  raw: string;
  model: string;
  usage: TextUsage | null;
  /** 供应商给的请求编号，没有就是 null。 */
  requestId: string | null;
}

export type TextErrorCode =
  | 'unreachable' // 连不上，确定没有执行
  | 'unauthorized' // 密钥或身份不对
  | 'model_not_found' // 没有这个模型，或没有权限
  | 'rate_limited' // 稍后再试，确定没有执行
  | 'rejected' // 请求本身被拒绝，确定没有执行
  | 'refused' // 模型拒绝回答
  | 'truncated' // 超过输出上限，内容不完整
  | 'invalid_json' // 不是合法 JSON
  | 'timeout' // 太久没有新内容，可能已经扣费
  | 'interrupted'; // 中途断开，可能已经扣费

/** 已经收到的内容和用量。 */
export interface TextPartial {
  raw: string;
  usage: TextUsage | null;
}

/**
 * 文字模型没有给出能用的结果。只带自己写的说明，不带供应商的原始错误：
 * 有的供应商会把请求头原样写进错误信息，里面有密钥。
 */
export class TextModelError extends Error {
  override readonly name = 'TextModelError';
  readonly code: TextErrorCode;
  /** 给主人看的一句话，不含密钥和完整地址。 */
  readonly hint: string;
  /** 已经收到的内容和用量，没有就是 null。 */
  readonly partial: TextPartial | null;

  constructor(code: TextErrorCode, hint: string, partial: TextPartial | null = null) {
    super(`${code}：${hint}`);
    this.code = code;
    this.hint = hint;
    this.partial = partial;
  }
}

export interface TextModel {
  readonly label: string;
  readonly simulated: boolean;
  generateJson(request: TextRequest): Promise<TextResult>;
}
