import type { Activity } from '@green-fruit/shared';
import { useEffect } from 'react';
import { useIsLive } from './useKeepFresh.ts';

/** 几处合起来，只要有一处很快会变，就看得勤一些。停着的也要看：充值之后会自己接着做。 */
export const busiest = (items: readonly { active: Activity | null }[]): Activity | null =>
  items.some(({ active }) => active === 'busy')
    ? 'busy'
    : (items.find(({ active }) => active)?.active ?? null);

const BUSY_MS = 2000;
const WAITING_MS = 15_000;
/** 变了服务会马上说，这里只防万一，也看后台进程还在不在工作：它停了不算数据变了。 */
const LIVE_MS = 30_000;

/**
 * 还有任务没有结束时，每隔一会儿刷新一次，要等很久的隔得久一些，隔多久由 waitingMs 定。上一次读完才开始
 * 等下一次，不会堆在一起。连着服务时放慢，断开时照旧。
 */
export function usePolling(
  activity: Activity | null,
  refresh: () => Promise<void>,
  waitingMs = WAITING_MS,
) {
  const isLive = useIsLive();
  const usualMs = activity === 'busy' ? BUSY_MS : waitingMs;
  const intervalMs = isLive ? Math.max(usualMs, LIVE_MS) : usualMs;
  useEffect(() => {
    if (!activity) return;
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
  }, [activity, refresh, intervalMs]);
}
