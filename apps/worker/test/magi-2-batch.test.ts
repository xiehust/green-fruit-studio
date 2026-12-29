import type { Job } from '@green-fruit/shared';
import { sql } from 'kysely';
import { expect, test } from 'vitest';
import { sandAiError } from '../../../test/support/sand-ai.ts';
import { change, expectRecordsHaveFiles } from '../../api/test/support.ts';
import { magiForEachTest, messages } from './magi-support.ts';
import { costOf } from './support.ts';

/** 批量接口是默认的方式。5 秒，每秒 0.3 元。 */
const CENTS = 150;
const REALTIME_CENTS = 250;
const { context, start, stop, choose, pickShot, hold, wait, act, until } = magiForEachTest('batch');

const submit = () => context.me.submitVideo(context.shot);
const batches = () => [...context.fake.batches.values()];
const setJob = (job: Job, changes: { resubmit_until?: Date; expires_at?: Date }) =>
  context.studio.db.updateTable('jobs').set(changes).where('id', '=', job.id).execute();
/** 数据库里的时钟，免得和测试进程的差一点。 */
const ago = async (interval: string) => {
  const { rows } = await sql<{ at: Date }>`select now() - ${interval}::interval as at`.execute(
    context.studio.db,
  );
  return (rows[0] as { at: Date }).at;
};
const attention = async () => {
  const { me, shot } = context;
  const response = await me.send('GET', `/api/episodes/${shot.episode.id}/progress`);
  return response.json().shots[0].attentionJobId;
};

test('默认用批量：一个任务一批，按批量的价格结算，给出最晚的时间', async () => {
  const { notes } = await context.me.preview(context.shot);
  expect(notes.join()).not.toContain('没有结果');
  const job = await submit();
  expect(job).toMatchObject({ mode: 'batch', estimatedCents: CENTS, expiresAt: null });
  context.fake.state.batchProgress = ['pending'];
  await start();
  const submitted = await until(job, ({ providerStatus }) => providerStatus === 'queued');
  expect(submitted.canCancel).toBe(false);
  const hours = (Date.parse(submitted.expiresAt ?? '') - Date.now()) / 3_600_000;
  expect(hours).toBeGreaterThan(71);
  expect(messages(submitted)).toContain('过期不收费');
  expect(batches()).toMatchObject([{ key: job.id, customId: job.id, window: '72h' }]);

  context.fake.state.batchProgress = ['running', 'finished'];
  const done = await wait(job, 'succeeded');
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
  const { candidates, spending } = await context.me.shotJobs(context.shot.id);
  expect(candidates[0]).toMatchObject({ mode: 'batch', modelLabel: 'MAGI-2', upscale: null });
  expect(spending.real).toEqual({ reservedCents: 0, settledCents: CENTS });
  await expectRecordsHaveFiles(context.studio);
});

test('报价同时给出两种方式；这一次可以改用实时，还没有结果的会提醒', async () => {
  const { me, shot, fake } = context;
  const { offers, quote } = await me.preview(shot);
  expect(offers).toMatchObject([
    { mode: 'batch', label: '批量', cents: CENTS, maxWaitHours: 72 },
    { mode: 'realtime', label: '实时', cents: REALTIME_CENTS, maxWaitHours: null },
  ]);
  expect(quote).toMatchObject({ mode: 'batch', cents: CENTS });
  const [batch, realtime] = offers;
  const post = (fingerprint = '', mode?: string) =>
    me.send('POST', `/api/segments/${shot.segment.id}/videos`, {
      body: { requestId: crypto.randomUUID(), fingerprint, ...(mode ? { mode } : {}) },
    });
  // 看的是批量的价格，就不能按实时提交。
  expect((await post(batch?.fingerprint, 'realtime')).statusCode).toBe(409);
  expect((await post(realtime?.fingerprint)).statusCode).toBe(409);

  fake.state.batchProgress = ['running'];
  await start();
  const slow = (await post(batch?.fingerprint, 'batch')).json<Job>();
  await wait(slow, 'submitted');
  const { notes } = await me.preview(shot);
  expect(notes.join()).toContain('还有 1 个任务没有结果（批量）');
  expect(notes.join()).toContain('每一份都可能扣费');
  const fast = (await post(realtime?.fingerprint, 'realtime')).json<Job>();
  const done = await wait(fast, 'succeeded');
  expect([done.mode, done.costCents, done.expiresAt]).toEqual(['realtime', REALTIME_CENTS, null]);
  fake.state.batchProgress = ['finished'];
  await wait(slow, 'succeeded');
});

