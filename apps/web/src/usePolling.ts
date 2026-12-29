import { useEffect } from 'react';

const INTERVAL_MS = 2000;

/** active 期间每隔一会儿刷新一次。上一次读完才开始等下一次，不会堆在一起。 */
export function usePolling(
  active: boolean,
  refresh: () => Promise<void>,
  intervalMs = INTERVAL_MS,
) {
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(async () => {
        await refresh();
        if (!stopped) wait();
      }, intervalMs);
    };
    wait();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, refresh, intervalMs]);
}
