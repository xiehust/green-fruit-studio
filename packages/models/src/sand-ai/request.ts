import type { FormData } from 'undici';
import { NotConnectedError, RefusedError, withConnection } from '../text/connection.ts';
import type { ModelRuntime } from './settings.ts';

/** 一次回答最多读这么多，正常的只有几百字节。 */
const MAX_BYTES = 1024 * 1024;

/** 供应商的回答。只取程序认识的字段：message 可能带着请求内容，不能存下来，也不能显示。 */
export interface Answer {
  ok: boolean;
  status: number;
  /** 成功时的内容。不是对象时为空对象。 */
  body: Record<string, unknown>;
  /** 错误码。认不出来时为空字符串。 */
  code: string;
  details: Record<string, unknown>;
  /** 内容是一行一个 JSON 时，各行的内容。读不懂的行跳过，例如只写了一半的。 */
  lines(): Record<string, unknown>[];
}

export interface SandAiRequest {
  method: 'GET' | 'POST' | 'DELETE';
  path: string;
  body?: FormData | object;
  headers?: Record<string, string>;
  timeoutMs: number;
  /** 回答最多多大。不写就是几百字节的那种。 */
  maxBytes?: number;
  signal?: AbortSignal;
}

/** 等得太久，或者中途断开。不知道供应商有没有执行。 */
export class NoAnswerError extends Error {}

/** 发到哪个服务器。 */
export interface Server {
  baseUrl: string;
  /** 没有密钥时为 null。 */
  key: string | null;
  /** 写明是本机的地址不用放行，见 connection.ts。 */
  allowsLoopback?: boolean;
}

export const askSandAi = (runtime: ModelRuntime, key: string, request: SandAiRequest) =>
  askServer(runtime, { baseUrl: runtime.sandAi.baseUrl, key }, request);

/**
 * 发一次请求。错误能分清三种：
 * - NotConnectedError、RefusedError：没有连上，或者被我们拒绝，请求没有发出去。
 * - NoAnswerError：发出去了，没有得到能用的回答。
 * - 供应商回答了错误，返回 ok 为 false 的 Answer。
 */
export const askServer = (
  runtime: Pick<ModelRuntime, 'allowedHosts' | 'resolve'>,
  server: Server,
  request: SandAiRequest,
): Promise<Answer> =>
  sendTo(runtime, server, request, async (response, maxBytes) =>
    toAnswer(response.status, await readText(response, maxBytes)),
  );

/**
 * 同 askServer，但成功时给的是一个文件，原样读进内存，最多 maxBytes。没有成功时 file 为 null，说明在 answer 里。
 */
export const askForFile = (
  runtime: Pick<ModelRuntime, 'allowedHosts' | 'resolve'>,
  server: Server,
  request: SandAiRequest & { maxBytes: number },
): Promise<{ answer: Answer; file: Buffer | null; contentType: string }> =>
  sendTo(
    runtime,
    server,
    { ...request, headers: { accept: '*/*', ...request.headers } },
    async (response, maxBytes) => {
      const contentType = response.headers.get('content-type') ?? '';
      if (!response.ok || /^application\/json\b/i.test(contentType)) {
        const answer = toAnswer(response.status, await readText(response, MAX_BYTES));
        return { answer, file: null, contentType };
      }
      const file = await readBytes(response, maxBytes);
      return { answer: toAnswer(response.status, ''), file, contentType };
    },
  );

async function sendTo<T>(
  runtime: Pick<ModelRuntime, 'allowedHosts' | 'resolve'>,
  { baseUrl, key, allowsLoopback }: Server,
  { method, path, body, headers, timeoutMs, maxBytes = MAX_BYTES, signal }: SandAiRequest,
  read: (response: Response, maxBytes: number) => Promise<T>,
): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const isForm = body !== undefined && Symbol.toStringTag in body;
  try {
    return await withConnection(
      {
        allowedHosts: runtime.allowedHosts,
        resolve: runtime.resolve,
        allowsLoopback,
        onBytes: () => {},
      },
      async (fetch) => {
        const response = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            ...(key === null ? {} : { authorization: `Bearer ${key}` }),
            accept: 'application/json',
            ...headers,
            ...(body && !isForm ? { 'content-type': 'application/json' } : {}),
          },
          ...(body ? { body: (isForm ? body : JSON.stringify(body)) as string } : {}),
          signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        });
        return read(response, maxBytes);
      },
    );
  } catch (error) {
    if (error instanceof NotConnectedError || error instanceof RefusedError) throw error;
    if (signal?.aborted) throw error;
    // 不带上原来的错误：里面可能有请求头。
    throw new NoAnswerError(timeout.aborted ? '等待供应商回答超时' : '和供应商的连接中途断开');
  }
}

async function readBytes(response: Response, maxBytes: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new Error('回答太长');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const readText = async (response: Response, maxBytes: number): Promise<string> =>
  new TextDecoder().decode(await readBytes(response, maxBytes));

const asObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function toAnswer(status: number, text: string): Answer {
  const body = asObject(parse(text));
  const lines = () =>
    text
      .split('\n')
      .map((line) => asObject(parse(line)))
      .filter((line) => Object.keys(line).length > 0);
  const ok = status >= 200 && status < 300;
  const code = typeof body.code === 'string' && /^[\w.-]{1,60}$/.test(body.code) ? body.code : '';
  return { ok, status, body, code: ok ? '' : code, details: asObject(body.details), lines };
}

/** 编号可能超过 JavaScript 能精确表示的整数，所以数字形式的编号按原文读成字符串。 */
function parse(text: string): unknown {
  try {
    return JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) =>
      key === 'id' && typeof value === 'number' ? (context?.source ?? String(value)) : value,
    );
  } catch {
    return null;
  }
}
