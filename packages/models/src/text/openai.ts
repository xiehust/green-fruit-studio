import type { FormatLevel } from '@green-fruit/shared';
import type { TextUsage } from '../text.ts';
import { type ConnectionOptions, withConnection } from './connection.ts';
import { ReportedError, TooLargeError } from './failures.ts';
import { isStrict, portableSchema } from './json.ts';
import { type Call, count, type Protocol, type Reply } from './protocol.ts';

type Json = Record<string, unknown>;
type LimitField = 'max_tokens' | 'max_completion_tokens';

/** OpenAI 自己的新模型只认 max_completion_tokens，多数兼容服务只写明支持 max_tokens。 */
const OFFICIAL_HOST = /(^|\.)(openai\.com|openai\.azure\.com)$/;

/** OpenAI 兼容接口：/chat/completions，流式。格式见 docs/research/text-model-apis.md。 */
export function openaiProtocol(
  { baseUrl, model, key }: { baseUrl: string; model: string; key: string | null },
  connection: Omit<ConnectionOptions, 'onBytes'>,
): Protocol {
  let limitField: LimitField = OFFICIAL_HOST.test(new URL(baseUrl).hostname)
    ? 'max_completion_tokens'
    : 'max_tokens';

  async function attempt(call: Call): Promise<void> {
    await withConnection({ ...connection, onBytes: call.onBytes }, async (fetch) => {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify(requestBody(call, model, limitField)),
        signal: call.signal,
      });
      call.reply.requestId = response.headers.get('x-request-id');
      if (!response.ok) throw reportedError(response.status, await readJson(response));
      // 有的服务不理会 stream，或者出错时仍然返回 200，内容是普通的 JSON。
      if (/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
        readChunk((await readJson(response)) ?? {}, call);
        // 收到的是完整的 JSON，没有说明原因也不会是只收到一半。
        if (call.reply.started) call.reply.finish ??= 'complete';
        return;
      }
      if (!response.body) return;
      for await (const data of readEvents(response.body)) {
        if (data === '[DONE]') {
          call.reply.finish ??= 'complete';
          return;
        }
        const chunk = parseJson(data);
        if (chunk) readChunk(chunk, call);
      }
    });
  }

  return {
    levels: ['json_schema', 'json_object', 'prompt'],
    async send(call) {
      try {
        await attempt(call);
      } catch (error) {
        const other = limitField === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens';
        if (!(error instanceof ReportedError) || !wantsOtherField(error, limitField)) throw error;
        // 只是字段名不对，请求没有执行。换一个名字再发，并记住。
        limitField = other;
        await attempt(call);
      }
    },
  };
}

function requestBody(call: Call, model: string, limitField: LimitField): Json {
  const schema = portableSchema(call.schema.json);
  const formats: Record<FormatLevel, Json | null> = {
    json_schema: {
      type: 'json_schema',
      json_schema: {
        name: call.schema.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'result',
        strict: isStrict(schema),
        schema,
      },
    },
    json_object: { type: 'json_object' },
    prompt: null,
  };
  const format = formats[call.level];
  return {
    model,
    messages: [
      { role: 'system', content: call.system },
      { role: 'user', content: call.user },
    ],
    [limitField]: call.maxOutputTokens,
    stream: true,
    stream_options: { include_usage: true },
    ...(format ? { response_format: format } : {}),
  };
}

/** 一段流式内容，或不支持流式的服务返回的整个回答。 */
function readChunk(chunk: Json, call: Call): void {
  const { reply } = call;
  const base = chunk.base_resp as { status_code?: unknown; status_msg?: unknown } | undefined;
  if (chunk.error) {
    const { code } = chunk.error as { code?: unknown };
    throw reportedError(typeof code === 'number' && code >= 400 && code < 600 ? code : null, chunk);
  }
  // MiniMax 出错时返回 200，错误编号在 base_resp 里。
  if (typeof base?.status_code === 'number' && base.status_code !== 0) {
    throw new ReportedError(null, [`minimax_${base.status_code}`], base.status_msg);
  }
  const usage = readUsage(chunk.usage);
  if (usage) reply.usage = usage;

  const [choice] = (Array.isArray(chunk.choices) ? chunk.choices : []) as Json[];
  if (!choice) return;
  reply.started = true;
  const delta = (choice.delta ?? choice.message ?? {}) as Json;
  if (typeof delta.content === 'string' && delta.content !== '') call.onText(delta.content);
  else if (delta.reasoning_content || delta.reasoning || delta.reasoning_details) call.onContent();
  if (typeof delta.refusal === 'string' && delta.refusal !== '') reply.finish = 'refused';
  // 空字符串等于没有说明，有的服务每一段都带着它。
  if (typeof choice.finish_reason === 'string' && choice.finish_reason !== '') {
    reply.finish = reply.finish === 'refused' ? 'refused' : readFinish(choice.finish_reason);
  }
}

