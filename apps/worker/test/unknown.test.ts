import { expect, test } from 'vitest';
import { costOf, studioForEachTest } from './support.ts';

const { context, wait, received, spendingOf } = studioForEachTest();

/** 视频提交超时，任务停在状态不明。 */
async function unknownVideo() {
  const { shot } = await context.me.newReadyShot();
  const job = await wait(await context.me.submitVideo(shot, 'submit_timeout'), 'unknown');
  expect(costOf(job)).toEqual({ costCents: 250, costState: 'reserved' });
  expect(await received()).toBe(1);
  return { shot, job };
}

test('状态不明：填写供应商编号后接着查，不重新提交，结果和费用都正确', async () => {
  const { me } = context;
  const { shot } = await me.newReadyShot();
  const other = await me.newReadyShot();
  const longer = await me.saveShot(other.shot, { durationMs: 6000 });
  // 两个一起提交、一起超时。时长不同的不会列为线索。
  const [job, second] = [
    await me.submitVideo(shot, 'submit_timeout'),
    await me.submitVideo(longer, 'submit_timeout'),
  ];
  await wait(job, 'unknown');
  await wait(second, 'unknown');
  // 之后才收到的也不是。
  await wait(await me.submitVideo(shot, 'submit_timeout'), 'unknown');
  const clues = (await me.send('GET', `/api/jobs/${job.id}/clues`)).json();
  expect(clues).toEqual([expect.objectContaining({ durationSeconds: 5, aspectRatio: '9:16' })]);
  const { providerJobId } = clues[0];
  await context.me.post(`/api/jobs/${job.id}/resolve`, { action: 'provider_id', providerJobId });
  const done = await wait(job, 'succeeded');
  expect(done.providerJobId).toBe(providerJobId);
  expect(
    done.events.find((event) => event.by === 'owner' && event.message.includes('填写供应商编号')),
  ).toBeDefined();
  expect(await received()).toBe(3);
  expect(await spendingOf(shot.id)).toEqual({ reservedCents: 250, settledCents: 250 });
  // 已经有了归属，不再列为线索。
  expect((await context.me.send('GET', `/api/jobs/${job.id}/clues`)).json()).toEqual([]);
});

test('状态不明：填错编号时回到状态不明，继续占用预算；别的任务的编号不能用', async () => {
  const { shot, job } = await unknownVideo();
  await context.me.post(`/api/jobs/${job.id}/resolve`, {
    action: 'provider_id',
    providerJobId: 'no-such',
  });
  await expect
    .poll(async () => (await context.me.readJob(job.id)).problem, { timeout: 10_000 })
    .toContain('查不到这个编号');
  const back = await wait(job, 'unknown');
  expect(costOf(back)).toEqual({ costCents: 250, costState: 'reserved' });
  expect(back.providerJobId).toBeNull();

  const other = await wait(await context.me.submitVideo(shot), 'succeeded');
  const response = await context.me.send('POST', `/api/jobs/${job.id}/resolve`, {
    body: { action: 'provider_id', providerJobId: other.providerJobId },
  });
  expect([response.statusCode, response.json().message]).toEqual([
    409,
    '这个供应商编号已经属于另一个任务，请核对',
  ]);
});

test('状态不明：确认没有提交时释放预算；确认已经扣费时照记；都留下是谁决定的', async () => {
  const { shot, job } = await unknownVideo();
  await context.me.post(`/api/jobs/${job.id}/resolve`, { action: 'not_submitted' });
  const released = await context.me.readJob(job.id);
  expect([released.status, costOf(released)]).toEqual([
    'cancelled',
    { costCents: 0, costState: 'released' },
  ]);
  expect(released.events.at(-1)).toMatchObject({
    by: 'owner',
    message: expect.stringContaining('没有收到'),
  });
  // 处理过就不能再处理第二次。
  const again = await context.me.send('POST', `/api/jobs/${job.id}/resolve`, {
    body: { action: 'charged' },
  });
  expect([again.statusCode, again.json().error]).toEqual([409, 'job_moved_on']);

  const second = await wait(await context.me.submitVideo(shot, 'submit_timeout'), 'unknown');
  await context.me.post(`/api/jobs/${second.id}/resolve`, { action: 'charged' });
  const charged = await context.me.readJob(second.id);
  expect([charged.status, costOf(charged)]).toEqual([
    'failed',
    { costCents: 250, costState: 'settled' },
  ]);
  expect(await spendingOf(shot.id)).toEqual({ reservedCents: 0, settledCents: 250 });
});
