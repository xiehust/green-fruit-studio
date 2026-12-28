import { useCallback, useEffect, useState } from 'react';
import { ApiFailure, api } from './api.ts';

/** 读取的三种结果分开表示，页面不会把“读取失败”当成“没有数据”。 */
export type Loaded<T> =
  { status: 'loading' } | { status: 'failed'; failure: ApiFailure } | { status: 'ready'; data: T };

export function useLoad<T>(path: string) {
  const [state, setState] = useState<Loaded<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt 变化表示要重新读取
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    api<T>('GET', path, { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) setState({ status: 'ready', data });
      },
      (error) => {
        if (controller.signal.aborted) return;
        if (!(error instanceof ApiFailure)) throw error;
        setState({ status: 'failed', failure: error });
      },
    );
    return () => controller.abort();
  }, [path, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, reload };
}
