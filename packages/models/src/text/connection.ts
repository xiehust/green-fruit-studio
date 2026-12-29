import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { Agent, buildConnector, fetch, type RequestInfo, type RequestInit } from 'undici';
import {
  type AllowedHosts,
  accessOf,
  bareHost,
  canConnect,
  type PrivateAccess,
} from './address.ts';

const CONNECT_TIMEOUT_MS = 10_000;

/** 查出一个域名的全部地址。测试时换成假的。 */
export type Resolve = (
  hostname: string,
  options: LookupOptions,
  callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

/** 由我们拒绝、没有发出请求内容的原因，或者一看就不是模型接口的回答。 */
export type Refusal = 'blocked_address' | 'insecure' | 'redirect' | 'web_page';

export interface Connection {
  /** 用法和标准的 fetch 一样，但只连允许的地址，不跟随跳转。 */
  fetch: typeof globalThis.fetch;
  /** 有没有连上过。没有连上，就确定没有执行。 */
  connected(): boolean;
  refusal(): Refusal | null;
  close(): Promise<void>;
}

export interface ConnectionOptions {
  allowedHosts: AllowedHosts;
  resolve?: Resolve | undefined;
  /** 写明是本机的地址不用放行，见 accessOf。只给自己部署的模型用。 */
  allowsLoopback?: boolean | undefined;
  /** 每收到一段数据就调用。 */
  onBytes(size: number): void;
}

/**
 * 为一次请求建立的连接。在连接时检查实际要连的 IP：只事先查一次域名，之后解析结果变了就会被绕过。
 */
export function openConnection({
  allowedHosts,
  resolve = (hostname, options, callback) =>
    dnsLookup(hostname, { ...options, all: true }, callback),
  allowsLoopback = false,
  onBytes,
}: ConnectionOptions): Connection {
  let connected = false;
  let refusal: Refusal | null = null;
  const refuse = (reason: Refusal) => {
    refusal = reason;
    return new Error(`拒绝连接：${reason}`);
  };

  /** 解析和检查是同一次查询，得到的地址直接拿去连接。有一个不允许的，就整个拒绝。 */
  const lookupFor =
    (access: PrivateAccess): LookupFunction =>
    (hostname, options, callback) =>
      resolve(hostname, options, (error, addresses) => {
        if (error) return callback(error, []);
        const [first] = addresses;
        if (!first || !addresses.every(({ address }) => canConnect(address, access))) {
          return callback(refuse('blocked_address'), []);
        }
        if (options.all) callback(null, addresses);
        else callback(null, first.address, first.family);
      });

  const connect: buildConnector.connector = (options, callback) => {
    const target = new URL(`${options.protocol}//${options.hostname}:${options.port || ''}`);
    const access = accessOf(target, { allowed: allowedHosts, allowsLoopback });
    // 保存地址之后，放行可能又去掉了，所以这里也要检查。
    if (target.protocol === 'http:' && access === 'none') return callback(refuse('insecure'), null);
    const host = bareHost(options.hostname);
    // 直接写 IP 时不会查域名，所以单独检查。
    if (isIP(host) && !canConnect(host, access)) {
      return callback(refuse('blocked_address'), null);
    }
    const connector = buildConnector({
      lookup: lookupFor(access),
      timeout: CONNECT_TIMEOUT_MS,
      allowH2: false,
    });
    connector(options, (error, socket) => {
      if (!socket) return callback(error ?? new Error('没有连上'), null);
      if (!canConnect(socket.remoteAddress ?? '', access)) {
        socket.destroy();
        return callback(refuse('blocked_address'), null);
      }
      connected = true;
      callback(null, socket);
    });
  };
  // 等多久由 watch.ts 决定，这里不另外限制。
  const agent = new Agent({ connect, headersTimeout: 0, bodyTimeout: 0 });

  async function guardedFetch(input: RequestInfo, init: RequestInit = {}) {
    const response = await fetch(input, { ...init, redirect: 'manual', dispatcher: agent });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw refuse('redirect');
    }
    if (response.ok && /^text\/html\b/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      throw refuse('web_page');
    }
    const counted = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        onBytes(chunk.byteLength);
        controller.enqueue(chunk);
      },
    });
    return new Response(response.body && (response.body.pipeThrough(counted as never) as never), {
      status: response.status,
      headers: [...response.headers],
    });
  }

  return {
    // undici 的类型和 Node.js 自带的只是名字不同。
    fetch: guardedFetch as unknown as typeof globalThis.fetch,
    connected: () => connected,
    refusal: () => refusal,
    close: () => agent.destroy(),
  };
}

/** 由我们拒绝的请求。 */
export class RefusedError extends Error {
  readonly refusal: Refusal;

  constructor(refusal: Refusal) {
    super(`拒绝：${refusal}`);
    this.refusal = refusal;
  }
}

/** 没有连上，确定没有发出请求。cause 只用来判断原因。 */
export class NotConnectedError extends Error {}

/** 建立连接，用完关掉。抛出的错误能区分：被我们拒绝、没有连上，还是连上之后出错。 */
export async function withConnection<T>(
  options: ConnectionOptions,
  use: (fetch: Connection['fetch']) => Promise<T>,
): Promise<T> {
  const connection = openConnection(options);
  try {
    return await use(connection.fetch);
  } catch (error) {
    const refusal = connection.refusal();
    if (refusal) throw new RefusedError(refusal);
    if (!connection.connected()) throw new NotConnectedError('没有连上', { cause: error });
    throw error;
  } finally {
    await connection.close();
  }
}