test('模型没有批量时，默认设置不起作用，也不能指定', async () => {
  const { me, shot } = context;
  await choose(shot, null);
  const { offers, quote } = await me.preview(shot);
  expect(offers.map(({ mode }) => mode)).toEqual(['realtime']);
  const response = await me.send('POST', `/api/segments/${shot.segment.id}/videos`, {
    body: { requestId: crypto.randomUUID(), fingerprint: quote?.fingerprint, mode: 'batch' },
  });
  expect(response.statusCode).toBe(400);
});

test('提交后没有收到回答，其实已经收到：用同一个键自动再交，只有一批，不用人处理', async () => {
  context.fake.next('batch', ({ proceed, response }) => {
    proceed();
    response.destroy();
  });
  context.fake.next('batch', ({ reply }) => reply(503, sandAiError('service_unavailable')), 3);
  await start();
  const job = await submit();
  const waiting = await until(job, ({ problem }) => problem.includes('不会重复扣费'));
  // 可能已经收到了，所以不能当成没提交来取消，预算也一直占着。
  expect(waiting.status).toBe('submitting');
  expect((await act(job, 'cancel')).statusCode).toBe(409);
  expect(costOf(waiting)).toEqual({ costCents: CENTS, costState: 'reserved' });
  const done = await wait(job, 'succeeded');
  expect(messages(done)).toContain('再交一次');
  expect(messages(done)).not.toContain('不确定');
  expect(batches()).toHaveLength(1);
  expect(context.fake.count('batch')).toBe(5);
  expect(done.costCents).toBe(CENTS);
});

test('过了能放心再交的时间：标为状态不明，由人决定', async () => {
  context.fake.next('batch', ({ response }) => response.destroy(), 1000);
  await start();
  const job = await submit();
  await until(job, ({ problem }) => problem.includes('会自动再交'));
  await stop();
  await setJob(job, { resubmit_until: await ago('1 second') });
  const before = context.fake.count('batch');
  await start();
  const unknown = await wait(job, 'unknown');
  expect(costOf(unknown)).toEqual({ costCents: CENTS, costState: 'reserved' });
  expect(context.fake.count('batch')).toBe(before);
});

test('没有收到回答之后换过密钥：可能换了账户，不自动再交', async () => {
  const { me, provider, fake } = context;
  fake.next('batch', ({ response }) => response.destroy(), 1000);
  await start();
  const job = await submit();
  await until(job, ({ problem }) => problem.includes('会自动再交'));
  await stop();
  const saved = await me.send('PATCH', `/api/providers/${provider.id}`, {
    body: change(provider.version, { key: 'sk-sand-other-account' }),
  });
  expect(saved.statusCode).toBe(200);
  fake.state.key = 'sk-sand-other-account';
  const before = fake.count('batch');
  await start();
  const unknown = await wait(job, 'unknown');
  expect(unknown.problem).toContain('换过密钥');
  expect(fake.count('batch')).toBe(before);
});

test('再交时被拒绝：上一次可能已经收到，不能当成没花钱', async () => {
  context.fake.next('batch', ({ response }) => response.destroy());
  context.fake.next('batch', ({ reply }) => reply(400, sandAiError('invalid_request')));
  await start();
  const unknown = await wait(await submit(), 'unknown');
  expect(costOf(unknown)).toEqual({ costCents: CENTS, costState: 'reserved' });
});

test('再交时太频繁：上一次可能已经收到，所以不回到排队', async () => {
  context.fake.next('batch', ({ proceed, response }) => {
    proceed();
    response.destroy();
  });
  context.fake.next('batch', ({ reply }) => reply(429, sandAiError('rate_limit_exceeded')), 2);
  await start();
  const done = await wait(await submit(), 'succeeded');
  expect(done.events.map(({ status }) => status).filter((one) => one === 'queued')).toHaveLength(1);
  expect(batches()).toHaveLength(1);
});

test('太频繁：确定没有收到，回到排队再试', async () => {
  context.fake.next('batch', ({ reply }) => reply(429, sandAiError('rate_limit_exceeded')), 2);
  await start();
  const done = await wait(await submit(), 'succeeded');
  expect(messages(done)).toContain('这次没有提交成');
  expect(batches()).toHaveLength(1);
});

