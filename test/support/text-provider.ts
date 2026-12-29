import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { crc32 } from 'node:zlib';
import type { FormatLevel, TextProtocol } from '@green-fruit/shared';

/** 前三种由各家的写法表示，其余的原样作为停止原因发出去。 */
type Finish = 'complete' | 'truncated' | 'refused' | (string & {});
type Reasons = Record<string, string>;
const reasonFor = (reasons: Reasons, finish: Finish) => reasons[finish] ?? finish;
export interface Tokens {
  /** 全部输入，包括从缓存读取的。 */
  input: number;
  output: number;
  cached?: number;
}

/** 假的供应商怎样回答一次请求。 */
export type Answer =
  | { text: string; finish?: Finish; usage?: Tokens | null; delayMs?: number }
  /** 写到一半断开连接。 */
  | { text: string; after: 'break' }
  /** 写到一半不再有新内容，也不断开。keepAlive 为真时不停地发保持连接用的内容。 */
  | { text: string; after: 'hang'; keepAlive?: boolean }
  | { status: number; body?: unknown; headers?: Record<string, string> }
  /** 开始回答之后才报错。 */
  | { text: string; errorInStream: { type: string; message: string } };

export interface ReceivedRequest {
  url: string;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
  level: FormatLevel;
}

const DEFAULT_USAGE: Tokens = { input: 120, output: 34, cached: 100 };

/** 各种接口的流式写法，照 docs/research/text-model-apis.md。 */
interface Encoding {
  contentType: string;
  requestIdHeader: string;
  levelOf(body: Record<string, unknown>): FormatLevel;
  start(usage: Tokens | null): (string | Buffer)[];
  delta(text: string): string | Buffer;
  end(finish: Finish, usage: Tokens | null): (string | Buffer)[];
  keepAlive: string | Buffer;
  error(error: { type: string; message: string }): string | Buffer;
}

const sse = (data: object, event?: string) =>
  `${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`;
const typed = (data: { type: string } & Record<string, unknown>) => sse(data, data.type);

const openai: Encoding = {
  contentType: 'text/event-stream; charset=utf-8',
  requestIdHeader: 'x-request-id',
  levelOf: (body) => (body.response_format as { type?: FormatLevel } | undefined)?.type ?? 'prompt',
  start: () => [sse({ choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })],
  delta: (text) => sse({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }),
  end: (finish, usage) => [
    sse({
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: reasonFor(
            { complete: 'stop', truncated: 'length', refused: 'content_filter' },
            finish,
          ),
        },
      ],
    }),
    ...(usage
      ? [
          sse({
            choices: [],
            usage: {
              prompt_tokens: usage.input,
              completion_tokens: usage.output,
              prompt_tokens_details: { cached_tokens: usage.cached ?? 0 },
            },
          }),
        ]
      : []),
    'data: [DONE]\n\n',
  ],
  keepAlive: ': keep-alive\n\n',
  error: (error) => sse({ error }),
};

