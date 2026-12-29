import { existsSync } from 'node:fs';
import { vi } from 'vitest';
import { gfsOk, kill, pidsOf, startGfs } from '../../../test/support/gfs.ts';
import { test } from '../../../test/support/home-test.ts';
import { KEY, readyToSubmit } from '../../../test/support/magi-home.ts';
import { startSandAi } from '../../../test/support/sand-ai.ts';
import { readState } from '../src/state.ts';
import { findServices } from '../src/supervisor.ts';

vi.setConfig({ testTimeout: 120_000 });

test('等上次的后台时，管理进程又被强行结束：第三次启动还是会等它，不会有两个后台', async ({
  installedHome,
  expect,
}) => {
  const home = await installedHome();
  const fake = await startSandAi({ key: KEY });
  try {
    const { me, shot } = await readyToSubmit(home, fake);
    const reached = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    fake.next('create', async ({ proceed, reply }) => {
      const { status, body } = proceed();
      reached.resolve();
      await answer.promise;
      reply(status, body);
    });
    const job = await me.submitVideo(shot);
    await reached.promise;
    const { gfs: first, worker } = pidsOf(home);
    kill(first);
    const WAITING = '上次的后台还在等供应商回答';
    const second = startGfs(home.root, ['start']);
    await expect.poll(second.output, { timeout: 60_000 }).toContain(WAITING);
    kill(pidsOf(home).gfs);
    await second.finished;
    // 停止、备份和更新也靠它知道旧的还在。
    expect(await findServices(readState(home))).toContain(worker);

    const third = startGfs(home.root, ['start']);
    await expect.poll(third.output, { timeout: 60_000 }).toContain(WAITING);
    // 旧的还在，新的就不能启动。
    expect(existsSync(`/proc/${worker}`)).toBe(true);
    expect(pidsOf(home).worker).toBe(0);
    answer.resolve();
    const { code, output } = await third.finished;
    expect(code, output).toBe(0);
    await expect
      .poll(async () => (await me.readJob(job.id)).status, { timeout: 40_000 })
      .toBe('succeeded');
    expect(fake.count('create')).toBe(1);
    await gfsOk(home.root, ['stop']);
  } finally {
    await fake.stop();
  }
});
