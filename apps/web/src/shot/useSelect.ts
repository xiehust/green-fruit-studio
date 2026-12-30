import { api } from '../api.ts';
import { useLocked } from '../ui/locked.ts';
import { useAction } from '../useAction.ts';
import { useJobs, useShot } from './ShotProvider.tsx';

/** 选用这个镜头的一个候选，或者取消。换掉和取消都不会删除候选。 */
export function useSelect() {
  const { shot, refresh } = useShot();
  const jobs = useJobs();
  const { run, busy, problem } = useAction();
  // 按数字键也会走到这里。
  const isLocked = useLocked(false);
  const choose = async (jobId: string | null) => {
    if (isLocked) return;
    await run(jobId ? '选用' : '取消选用', async () => {
      try {
        await api('POST', `/api/segments/${shot.segment.id}/selection`, {
          // 带上看到的现在选用的，别处刚换过时不会覆盖。
          body: { jobId, replaces: jobs.selection?.jobId ?? null },
        });
      } finally {
        await refresh();
      }
    });
  };
  return { choose, busy, problem };
}
