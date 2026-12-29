export interface Limits {
  /** 这么久一点数据都没有收到，就不再等。有的供应商第一次用一种格式时要准备一两分钟。 */
  silentMs: number;
  /** 只收到“还在处理”、没有新内容，最多等这么久。 */
  stalledMs: number;
  /** 一次回答最多收这么多字节，防止对方无休止地发。 */
  maxBytes: number;
}
export const DEFAULT_LIMITS: Limits = {
  silentMs: 5 * 60_000,
  stalledMs: 15 * 60_000,
  maxBytes: 64 * 1024 * 1024,
};

export type StopCause = 'timeout' | 'cancelled' | 'too_large';

/** 盯着一次请求：太久没有动静、内容太多，或调用方取消时，中断它。 */
export function startWatch(limits: Limits, cancel: AbortSignal | undefined) {
  const controller = new AbortController();
  let cause: StopCause | null = null;
  let bytes = 0;
  const stop = (reason: StopCause) => {
    cause ??= reason;
    controller.abort();
  };
  const silent = setTimeout(stop, limits.silentMs, 'timeout');
  const stalled = setTimeout(stop, limits.stalledMs, 'timeout');
  const onCancel = () => stop('cancelled');
  if (cancel?.aborted) onCancel();
  cancel?.addEventListener('abort', onCancel);

  return {
    signal: controller.signal,
    cause: () => cause,
    onBytes(size: number) {
      silent.refresh();
      bytes += size;
      if (bytes > limits.maxBytes) stop('too_large');
    },
    /** 收到了新内容，包括模型的思考。 */
    onContent() {
      silent.refresh();
      stalled.refresh();
    },
    end() {
      clearTimeout(silent);
      clearTimeout(stalled);
      cancel?.removeEventListener('abort', onCancel);
    },
  };
}
export type Watch = ReturnType<typeof startWatch>;
