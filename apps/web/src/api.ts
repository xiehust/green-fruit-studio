import type { ApiErrorBody, ApiErrorCode, Work } from '@green-fruit/shared';

export class ApiFailure extends Error {
  /** 没有收到服务器的回答时为 'network'。 */
  readonly code: ApiErrorCode | 'network';
  /** 版本冲突时，服务器上的最新内容。 */
  readonly latest: Work | undefined;

  constructor(code: ApiErrorCode | 'network', message: string, latest?: Work) {
    super(message);
    this.code = code;
    this.latest = latest;
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** 调用接口。失败时抛出 ApiFailure，它的 message 可以直接显示。 */
export async function api<T>(
  method: Method,
  path: string,
  { body, signal }: { body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  let response: Response;
  let content: unknown;
  try {
    response = await fetch(path, {
      method,
      ...(signal ? { signal } : {}),
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    content = response.status === 204 ? undefined : await response.json();
  } catch {
    throw new ApiFailure('network', '连不上服务器，请检查网络后重试');
  }
  if (response.ok) return content as T;
  const failure = content as ApiErrorBody & { latest?: Work };
  throw new ApiFailure(failure.error, failure.message, failure.latest);
}
