import Anthropic, { APIError } from '@anthropic-ai/sdk';
import type { AuthMethod } from '@green-fruit/shared';
import type { TextUsage } from '../text.ts';
import { type ConnectionOptions, withConnection } from './connection.ts';
import { ReportedError } from './failures.ts';
import { portableSchema } from './json.ts';
import { type Call, count, type Protocol, type Reply } from './protocol.ts';

type Usage = Partial<Record<keyof Anthropic.Usage, unknown>>;

/**
 * 兼容服务和转接的网关大多只写明支持这一版。我们没有用到新版才有的功能，两版的回答相同，
 * 所以固定用它，不用 SDK 默认的。
 */
const API_VERSION = '2023-06-01';

/** Anthropic Messages 接口，流式，用官方 SDK。 */
export function anthropicProtocol(
  {
    baseUrl,
    model,
    key,
    auth,
  }: { baseUrl: string; model: string; key: string | null; auth: AuthMethod },
  connection: Omit<ConnectionOptions, 'onBytes'>,
): Protocol {
  return {
    levels: ['json_schema', 'prompt'],
    send: (call) =>
      withConnection({ ...connection, onBytes: call.onBytes }, async (fetch) => {
        const headers: Record<string, string> = {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'anthropic-version': API_VERSION,
          ...(key && auth === 'bearer' ? { authorization: `Bearer ${key}` } : {}),
          ...(key && auth === 'x_api_key' ? { 'x-api-key': key } : {}),
        };
        const client = new Anthropic({
          // 明确传入 apiKey，SDK 才不会去读服务器上的环境变量和登录信息。实际发送的是上面的请求头。
          apiKey: key ?? 'none',
          baseURL: baseUrl,
          // 请求头全部自己写，不用 SDK 拼的：它会带上服务器环境变量 ANTHROPIC_CUSTOM_HEADERS 里的内容。
          fetch: (url, init) => fetch(url, { ...init, headers }),
          maxRetries: 0,
          // 等多久由 watch.ts 决定。
          timeout: 2 ** 31 - 1,
          streamIdleTimeout: null,
          logLevel: 'off',
        });
        try {
          const { data: stream, response } = await client.messages
            .create(requestBody(call, model), { signal: call.signal })
            .withResponse();
          call.reply.requestId = response.headers.get('request-id');
          for await (const event of stream) readEvent(event, call);
        } catch (error) {
          throw error instanceof APIError && error.error ? reportedError(error) : error;
        }
      }),
  };
}

function requestBody(call: Call, model: string): Anthropic.MessageCreateParamsStreaming {
  return {
    model,
    max_tokens: call.maxOutputTokens,
    stream: true,
    // 固定不变的说明缓存起来，几分钟内再问时便宜得多。太短的不会缓存，也不多收钱。
    system: [{ type: 'text', text: call.system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: call.user }],
    ...(call.level === 'json_schema'
      ? {
          output_config: {
            format: { type: 'json_schema', schema: portableSchema(call.schema.json) },
          },
        }
      : {}),
  };
}

function readEvent(event: Anthropic.RawMessageStreamEvent, call: Call): void {
  const { reply } = call;
  switch (event.type) {
    case 'message_start':
      reply.started = true;
      reply.usage = readUsage(event.message?.usage, null);
      break;
    case 'content_block_delta':
      if (event.delta.type === 'text_delta') call.onText(event.delta.text);
      else call.onContent();
      break;
    case 'message_delta':
      // 这里的用量是累计的，以它为准。
      reply.usage = readUsage(event.usage, reply.usage);
      if (event.delta.stop_reason) reply.finish = readFinish(event.delta.stop_reason);
      break;
  }
}

function readFinish(reason: string): Reply['finish'] {
  switch (reason) {
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'truncated';
    case 'refusal':
      return 'refused';
    case 'schema_enforcement_failed':
      return 'schema_not_matched';
    case 'end_turn':
    case 'stop_sequence':
      return 'complete';
    default:
      return 'stopped';
  }
}

/** input_tokens 不包括缓存的部分，要加起来。最后的事件里可能只有输出的数量，其余沿用开头的。 */
function readUsage(usage: Usage | undefined, earlier: TextUsage | null): TextUsage | null {
  const outputTokens = count(usage?.output_tokens);
  const fresh = count(usage?.input_tokens);
  if (outputTokens === null) return earlier;
  if (fresh === null) return earlier && { ...earlier, outputTokens };
  const cached = count(usage?.cache_read_input_tokens) ?? 0;
  return {
    inputTokens: fresh + cached + (count(usage?.cache_creation_input_tokens) ?? 0),
    outputTokens,
    cachedInputTokens: cached,
  };
}

/** SDK 的错误信息里有对方的原文，不往外传，只取出类型。 */
function reportedError(error: InstanceType<typeof APIError>): ReportedError {
  const body = error.error as { error?: Record<string, unknown> } & Record<string, unknown>;
  const inner = body.error ?? body;
  const details = inner.details as { error_code?: unknown } | undefined;
  return new ReportedError(
    error.status ?? null,
    [details?.error_code, inner.code, inner.type],
    inner.message,
  );
}
