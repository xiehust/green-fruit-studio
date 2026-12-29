import type { ApiErrorBody, ApiErrorCode, RecordsPlace } from '@green-fruit/shared';

export class ApiFailure extends Error {
  /** 没有收到服务器的回答时为 'network'。 */
  readonly code: ApiErrorCode | 'network';
  /** 版本冲突时，服务器上的最新内容，类型和正在修改的内容相同。 */
  readonly latest: unknown;
  /** 能去“生成记录”里处理时，是哪一块。 */
  readonly place: RecordsPlace | undefined;

  constructor(
    code: ApiErrorCode | 'network',
    message: string,
    latest?: unknown,
    place?: RecordsPlace,
  ) {
    super(message);
    this.code = code;
    this.latest = latest;
    this.place = place;
  }

  /** 请求可能已经生效，只是没有收到结果。重试前要保证不会重复执行。 */
  get uncertain(): boolean {
    return this.code === 'network' || this.code === 'internal';
  }
}

/**
 * 每次写操作有了结果之后通知一声，不管成不成功。顶栏靠它更新预算和进度，
 * 不用每个页面都记得去通知。
 */
const writes = new EventTarget();
export function onWrite(listener: () => void) {
  writes.addEventListener('write', listener);
  return () => writes.removeEventListener('write', listener);
}

/** 发现别处已经写过了，不用再写，也通知一声，让页面换成最新的。 */
export const noticeWrite = () => writes.dispatchEvent(new Event('write'));

const readTimes = new WeakMap<object, number>();
/** 这份内容是什么时候开始读的，和 performance.now() 比。那之后变的，它里面可能还没有。 */
export const readTimeOf = (content: object): number =>
  readTimes.get(content) ?? Number.NEGATIVE_INFINITY;

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

function encodeBody(body: unknown): RequestInit {
  if (body === undefined) return {};
  // 文件原样发送。不用浏览器按扩展名猜的类型，由服务器按内容判断。
  if (body instanceof Blob) {
    return { headers: { 'content-type': 'application/octet-stream' }, body };
  }
  return { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

/** 读取没有收到回答时，等这么久再试。 */
const RETRY_AFTER_MS = [300, 1000];

/**
 * 读取重复几次都没有关系，所以没收到回答时自动再试。换了网络、开关 VPN 时，浏览器会中断正在进行的
 * 请求，再试一次就好。写操作不自动重试，由各处带着请求编号，让人决定。
 */
async function send(path: string, init: RequestInit, isRead: boolean): Promise<Response> {
  for (const delay of isRead ? RETRY_AFTER_MS : []) {
    try {
      return await fetch(path, init);
    } catch (error) {
      if (init.signal?.aborted) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return fetch(path, init);
}

/** 调用接口。失败时抛出 ApiFailure，它的 message 可以直接显示。 */
export async function api<T>(
  method: Method,
  path: string,
  {
    body,
    signal,
    onStatus,
    isRead = method === 'GET',
  }: {
    body?: unknown;
    signal?: AbortSignal;
    onStatus?: (status: number) => void;
    /** 只读不写。要传的内容多、只能用 POST 的读取写 true，这样会自动再试，也不通知别处刷新。 */
    isRead?: boolean;
  } = {},
): Promise<T> {
  let response: Response;
  let content: unknown;
  const from = performance.now();
  try {
    const init = { method, ...(signal ? { signal } : {}), ...encodeBody(body) };
    response = await send(path, init, isRead);
    content = response.status === 204 ? undefined : await response.json();
  } catch {
    throw new ApiFailure('network', '连不上服务器，请检查网络后重试');
  } finally {
    if (!isRead) noticeWrite();
  }
  onStatus?.(response.status);
  if (response.ok) {
    if (typeof content === 'object' && content !== null) readTimes.set(content, from);
    return content as T;
  }
  // 5xx 也可能来自中间的网关，这时服务器也许已经处理完了，内容的格式也不一定是我们的。
  if (response.status >= 500) throw new ApiFailure('internal', '服务器出错，请稍后再试');
  const failure = content as ApiErrorBody & { latest?: unknown };
  throw new ApiFailure(failure.error, failure.message, failure.latest, failure.place);
}
