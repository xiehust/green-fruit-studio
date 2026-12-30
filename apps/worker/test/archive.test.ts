import { setTimeout as sleep } from 'node:timers/promises';
import type { WorkSummary } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { startWorker } from '../../../test/support/worker.ts';
import { studioForEachTest } from './support.ts';

const { context, wait, received } = studioForEachTest();

test('归档时已经交出去的照常做完；还没交出去的不交，取回来才接着交', async () => {
  const { me, studio } = context;
  const move = (what: 'archive' | 'restore', workId: string) =>
    me.post(`/api/works/${what}`, { workIds: [workId] });
  const { work, shot } = await me.newReadyShot();
  const sent = await me.submitVideo(shot);
  await wait(sent, 'submitted');
  await move('archive', work.id);
  await wait(sent, 'succeeded');
  expect(await received()).toBe(1);
  await move('restore', work.id);

  // 后台停着的时候提交的，轮不到它。
  await context.worker.stop();
  const unsent = await me.submitVideo(await me.readShot(shot.id));
  await move('archive', work.id);
  context.worker = await startWorker(studio);
  await sleep(1500);
  expect((await me.readJob(unsent.id)).status).toBe('queued');
  expect(await received()).toBe(1);
  // 不算正在做，页面不用一直刷新。
  const { active } = (await me.send('GET', `/api/works/${work.id}/summary`)).json<WorkSummary>();
  expect(active).toBeNull();
  await move('restore', work.id);
  await wait(unsent, 'succeeded');
  expect(await received()).toBe(2);
});

test('删除作品时，模拟供应商那边记的提示词和台词也一起删，别的作品的留着', async () => {
  const { me, studio } = context;
  const stories = [
    await me.newReadyShot({ texts: ['删掉的那部的台词'] }),
    await me.newReadyShot({ texts: ['留着的那部的台词'] }),
  ] as const;
  for (const { shot } of stories) {
    const { jobs } = await me.speak(shot.id);
    for (const job of jobs) await wait(job, 'succeeded');
    await wait(await me.submitVideo(await me.readShot(shot.id)), 'succeeded');
  }
  const [{ work }] = stories;
  await me.post('/api/works/archive', { workIds: [work.id] });
  const deleted = await me.send('POST', `/api/works/${work.id}/deletion`, {
    body: { name: work.name },
  });
  expect(deleted.statusCode, deleted.body).toBe(204);
  const rows = await studio.db.selectFrom('simulated_requests').selectAll().execute();
  expect(rows.map(({ kind }) => kind).sort()).toEqual(['speech', 'video']);
  expect(JSON.stringify(rows)).not.toContain('删掉的那部');
});
