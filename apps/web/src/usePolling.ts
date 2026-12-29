import type { Activity } from '@green-fruit/shared';
import { useEffect } from 'react';

/** 几处合起来，只要有一处很快会变，就看得勤一些。 */
export const busiest = (items: readonly { active: Activity | null }[]): Activity | null =>
  items.some(({ active }) => active === 'busy')
    ? 'busy'
    : (items.find(({ active }) => active)?.active ?? null);

const INTERVALS_MS: Record<Activity, number> = { busy: 2000, waiting: 15_000 };

/** 还有任务没有结束时，每隔一会儿刷新一次，要等很久的隔得久一些。上一次读完才开始等下一次，不会堆在一起。 */
export function usePolling(activity: Activity | null, refresh: () => Promise<void>) {
  useEffect(() => {
    if (!activity) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(async () => {
        await refresh();
        if (!stopped) wait();
      }, INTERVALS_MS[activity]);
    };
    wait();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [activity, refresh]);
}
