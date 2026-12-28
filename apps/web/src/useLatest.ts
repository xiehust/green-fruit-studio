import { useCallback, useRef, useState } from 'react';
import { ApiFailure, api } from './api.ts';

/**
 * 已经显示的内容，每次操作后重新读取。读取时页面照常显示，不会清掉正在填写的内容。
 * 只采用最后一次读取的结果，先发后到的不会盖掉新的。
 */
export function useLatest<T>(loaded: T, url: string) {
  const [latest, setLatest] = useState(loaded);
  const [problem, setProblem] = useState('');
  const current = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    try {
      const data = await api<T>('GET', url, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setLatest(data);
      setProblem('');
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (!controller.signal.aborted) setProblem(error.message);
    }
  }, [url]);
  return { latest, refresh, problem };
}
