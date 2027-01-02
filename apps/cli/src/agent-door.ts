import { createHash } from 'node:crypto';
import { Agent, type IncomingMessage, request } from 'node:http';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ToolResult, ToolSpec } from '@green-fruit/api/agent';
import type { AgentHello } from '@green-fruit/shared';

/** 和一步一起交的文件。 */
export interface AgentFile {
  name: string;
  content: Buffer;
}

/** studio 没有在运行，或者还没有打开给 agent 用的门。 */
export class DoorClosedError extends Error {}

/** 一步最多等这么久。比最长的那个工具（看进度）等得久。 */
const CALL_TIMEOUT_MS = 180_000;
/** 正在做的时候断开了，最多等它这么久重新打开。网页服务自己退出时，管理进程几秒就会拉起来。 */
const REOPEN_WITHIN_MS = 30_000;

interface SendOptions {
  file?: Buffer | undefined;
  timeoutMs?: number;
}

/** 单独的 Agent 不看 http_proxy。 */
const agent = new Agent({ keepAlive: true });

/** 连着 studio 给 agent 用的门。断了会自己再连，同一步不会做两次。 */
export class AgentDoor {
  readonly #path: string;
  #session: { id: string; close: () => void } | null = null;
  #opening: Promise<string> | null = null;

  constructor(path: string) {
    this.#path = path;
  }

  /** 门开着没有。 */
  async isOpen(): Promise<boolean> {
    return this.tools().then(
      () => true,
      () => false,
    );
  }

  async tools(): Promise<ToolSpec[]> {
    const { content } = await this.#send('GET', '/tools');
    return (content as { tools: ToolSpec[] }).tools;
  }

  /**
   * 调用一个工具。编号在这里产生，没收到回答就断了的，等门重新打开之后用同一个编号再问：做过的不会再做一次，会把
   * 当时的回答再说一遍。
   */
  async call(
    client: { name: string; version: string },
    name: string,
    input: unknown,
    file?: AgentFile,
    /** 最多等这么久。 */
    timeoutMs = CALL_TIMEOUT_MS,
  ): Promise<ToolResult> {
    const callId = crypto.randomUUID();
    const path = `/tools/${encodeURIComponent(name)}${file ? '/file' : ''}`;
    const about = file && {
      file: { name: file.name, sha256: createHash('sha256').update(file.content).digest('hex') },
    };
    const deadline = Date.now() + REOPEN_WITHIN_MS;
    for (let isFirst = true; ; isFirst = false) {
      try {
        const sessionId = await this.#open(client);
        const call = { sessionId, callId, input, ...about };
        const { status, content } = await this.#send('POST', path, call, {
          file: file?.content,
          timeoutMs,
        });
        if (status === 200) return content as ToolResult;
        // 门重新打开过，它不认识原来的连接了。
        if (status !== 404) throw new Error((content as { message?: string }).message);
        this.close();
      } catch (error) {
        if (!isBroken(error)) throw error;
        this.close();
        // 一开始就没有开着，多半是主人停下了它，马上说明，不用等。
        if (isFirst && isRefused(error)) throw new DoorClosedError();
      }
      if (Date.now() > deadline) throw new DoorClosedError();
      await sleep(300);
    }
  }

  close(): void {
    this.#session?.close();
    this.#session = null;
  }

  /** 连上来，返回这一次的编号。连接一直开着，studio 靠它知道 agent 还在不在。 */
  #open(client: { name: string; version: string }): Promise<string> {
    if (this.#session) return Promise.resolve(this.#session.id);
    this.#opening ??= this.#connect(client).finally(() => {
      this.#opening = null;
    });
    return this.#opening;
  }

  async #connect({ name, version }: { name: string; version: string }): Promise<string> {
    const response = await this.#request('POST', '/sessions', { client: name, version });
    const lines = createInterface({ input: response, crlfDelay: Number.POSITIVE_INFINITY });
    const { promise, resolve, reject } = Promise.withResolvers<AgentHello>();
    lines.once('line', (line) => resolve(JSON.parse(line)));
    const lost = () => {
      reject(Object.assign(new Error('断开了'), { code: 'ECONNRESET' }));
      if (this.#session?.close === close) this.#session = null;
    };
    const close = () => response.destroy();
    response.on('error', () => {});
    // 逐行读的那一层会把断开再当成一次错误。
    lines.on('error', () => {});
    response.once('close', lost);
    const { sessionId } = await promise;
    this.#session = { id: sessionId, close };
    // 不让它单独拖住进程：agent 那一头关掉时，这里就该退出了。
    response.socket.unref();
    return sessionId;
  }

  async #send(method: string, path: string, body?: object, options?: SendOptions) {
    const response = await this.#request(method, path, body, options);
    return {
      status: response.statusCode ?? 0,
      content: JSON.parse(await text(response)) as unknown,
    };
  }

  /** 带文件时，第一行是 body，换行之后是文件的内容，见接口服务的 door.ts。 */
  #request(
    method: string,
    path: string,
    body?: object,
    { file, timeoutMs = CALL_TIMEOUT_MS }: SendOptions = {},
  ): Promise<IncomingMessage> {
    const type = file ? 'application/octet-stream' : 'application/json';
    const { promise, resolve, reject } = Promise.withResolvers<IncomingMessage>();
    const sent = request(
      {
        socketPath: this.#path,
        method,
        path,
        agent,
        headers: { host: 'studio', ...(body ? { 'content-type': type } : {}) },
      },
      resolve,
    );
    // 连着的那一个一直没有新的内容，所以只限制等第一行的时间。
    sent.setTimeout(timeoutMs, () => {
      if (path !== '/sessions') sent.destroy(new Error('等了太久没有回答'));
    });
    sent.on('error', reject);
    const head = body && JSON.stringify(body);
    if (file) sent.write(`${head}\n`);
    sent.end(file ?? head);
    return promise;
  }
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? '';
/** 门没有开。 */
const isRefused = (error: unknown) => ['ENOENT', 'ECONNREFUSED'].includes(codeOf(error));
/** 连不上，或者说到一半断了。 */
const isBroken = (error: unknown) =>
  isRefused(error) || ['ECONNRESET', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(codeOf(error));
