import type { Job, Scenario } from '@green-fruit/shared';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { makeImage } from '../../../test/support/images.ts';
import { startWorker } from '../../../test/support/worker.ts';
import { cleanMedia } from '../../api/src/clean-media.ts';
import { expectRecordsHaveFiles } from '../../api/test/support.ts';
import { costOf, studioForEachTest } from './support.ts';

const { context, wait, received, spendingOf } = studioForEachTest();

test.each<[Scenario, string]>([
  ['failed', '生成失败'],
  ['moderation', '审核不通过'],
])('%s：说明原因，释放预算，不自动重试', async (scenario, reason) => {
  const { shot } = await context.me.newReadyShot({ texts: ['好。'] });
  const [speech] = (await context.me.speak(shot.id, scenario)).jobs;
  const failed = await wait(speech as Job, 'failed');
  expect(costOf(failed)).toEqual({ costCents: 0, costState: 'released' });

  const [retried] = (await context.me.speak(shot.id)).jobs;
  await wait(retried as Job, 'succeeded');
  const video = await wait(await context.me.submitVideo(shot, scenario), 'failed');
  expect(video.problem).toContain(reason);
  expect(costOf(video)).toEqual({ costCents: 0, costState: 'released' });
  expect(await spendingOf(shot.id)).toEqual({ reservedCents: 0, settledCents: 1 });
  expect([await received(), await received('speech')]).toEqual([1, 2]);
});

test.each<Scenario>(['query_errors', 'link_expired', 'slow_download', 'download_truncated'])(
  '%s：最后成功，只提交一次，费用只算一次',
  async (scenario) => {
    const { shot } = await context.me.newReadyShot();
    const done = await wait(await context.me.submitVideo(shot, scenario), 'succeeded');
    expect(costOf(done)).toEqual({ costCents: 250, costState: 'settled' });
    expect(done.problem).toBe('');
    expect(await received()).toBe(1);
    expect(await spendingOf(shot.id)).toEqual({ reservedCents: 0, settledCents: 250 });
  },
);

test('下载几次都不行时变成下载失败，费用照算；手动重试只重新下载，不重新生成', async () => {
  const { shot } = await context.me.newReadyShot();
  const failed = await wait(
    await context.me.submitVideo(shot, 'download_broken'),
    'download_failed',
  );
  expect(failed.problem).toContain('下载地址连不上');
  expect(costOf(failed)).toEqual({ costCents: 250, costState: 'settled' });
  await context.me.post(`/api/jobs/${failed.id}/retry-download`);
  const done = await wait(failed, 'succeeded');
  expect(done.result).not.toBeNull();
  expect(await received()).toBe(1);
  expect(await spendingOf(shot.id)).toEqual({ reservedCents: 0, settledCents: 250 });
});

test('供应商还在排队时可以取消并释放预算；已经开始生成就不能取消', async () => {
  const { shot } = await context.me.newReadyShot();
  const waiting = await context.me.submitVideo(shot, 'long_queue');
  await expect
    .poll(async () => (await context.me.readJob(waiting.id)).providerStatus)
    .toBe('queued');
  await context.me.post(`/api/jobs/${waiting.id}/cancel`);
  const cancelled = await wait(waiting, 'cancelled');
  expect(costOf(cancelled)).toEqual({ costCents: 0, costState: 'released' });
  const [request] = await context.studio.db.selectFrom('simulated_requests').selectAll().execute();
  expect(request?.cancelled_at).not.toBeNull();

  await context.worker.stop();
  context.worker = await startWorker(context.studio, { stepMs: 1500 });
  const started = await context.me.submitVideo(shot);
  await expect
    .poll(async () => (await context.me.readJob(started.id)).providerStatus, { timeout: 10_000 })
    .toBe('running');
  await context.me.post(`/api/jobs/${started.id}/cancel`);
  const done = await wait(started, 'succeeded');
  expect(done.events.map((event) => event.message).join()).toContain(
    '没有取消：供应商已经开始生成',
  );
  expect(costOf(done)).toEqual({ costCents: 250, costState: 'settled' });
});

