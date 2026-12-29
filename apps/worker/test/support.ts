import type { Job } from '@green-fruit/shared';
import { afterEach, beforeEach, vi } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker, type Worker, waitForJob } from '../../../test/support/worker.ts';
import { settingsClient } from '../../api/test/support.ts';

/** 每个用例有自己的数据库、接口服务和正在运行的后台任务进程。 */
export function studioForEachTest() {
  // 每个用例都要启动真实的进程、运行 FFmpeg，机器忙的时候比较慢。
  vi.setConfig({ testTimeout: 60_000 });
  const context = {} as {
    studio: Studio;
    worker: Worker;
    me: ReturnType<typeof settingsClient>;
  };
  beforeEach(async () => {
    context.studio = await startStudio();
    context.me = settingsClient(await context.studio.signedIn('owner', 'admin'));
    context.worker = await startWorker(context.studio);
  });
  afterEach(async () => {
    await context.worker.stop();
    await context.studio.stop();
  });
  return {
    context,
    wait: (job: Pick<Job, 'id'>, status: Job['status']) =>
      waitForJob(context.me.readJob, job.id, status),
    /** 供应商实际收到了几次。 */
    received: async (kind: 'video' | 'speech' = 'video') => {
      const rows = await context.studio.db
        .selectFrom('simulated_requests')
        .select('id')
        .where('kind', '=', kind)
        .execute();
      return rows.length;
    },
    spendingOf: async (shotId: string) => (await context.me.shotJobs(shotId)).spending.simulated,
  };
}

export const costOf = ({ costCents, costState }: Job) => ({ costCents, costState });