test('余额不足时暂停，提示充值；充值后自动继续', async () => {
  context.fake.state.batchProgress = ['paused'];
  await start();
  const job = await submit();
  const paused = await until(job, ({ providerStatus }) => providerStatus === 'paused');
  expect(paused.status).toBe('submitted');
  expect(paused.problem).toContain('充值');
  expect(paused.canStopWaiting).toBe(false);
  expect(costOf(paused)).toEqual({ costCents: CENTS, costState: 'reserved' });
  expect(await attention()).toBe(job.id);

  context.fake.state.batchProgress = ['running'];
  const resumed = await until(job, ({ providerStatus }) => providerStatus === 'running');
  expect(resumed.problem).toBe('');
  expect(await attention()).toBeNull();
  context.fake.state.batchProgress = ['finished'];
  const done = await wait(job, 'succeeded');
  // 暂停和恢复各记一次，不是每次查询都记。
  expect(done.events.filter(({ message }) => message.includes('充值'))).toHaveLength(1);
  expect(done.events.filter(({ message }) => message.includes('恢复处理'))).toHaveLength(1);
});

test('到期没有做完：算失败，释放预算，提示怎么办', async () => {
  context.fake.state.batchProgress = ['pending', 'failed'];
  context.fake.state.failure = 'batch_expired';
  await start();
  const failed = await wait(await submit(), 'failed');
  expect(failed.problem).toContain('改用实时');
  expect(costOf(failed)).toEqual({ costCents: 0, costState: 'released' });
});

test('过了最晚的时间很久还没有结果：人可以决定不再等', async () => {
  context.fake.state.batchProgress = ['running'];
  await start();
  const job = await submit();
  await until(job, ({ providerStatus }) => providerStatus === 'running');
  expect((await act(job, 'stop-waiting', { charged: false })).statusCode).toBe(409);
  await setJob(job, { expires_at: await ago('61 minutes') });
  expect((await context.me.readJob(job.id)).canStopWaiting).toBe(true);
  expect((await act(job, 'stop-waiting', { charged: false })).statusCode).toBe(200);
  expect(costOf(await context.me.readJob(job.id)).costState).toBe('released');
});

test('素材在供应商那边清掉了：不收费，重新提交时会重新上传', async () => {
  const { fake } = context;
  await start();
  await wait(await submit(), 'succeeded');
  const uploaded = fake.count('upload');
  fake.assets.clear();
  const failed = await wait(await submit(), 'failed');
  expect(failed.problem).toContain('重新提交');
  expect(costOf(failed).costState).toBe('released');
  await wait(await submit(), 'succeeded');
  expect(fake.count('upload')).toBe(uploaded * 2);
});

test('自己那一行先好了就下载；链接不能用时换新的，不重新生成', async () => {
  const { fake } = context;
  fake.state.batchProgress = ['running', 'partial'];
  fake.next('download', ({ reply }) => reply(403, {}));
  await start();
  await wait(await submit(), 'succeeded');
  // 清单里的链接不会变，所以用单个任务的编号换。
  expect(fake.count('query')).toBe(1);
  expect(fake.count('download')).toBe(2);
  expect(batches()).toHaveLength(1);
});

test.each([
  ['upload', false],
  ['batch', false],
  ['batch', true],
  ['batchQuery', false],
  ['batchResult', false],
  ['download', false],
] as const)(
  '后台在这一步被强行结束：%s（供应商已经收下：%s）。重新启动后自己接着来，只有一批',
  async (endpoint, accepted) => {
    const reached = hold(endpoint, accepted);
    await start();
    const job = await submit();
    await reached;
    await stop('kill');
    await start();
    const done = await wait(job, 'succeeded');
    expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
    expect(batches()).toHaveLength(1);
    expect(context.fake.generations.size).toBe(1);
    await expectRecordsHaveFiles(context.studio);
  },
);

test('模拟的 MAGI-2 也有批量，提交超时会自动再交，不花真钱', async () => {
  const { me, shot, studio, fake } = context;
  await choose(shot, 'simulated:magi-2');
  await start();
  const done = await wait(await me.submitVideo(shot, 'submit_timeout'), 'succeeded');
  expect(done).toMatchObject({ mode: 'batch', simulated: true, costCents: CENTS });
  expect(messages(done)).toContain('再交一次');
  const requests = await studio.db.selectFrom('simulated_requests').select('id').execute();
  expect(requests).toHaveLength(1);
  expect(fake.requests).toEqual([]);
  // 只有模拟的在等时，不提醒扣费。
  await pickShot(shot);
  expect((await me.preview(shot)).notes.join()).not.toContain('扣费');
});
