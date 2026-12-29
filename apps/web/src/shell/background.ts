import type { Activity } from '@green-fruit/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { untilReleased } from '../ui/pointer.ts';
import { type Affects, useKeepFresh } from '../useKeepFresh.ts';
import { usePolling } from '../usePolling.ts';

export interface Background<T> {
  /** 还没读到时为 null。之后读取失败，也还是上次读到的。 */
  data: T | null;
  /** 最近一次没有读到。会自己再试，要显示出来，免得看成“没有”。 */
  failed: boolean;
  retry: () => void;
}

const FIRST_RETRY_MS = 4000;
const LAST_RETRY_MS = 60_000;

/**
 * 读取顶栏和侧栏里只供查看的内容，并保持更新：任何写操作之后、回到这个页面时、别处改了 affects 说的那几类时，以及
 * 还在变化的时候。
 * 没读到时隔一会儿自己再试，越试隔得越久。页面的主要内容用 useLoad，失败时要整块说明。
 */
export function useBackground<T>(
  url: string | null,
  affects: Affects,
  activityOf: (data: T) => Activity | null = () => null,
): Background<T> {
  const [loaded, setLoaded] = useState<{ url: string; data: T } | null>(null);
  /** 连续失败了几次，以及是哪个地址。 */
  const [failure, setFailure] = useState<{ url: string; times: number } | null>(null);
  const current = useRef<AbortController | null>(null);
  const read = useCallback(async (): Promise<boolean> => {
    // 只采用最后一次读取的结果，先发后到的不会盖掉新的。
    current.current?.abort();
    if (!url) return true;
    const controller = new AbortController();
    current.current = controller;
    try {
      const data = await api<T>('GET', url, { signal: controller.signal });
      await untilReleased();
      if (controller.signal.aborted) return false;
      setLoaded({ url, data });
      setFailure(null);
      return true;
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (controller.signal.aborted) return false;
      setFailure((before) => ({ url, times: before?.url === url ? before.times + 1 : 1 }));
      return false;
    }
  }, [url]);
  const refresh = useCallback(async () => {
    await read();
  }, [read]);
  useEffect(() => () => current.current?.abort(), []);
  useKeepFresh(read, affects, { loaded: null, readsFirst: true, afterWrites: true });

  const times = failure?.url === url ? failure.times : 0;
  useEffect(() => {
    if (times === 0) return;
    const delay = Math.min(FIRST_RETRY_MS * 2 ** (times - 1), LAST_RETRY_MS);
    const timer = setTimeout(() => void refresh(), delay);
    return () => clearTimeout(timer);
  }, [times, refresh]);

  const data = loaded?.url === url ? loaded.data : null;
  usePolling(data !== null && times === 0 ? activityOf(data) : null, refresh);
  const retry = useCallback(() => void refresh(), [refresh]);
  return { data, failed: times > 0, retry };
}