function readFinish(reason: string): Reply['finish'] {
  if (reason === 'length') return 'truncated';
  if (reason === 'content_filter') return 'refused';
  // 其他的都不算写完，例如 DeepSeek 用 insufficient_system_resource 和 aborted 表示中途被中断。
  // eos 是 Together 等服务的写法，意思和 stop 一样。
  return reason === 'stop' || reason === 'eos' ? 'complete' : 'stopped';
}

function readUsage(value: unknown): TextUsage | null {
  const usage = (value ?? {}) as Json;
  const inputTokens = count(usage.prompt_tokens);
  const outputTokens = count(usage.completion_tokens);
  if (inputTokens === null || outputTokens === null) return null;
  const details = (usage.prompt_tokens_details ?? {}) as Json;
  const cached = count(details.cached_tokens) ?? count(usage.prompt_cache_hit_tokens) ?? 0;
  return { inputTokens, outputTokens, cachedInputTokens: cached };
}

/** 各家的错误大多是 { error: { code, type, param, message } }，也有直接放在最外层的。 */
function reportedError(status: number | null, body: Json | null): ReportedError {
  const error = (body?.error ?? body ?? {}) as Json | string;
  if (typeof error === 'string') return new ReportedError(status, [], error);
  return new ReportedError(status, [error.code, error.type, error.param], error.message);
}

/** 对方说不认识我们用的那个输出上限字段。数值太大之类的不算。 */
function wantsOtherField({ status, codes, text }: ReportedError, used: LimitField): boolean {
  if (status !== 400 && status !== 422) return false;
  const mentioned = codes.includes(used) || new RegExp(`\\b${used}\\b`).test(text);
  const unknownField = /unsupported_parameter|unknown_parameter/.test(codes.join(' '));
  return (
    mentioned &&
    (unknownField || /not supported|unsupported|unrecognized|unknown|not permitted/i.test(text))
  );
}

const parseJson = (text: string): Json | null => {
  try {
    const value = JSON.parse(text);
    return typeof value === 'object' && value !== null ? value : null;
  } catch {
    return null;
  }
};
const readJson = async (response: Response) => parseJson(await response.text());

/** 一行最多这么长。正常的一段只有几个字，不支持流式的服务另外处理。 */
const MAX_LINE_LENGTH = 4 * 1024 * 1024;

/** 读出服务器推送事件（SSE）里每个事件的 data。以冒号开头的是保持连接用的注释，跳过。 */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let data: string[] = [];
  for await (const line of readLines(body)) {
    if (line.startsWith('data:')) {
      data.push(line.slice(5).replace(/^ /, ''));
    } else if (line === '' && data.length > 0) {
      yield data.join('\n');
      data = [];
    }
  }
  // 有的服务最后一个事件后面没有空行。
  if (data.length > 0) yield data.join('\n');
}

/** 按行读。每次只看新收到的部分，所以一直不换行也不会越来越慢。 */
async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let unfinished: string[] = [];
  let length = 0;
  let endedWithReturn = false;
  const texts = body.pipeThrough(
    new TextDecoderStream() as never,
  ) as never as AsyncIterable<string>;
  for await (const received of texts) {
    // \r\n 可能正好被切开，前一半已经当成换行了。
    const text = endedWithReturn && received.startsWith('\n') ? received.slice(1) : received;
    endedWithReturn = received.endsWith('\r');
    const lines = text.split(/\r\n|\n|\r/);
    const last = lines.pop() ?? '';
    for (const line of lines) {
      yield unfinished.join('') + line;
      unfinished = [];
      length = 0;
    }
    unfinished.push(last);
    length += last.length;
    if (length > MAX_LINE_LENGTH) throw new TooLargeError('一行太长');
  }
  if (length > 0) yield unfinished.join('');
}