test('删除镜头后，任务继续做完，花费和结果都还在作品里', async () => {
  const { work, shot } = await context.me.newReadyShot();
  const job = await context.me.submitVideo(shot);
  expect((await context.me.send('DELETE', `/api/shots/${shot.id}`)).statusCode).toBe(204);
  const done = await wait(job, 'succeeded');
  expect(done).toMatchObject({ shotId: null, shotNumber: 1 });
  const all = (await context.me.send('GET', `/api/works/${work.id}/jobs`)).json();
  expect(all.budget.spending.simulated).toEqual({ reservedCents: 0, settledCents: 250 });
  expect(all.jobs[0].result.mediaId).toBe(done.result?.mediaId);
  expect((await context.me.send('GET', `/api/media/${done.result?.mediaId}`)).statusCode).toBe(200);
});

test('一场里几个镜头用同样的人物和地点，轮流生成，每个镜头的候选仍然各不相同', async () => {
  const { me } = context;
  const { shot, scene, character, look } = await me.newReadyShot();
  const other = await me.saveShot(await me.newShot(scene.id), {
    cast: [{ characterId: character.id, lookId: look.id }],
    action: '抬头',
  });
  const generate = async (target: typeof shot) => {
    const { result } = await wait(await me.submitVideo(target), 'succeeded');
    return (await me.send('GET', `/api/media/${result?.mediaId}`)).rawPayload;
  };
  const first = await generate(shot);
  // 拍法有 6 种。中间隔着别的镜头的 5 次，正好轮回来。
  await Promise.all(
    Array.from({ length: 5 }, () => me.submitVideo(other).then((job) => wait(job, 'succeeded'))),
  );
  const second = await generate(shot);
  expect(first.equals(second)).toBe(false);
});

test('同一个镜头再生成一次，拍法和上一个候选不同', async () => {
  const { me } = context;
  const { shot } = await me.newReadyShot();
  const pictures = [];
  for (let count = 0; count < 2; count += 1) {
    const { result } = await wait(await me.submitVideo(shot), 'succeeded');
    pictures.push((await me.send('GET', `/api/media/${result?.mediaId}`)).rawPayload);
  }
  // 同样的素材、同样的拍法，画出来的文件会一模一样。
  expect(pictures[0]?.equals(pictures[1] as Buffer)).toBe(false);
});

test('参考图发送前转正，另存一份并重复使用，原图不变；清理时都保留', async () => {
  const { me, studio } = context;
  const { shot, location } = await me.newReadyShot();
  const bytes = await sharp(await makeImage({ width: 900, height: 700, format: 'jpeg' }))
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const replaced = await me.upload(location, 'wide', { bytes, replaces: location.images[0]?.id });
  const originalId = replaced.images[0]?.id ?? '';
  await me.approve(replaced);

  const jobs = [];
  for (let count = 0; count < 2; count += 1) {
    jobs.push(await wait(await me.submitVideo(shot), 'succeeded'));
  }
  // 第二次直接用处理好的，没有再处理一遍留下多余的文件。
  const { records, files } = await expectRecordsHaveFiles(studio);
  expect(files).toBe(records);
  const derived = await studio.db
    .selectFrom('media_files')
    .selectAll()
    .where('derived_from', '=', originalId)
    .execute();
  expect(derived).toHaveLength(1);
  expect(derived[0]).toMatchObject({ width: 700, height: 900 });
  const sent = await studio.db
    .selectFrom('job_files')
    .select(['job_id', 'media_id'])
    .where('role', '=', 'material')
    .where('media_id', 'in', [originalId, derived[0]?.id ?? ''])
    .execute();
  expect(sent.map((file) => file.media_id)).toEqual([derived[0]?.id, derived[0]?.id]);
  const original = await me.send('GET', `/api/media/${originalId}`);
  expect(original.rawPayload.equals(bytes)).toBe(true);

  // 过了很久再清理：任务的素材、结果和它们的原图都要留着，也不能算作多余的。
  const later = new Date(Date.now() + 48 * 60 * 60 * 1000);
  for (const remove of [false, true]) {
    expect(await cleanMedia(studio.db, studio.media, { remove, now: later })).toEqual({
      unused: 0,
      withoutRecord: 0,
    });
  }
  for (const job of jobs) {
    const files = await studio.db
      .selectFrom('job_files')
      .select('media_id')
      .where('job_id', '=', job.id)
      .execute();
    for (const { media_id } of files) {
      expect((await me.send('GET', `/api/media/${media_id}`)).statusCode).toBe(200);
    }
  }
  expect((await me.send('GET', `/api/media/${originalId}`)).statusCode).toBe(200);
});
