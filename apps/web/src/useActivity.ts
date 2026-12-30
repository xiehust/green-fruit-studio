import { type Activity, activityOf, type Job } from '@green-fruit/shared';
import { useLocked } from './ui/locked.ts';

/** 几个任务合起来的情况。作品归档了，还没有交出去的先不交，不算正在做，也不用一直刷新。 */
export function useActivity(
  jobs: readonly Pick<Job, 'status' | 'mode' | 'providerStatus' | 'stall'>[],
): Activity | null {
  const isArchived = useLocked(false);
  return activityOf(isArchived ? jobs.filter(({ status }) => status !== 'queued') : jobs);
}