const anthropic: Encoding = {
  contentType: 'text/event-stream; charset=utf-8',
  requestIdHeader: 'request-id',
  levelOf: (body) => (body.output_config ? 'json_schema' : 'prompt'),
  start: (usage) => [
    typed({
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        content: [],
        ...(usage
          ? {
              usage: {
                input_tokens: usage.input - (usage.cached ?? 0),
                cache_read_input_tokens: usage.cached ?? 0,
                output_tokens: 1,
              },
            }
          : {}),
      },
    }),
    typed({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
  ],
  delta: (text) =>
    typed({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
  end: (finish, usage) => [
    typed({ type: 'content_block_stop', index: 0 }),
    typed({
      type: 'message_delta',
      delta: {
        stop_reason: reasonFor(
          { complete: 'end_turn', truncated: 'max_tokens', refused: 'refusal' },
          finish,
        ),
      },
      ...(usage ? { usage: { output_tokens: usage.output } } : {}),
    }),
    typed({ type: 'message_stop' }),
  ],
  keepAlive: typed({ type: 'ping' }),
  error: (error) => typed({ type: 'error', error }),
};

/** AWS 的二进制事件流：长度、校验码、头部，再是 JSON。 */
function awsEvent(name: string, payload: object, kind: 'event' | 'exception' = 'event'): Buffer {
  const header = (key: string, value: string) => {
    const size = Buffer.alloc(2);
    size.writeUInt16BE(Buffer.byteLength(value));
    return Buffer.concat([
      Buffer.from([key.length]),
      Buffer.from(key),
      Buffer.from([7]),
      size,
      Buffer.from(value),
    ]);
  };
  const headers = Buffer.concat([
    header(kind === 'event' ? ':event-type' : ':exception-type', name),
    header(':content-type', 'application/json'),
    header(':message-type', kind),
  ]);
  const body = Buffer.from(JSON.stringify(payload));
  const prelude = Buffer.alloc(12);
  prelude.writeUInt32BE(headers.length + body.length + 16, 0);
  prelude.writeUInt32BE(headers.length, 4);
  prelude.writeUInt32BE(crc32(prelude.subarray(0, 8)), 8);
  const message = Buffer.concat([prelude, headers, body]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(message));
  return Buffer.concat([message, checksum]);
}

const bedrock: Encoding = {
  contentType: 'application/vnd.amazon.eventstream',
  requestIdHeader: 'x-amzn-requestid',
  levelOf: (body) => (body.outputConfig ? 'json_schema' : 'prompt'),
  start: () => [awsEvent('messageStart', { role: 'assistant' })],
  delta: (text) => awsEvent('contentBlockDelta', { contentBlockIndex: 0, delta: { text } }),
  end: (finish, usage) => [
    awsEvent('contentBlockStop', { contentBlockIndex: 0 }),
    awsEvent('messageStop', {
      stopReason: reasonFor(
        { complete: 'end_turn', truncated: 'max_tokens', refused: 'content_filtered' },
        finish,
      ),
    }),
    ...(usage
      ? [
          awsEvent('metadata', {
            usage: {
              inputTokens: usage.input - (usage.cached ?? 0),
              cacheReadInputTokens: usage.cached ?? 0,
              outputTokens: usage.output,
              totalTokens: usage.input + usage.output,
            },
          }),
        ]
      : []),
  ],
  keepAlive: awsEvent('contentBlockStart', { contentBlockIndex: 0 }),
  error: ({ type, message }) => awsEvent(type, { message }, 'exception'),
};

const ENCODINGS: Record<TextProtocol, Encoding> = { openai, anthropic, bedrock };

/** 各家按同样的意思返回错误时的写法。 */
export function errorBody(protocol: TextProtocol, type: string, message: string) {
  if (protocol === 'openai') return { error: { message, type, code: type, param: null } };
  if (protocol === 'anthropic') return { type: 'error', error: { type, message } };
  return { message };
}

/**
 * 假的供应商，只监听本机。respond 决定怎样回答每一次请求，可以随时换。
 */
export async function startTextProvider(protocol: TextProtocol, fixedPort = 0) {
  const encoding = ENCODINGS[protocol];
  const requests: ReceivedRequest[] = [];
  const state = {
    connections: 0,
    respond: (_request: ReceivedRequest): Answer | Promise<Answer> => ({ text: '{}' }),
  };

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const body = await new Response(request as never).text();
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const received: ReceivedRequest = {
      url: request.url ?? '',
      headers: request.headers,
      body: parsed,
      level: encoding.levelOf(parsed),
    };
    requests.push(received);
    const answer = await state.respond(received);
    if ('delayMs' in answer) await sleep(answer.delayMs);

    if ('status' in answer) {
      const type = (answer.body as { __type?: string } | undefined)?.__type;
      response.writeHead(answer.status, {
        'content-type': 'application/json',
        ...(type ? { 'x-amzn-errortype': type } : {}),
        ...answer.headers,
      });
      response.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
      return;
    }

    response.writeHead(200, {
      'content-type': encoding.contentType,
      [encoding.requestIdHeader]: 'req-1',
    });
    const usage = 'usage' in answer ? (answer.usage ?? null) : DEFAULT_USAGE;
    const write = async (part: string | Buffer) => {
      if (!response.write(part)) await once(response, 'drain');
    };
    for (const part of encoding.start(usage)) await write(part);
    // 分成小块发送，和真的一样，一个汉字也可能被切开。
    const middle = Math.ceil(answer.text.length / 2);
    for (const text of [answer.text.slice(0, middle), answer.text.slice(middle)]) {
      if (!text) continue;
      const encoded = Buffer.from(encoding.delta(text));
      await write(encoded.subarray(0, encoded.length >> 1));
      await new Promise((resolve) => setImmediate(resolve));
      await write(encoded.subarray(encoded.length >> 1));
    }
    if ('errorInStream' in answer) {
      response.end(encoding.error(answer.errorInStream));
    } else if ('after' in answer && answer.after === 'break') {
      setTimeout(() => response.destroy(), 30);
    } else if ('after' in answer) {
      if (!answer.keepAlive) return;
      const timer = setInterval(() => response.write(encoding.keepAlive), 20);
      response.on('close', () => clearInterval(timer));
    } else {
      for (const part of encoding.end(answer.finish ?? 'complete', usage)) await write(part);
      response.end();
    }
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => response.destroy());
  });
  server.on('connection', () => {
    state.connections++;
  });
  server.listen(fixedPort, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  return {
    protocol,
    host: `127.0.0.1:${port}`,
    port,
    /** 主人会填的接口地址。 */
    baseUrl: `http://127.0.0.1:${port}${protocol === 'openai' ? '/v1' : ''}`,
    requests,
    /** 一共收到过几次连接，包括没有发请求就断开的。 */
    connections: () => state.connections,
    respondWith(respond: Answer | ((request: ReceivedRequest) => Answer | Promise<Answer>)) {
      requests.length = 0;
      state.respond = typeof respond === 'function' ? respond : () => respond;
    },
    async stop() {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
export type TextProvider = Awaited<ReturnType<typeof startTextProvider>>;
