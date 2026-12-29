import type { BatchOptions, BatchQuote } from '@green-fruit/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiFailure, api } from '../api.ts';

/**
 * 选项一变就重新报价。重算的时候先留着上一份给人看，但 isCurrent 为 false，这时不能提交：
 * 看到的价格要和提交的一样。没有读到时也一样。
 */
export function useBatchQuote(
  options: BatchOptions,
  /** 关掉时不读，也忘掉上一份：再打开时价格可能已经变了。 */
  isOpen: boolean,
) {
  const key = JSON.stringify(options);
  const [answer, setAnswer] = useState<{ key: string; quote: BatchQuote } | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const current = useRef<{ controller: AbortController; done: Promise<boolean> } | null>(null);

  /** 重新报价，返回有没有真的读到。途中又有新的读取时，以新的那次为准，和 useLatest 一样。 */
  const read = useCallback((): Promise<boolean> => {
    current.current?.controller.abort();
    const controller = new AbortController();
    const newer = () => current.current?.done ?? false;
    const load = async () => {
      try {
        const quote = await api<BatchQuote>('POST', '/api/batches/quote', {
          body: JSON.parse(key),
          signal: controller.signal,
          isRead: true,
        });
        if (controller.signal.aborted) return newer();
        setAnswer({ key, quote });
        setFailure(null);
        return true;
      } catch (error) {
        if (!(error instanceof ApiFailure)) throw error;
        if (controller.signal.aborted) return newer();
        setFailure(error);
        return false;
      }
    };
    const done = load();
    current.current = { controller, done };
    return done;
  }, [key]);

  useEffect(() => {
    if (isOpen) void read();
  }, [isOpen, read]);
  useEffect(() => {
    if (isOpen) return;
    current.current?.controller.abort();
    setAnswer(null);
    setFailure(null);
  }, [isOpen]);
  return {
    quote: answer?.quote ?? null,
    isCurrent: answer?.key === key && failure === null,
    failure,
    read,
  };
}
