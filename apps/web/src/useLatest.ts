import { useCallback, useRef, useState } from 'react';
import { ApiFailure, api } from './api.ts';
import { untilReleased } from './ui/pointer.ts';

/**
 * 已经显示的内容，每次操作后重新读取。读取时页面照常显示，不会清掉正在填写的内容。
 * 只采用最后一次读取的结果，先发后到的不会盖掉新的。打开页面时就没有读到的，用 failure 写明原因。
 */
export function useLatest<T>(loaded: T, url: string, failure = '') {
  const [latest, setLatest] = useState(loaded);
  const [problem, setProblem] = useState(failure);
  const current = useRef<{ controller: AbortController; done: Promise<boolean> } | null>(null);

  /**
   * 重新读取，返回有没有真的读到。要靠最新的内容决定能不能花钱时用它：没有读到，就不能当成没有变化。
   * 途中又有新的读取时，以新的那次为准。
   */
  const read = useCallback((): Promise<boolean> => {
    current.current?.controller.abort();
    const controller = new AbortController();
    const newer = () => current.current?.done ?? false;
    const load = async () => {
      try {
        const data = await api<T>('GET', url, { signal: controller.signal });
        await untilReleased();
        if (controller.signal.aborted) return newer();
        setLatest(data);
        setProblem('');
        return true;
      } catch (error) {
        if (!(error instanceof ApiFailure)) throw error;
        if (controller.signal.aborted) return newer();
        setProblem(error.message);
        return false;
      }
    };
    const done = load();
    current.current = { controller, done };
    return done;
  }, [url]);
  const refresh = useCallback(async () => {
    await read();
  }, [read]);
  /** 写完时服务器已经给了最新的一份，直接用它，正在读的不再等。 */
  const accept = useCallback((data: T) => {
    current.current?.controller.abort();
    current.current = null;
    setLatest(data);
    setProblem('');
  }, []);
  return { latest, refresh, read, problem, accept };
}
