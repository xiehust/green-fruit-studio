import { recoverInterrupted, transitions } from '@green-fruit/jobs';
import {
  type EpisodeProgress,
  groupSegments,
  type Home,
  type Job,
  SAMPLE_SCRIPT,
  type Work,
} from '@green-fruit/shared';
import { sql } from 'kysely';
import { describe, expect, test } from 'vitest';
import { sandAiError } from '../../../test/support/sand-ai.ts';
import { runBreakdowns, scriptClient } from '../../../test/support/script-client.ts';
import { change, expectRecordsHaveFiles } from '../../api/test/support.ts';
import { KEY, magiForEachTest, messages } from './magi-support.ts';
import { costOf } from './support.ts';

/** 批量接口是默认的方式。5 秒，每秒 0.3 元。 */
const CENTS = 150;
const REALTIME_CENTS = 250;
const { context, start, stop, choose, pickShot, hold, wait, act, until, makeOverdue } =
  magiForEachTest('batch');

const submit = () => context.me.submitVideo(context.shot);
const batches = () => [...context.fake.batches.values()];
const setJob = (job: Job, changes: { resubmit_until?: Date; next_attempt_at?: Date }) =>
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
  expect((await context.me.preview(context.shot)).pending.count).toBe(0);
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

test('报价、整集估价、首页和集的页面，按作品默认的模型和方式算，金额对得上', async () => {
  const { me, shot, studio } = context;
  const url = `/api/works/${shot.work.id}`;
  const { version } = (await me.send('GET', url)).json<Work>();
  const defaults = { videoModel: 'magi-2', videoMode: 'batch' };
  expect((await me.send('PATCH', url, { body: change(version, defaults) })).statusCode).toBe(200);
  await choose(shot, null);
  const { quote } = await me.preview(shot);
  expect(quote).toMatchObject({ mode: 'batch', cents: CENTS });

  // 同一部作品里的拆分稿：每秒的单价和报价一样，每段按 3 个候选算。
  const scripts = scriptClient(me);
  const { episodes } = await scripts.paste(shot.work.id, SAMPLE_SCRIPT.text);
  const [id = ''] = episodes.map((episode) => episode.id);
  await scripts.submit(shot.work.id, [id]);
  await runBreakdowns(studio);
  const { content, limits, estimate } = await scripts.latest(id);
  const seconds = content.scenes
    .flatMap(({ shots }) => groupSegments(shots, limits))
    .map((shots) => shots.reduce((sum, one) => sum + one.durationMs, 0) / 1000)
    .reduce((sum, length) => sum + Math.max(4, Math.ceil(length)), 0);
  const video = estimate.parts.find(({ label }) => label.includes('MAGI-2（批量）'));
  expect(video?.cents).toBe(seconds * (CENTS / 5) * 3);

  const read = async () => {
    const query = new URLSearchParams({ monthStart: '2020-01-01T00:00:00+08:00' });
    const { works, latest, month } = (await me.send('GET', `/api/home?${query}`)).json<Home>();
    const { spending } = (
      await me.send('GET', `/api/episodes/${shot.episode.id}/progress`)
    ).json<EpisodeProgress>();
    return [
      works[0]?.spending.real,
      latest?.progress.spending.real,
      month.real.video,
      spending.real,
      (await me.shotJobs(shot.id)).budget.spending.real,
    ];
  };
  const job = await submit();
  expect(await read()).toEqual(Array(5).fill({ reservedCents: CENTS, settledCents: 0 }));
  await start();
  await wait(job, 'succeeded');
  expect(await read()).toEqual(Array(5).fill({ reservedCents: 0, settledCents: CENTS }));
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
  const { pending, offers: latest } = await me.preview(shot);
  expect(pending).toEqual({ count: 1, modes: ['batch'], paid: 0 });
  // 提醒之前的报价不能再用。
  expect((await post(realtime?.fingerprint, 'realtime')).statusCode).toBe(409);
  const fast = (await post(latest[1]?.fingerprint, 'realtime')).json<Job>();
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

test('一直查不到结果、按扣费结束的，不能当成已经付费来重新下载，要接着查', async () => {
  context.fake.state.batchProgress = ['running'];
  await start();
  const job = await submit();
  await wait(job, 'submitted');
  await stop();
  await context.studio.db
    .updateTable('jobs')
    .set({ attempts: 5 })
    .where('id', '=', job.id)
    .execute();
  expect((await act(job, 'stop-waiting', { charged: true })).statusCode).toBe(200);
  const ended = await context.me.readJob(job.id);
  expect(ended).toMatchObject({ canDownloadAgain: false, canResume: true });
  expect((await act(ended, 'retry-download')).statusCode).toBe(409);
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

/** 拆几集剧本，用模拟的文字模型。 */
async function submitBreakdowns(count: number) {
  const me = scriptClient(context.me);
  const { id: workId } = context.shot.work;
  const ids: string[] = [];
  for (let number = 0; number < count; number += 1) {
    const { episodes } = await me.paste(workId, SAMPLE_SCRIPT.text);
    ids.push(episodes[0]?.id ?? '');
  }
  await me.submit(workId, ids);
  return async () => {
    const episodes = await Promise.all(ids.map(me.readEpisode));
    return episodes.map(({ jobs }) => jobs[0] as Job);
  };
}

test('都停在提交中，后台中断了：批量留着再交，实时标为状态不明，拆剧本标为失败', async () => {
  const { me, shot, studio } = context;
  const batch = await submit();
  const { offers } = await me.preview(shot);
  const response = await me.send('POST', `/api/segments/${shot.segment.id}/videos`, {
    body: {
      requestId: crypto.randomUUID(),
      fingerprint: offers[1]?.fingerprint,
      mode: 'realtime',
    },
  });
  const realtime = response.json<Job>();
  const breakdowns = await submitBreakdowns(1);
  const [breakdown] = await breakdowns();
  const repeatable = { account: 'account', repeatable: { forMs: 60_000 } };
  await transitions.startSubmitting(studio.db, batch.id, repeatable);
  await transitions.startSubmitting(studio.db, realtime.id, { account: 'account' });
  await transitions.startSubmitting(studio.db, breakdown?.id ?? '');

  expect(await recoverInterrupted(studio.db)).toBe(2);
  const read = async ({ id }: Job) => {
    const { status, costState } = await me.readJob(id);
    return [status, costState];
  };
  expect(await read(batch)).toEqual(['submitting', 'reserved']);
  expect(await read(realtime)).toEqual(['unknown', 'reserved']);
  expect(await read(breakdown as Job)).toEqual(['failed', 'settled']);

  await setJob(batch, { resubmit_until: await ago('1 second') });
  expect(await recoverInterrupted(studio.db)).toBe(1);
  expect(await read(batch)).toEqual(['unknown', 'reserved']);
  // 每个都只处理一次。
  expect(await recoverInterrupted(studio.db)).toBe(0);
});

test('很多集正在拆，占满了拆剧本的名额：视频照样提交，没有收到回答也照样再交', async () => {
  const breakdowns = await submitBreakdowns(6);
  await start({ SIMULATED_STEP_MS: '60000' });
  const splitting = async () =>
    (await breakdowns()).filter(({ status }) => status === 'submitting').length;
  await expect.poll(splitting, { timeout: 10_000 }).toBe(4);
  context.fake.next('batch', ({ response }) => response.destroy());
  const job = await submit();
  await wait(job, 'submitted');
  expect(context.fake.count('batch')).toBe(2);
  expect(await splitting()).toBe(4);
  await stop('kill');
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
  // 由供应商接着做，我们拦不住，要说清楚；它不在“余额不足停下的”里。
  expect(paused.problem).toContain('充值后它会接着做并扣费，改过内容也一样，我们拦不住');
  const { shot, me } = context;
  expect((await me.send('GET', `/api/works/${shot.work.id}/jobs`)).json().held).toBeNull();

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
  // 供应商给了结论的，没有什么可以接着查。
  expect(failed.canResume).toBe(false);
  const { resumeWaiting } = transitions;
  const { db } = context.studio;
  expect(await resumeWaiting(db, failed, null, context.me.account.id)).toBe(false);
  expect(costOf(failed)).toEqual({ costCents: 0, costState: 'released' });
});

test('过了最晚的时间很久还没有结果：人可以决定不再等', async () => {
  context.fake.state.batchProgress = ['running'];
  await start();
  const job = await submit();
  await until(job, ({ providerStatus }) => providerStatus === 'running');
  expect((await act(job, 'stop-waiting', { charged: false })).statusCode).toBe(409);
  await makeOverdue(job);
  expect((await context.me.readJob(job.id)).canStopWaiting).toBe(true);
  expect((await act(job, 'stop-waiting', { charged: false })).statusCode).toBe(200);
  expect(costOf(await context.me.readJob(job.id)).costState).toBe('released');
});

test('供应商断了一会儿：不能按没有扣费结束，因为批次还在；先记账，恢复后把结果接回来', async () => {
  const { fake, me, shot } = context;
  fake.state.batchProgress = ['running'];
  await start();
  const job = await submit();
  await until(job, ({ providerStatus }) => providerStatus === 'running');
  fake.next('batchQuery', ({ reply }) => reply(503, sandAiError('service_unavailable')), 10_000);
  const stuck = await until(job, ({ canStopWaiting }) => canStopWaiting);
  expect(stuck.mayStillCharge).toBe(true);
  const refused = await act(job, 'stop-waiting', { charged: false });
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    expect.stringContaining('不等于以后不会扣'),
  ]);
  // 就算接口没有拦，改状态时也会再核对一次。
  const { stopWaiting } = transitions;
  expect(await stopWaiting(context.studio.db, stuck, false, me.account.id)).toBe(false);
  expect(costOf(await me.readJob(job.id)).costState).toBe('reserved');
  expect((await act(job, 'stop-waiting', { charged: true })).statusCode).toBe(200);
  expect((await me.preview(shot)).pending.count).toBe(1);
  await stop();

  fake.recover();
  fake.state.batchProgress = ['finished'];
  await start();
  expect((await act(job, 'resume')).statusCode).toBe(200);
  const done = await wait(job, 'succeeded');
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
  expect(batches()).toHaveLength(1);
  expect((await me.shotJobs(shot.id)).spending.real.settledCents).toBe(CENTS);
});

test('状态不明时，填控制台里单个任务的编号也能接回来；填了别的任务的批次会说明', async () => {
  const { fake } = context;
  fake.next('batch', ({ proceed, response }) => {
    proceed();
    response.destroy();
  });
  fake.next('batch', ({ response }) => response.destroy(), 1000);
  await start();
  const job = await submit();
  await until(job, ({ problem }) => problem.includes('会自动再交'));
  await setJob(job, { resubmit_until: await ago('1 minute') });
  const unknown = await wait(job, 'unknown');
  expect(unknown.whereToFindId).toContain('离线批次的编号');

  const [batch] = batches();
  if (!batch) throw new Error('没有批次');
  fake.state.batchProgress = ['finished'];
  const resolve = (providerJobId: string) =>
    act(unknown, 'resolve', { action: 'provider_id', providerJobId });
  batch.customId = 'another-job';
  await resolve(batch.id);
  await until(job, ({ problem }) => problem.includes('另一个任务的批次'));
  const [taskId = ''] = [...fake.generations.keys()];
  await resolve(taskId);
  const done = await wait(job, 'succeeded');
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
});

/** 提交后一直没有收到回答，变成状态不明。供应商其实已经收到了。 */
async function lost() {
  const { fake } = context;
  fake.next('batch', ({ proceed, response }) => {
    proceed();
    response.destroy();
  });
  fake.next('batch', ({ response }) => response.destroy(), 1000);
  const job = await submit();
  await until(job, ({ problem }) => problem.includes('会自动再交'));
  await setJob(job, { resubmit_until: await ago('1 minute') });
  return wait(job, 'unknown');
}

test('填成别的视频的编号：不管那个视频成功还是失败，都不取回、不记账，还能改填', async () => {
  const { fake } = context;
  fake.state.batchProgress = ['finished'];
  await start();
  const other = await wait(await submit(), 'succeeded');
  const [otherTask = ''] = [...fake.generations.keys()];
  const job = await lost();
  const resolve = (providerJobId: string) =>
    act(job, 'resolve', { action: 'provider_id', providerJobId });
  for (const status of ['succeeded', 'failed', 'canceled']) {
    fake.next('query', ({ reply }) =>
      reply(200, { status, output: { duration: 5 }, safetyIdentifier: other.id }),
    );
    expect((await resolve(otherTask)).statusCode).toBe(200);
    const back = await until(
      job,
      (latest) => latest.status === 'unknown' && latest.problem.includes('另一个视频'),
    );
    expect(costOf(back)).toEqual({ costCents: CENTS, costState: 'reserved' });
    await context.studio.db
      .updateTable('jobs')
      .set({ problem: '' })
      .where('id', '=', job.id)
      .execute();
  }

  fake.recover();
  const own = batches().find(({ customId }) => customId === job.id);
  expect((await resolve(own?.id ?? '')).statusCode).toBe(200);
  const done = await wait(job, 'succeeded');
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
});

test('人填过编号的任务，供应商说失败之后也还能改填', async () => {
  const { fake } = context;
  fake.state.batchProgress = ['failed'];
  await start();
  const job = await lost();
  const [own] = batches();
  await act(job, 'resolve', { action: 'provider_id', providerJobId: own?.id });
  const failed = await wait(job, 'failed');
  expect(failed.canResume).toBe(true);
  // 正在提交的另一个任务也还没有编号，这时填的可能是它的。
  const release = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  fake.recover();
  fake.next('batch', async ({ proceed, reply }) => {
    reached.resolve();
    await release.promise;
    const { status, body } = proceed();
    reply(status, body);
  });
  const waiting = await submit();
  await reached.promise;
  expect((await act(job, 'resume', { providerJobId: '999' })).statusCode).toBe(409);
  release.resolve();
  await wait(waiting, 'failed');
  expect((await act(job, 'resume', { providerJobId: '999' })).statusCode).toBe(200);
  await until(job, ({ problem }) => problem.includes('查不到这个编号：999'));
});

test('换过密钥之后填错编号：说的是查不到这个编号，马上就能改填', async () => {
  const { fake, me, provider } = context;
  await start();
  const job = await lost();
  await me.send('PATCH', `/api/providers/${provider.id}`, {
    body: change(provider.version, { key: KEY }),
  });
  await act(job, 'resolve', { action: 'provider_id', providerJobId: '999' });
  const back = await until(job, ({ problem }) => problem.includes('999'));
  expect(back.status).toBe('unknown');
  expect(back.problem).not.toContain('换回原来的密钥');
  fake.state.batchProgress = ['finished'];
  await act(job, 'resolve', { action: 'provider_id', providerJobId: batches()[0]?.id });
  await wait(job, 'succeeded');
});

test('接着查时，时限仍按原来的算；查询时编号已经变了就不接', async () => {
  const { studio, me } = context;
  context.fake.state.batchProgress = ['running'];
  await start();
  const job = await submit();
  const running = await until(job, ({ providerStatus }) => providerStatus === 'running');
  await makeOverdue(job);
  await act(job, 'stop-waiting', { charged: false });
  const { resumeWaiting } = transitions;
  const stale = { ...running, providerJobId: '999' };
  expect(await resumeWaiting(studio.db, stale, null, me.account.id)).toBe(false);
  await stop();
  expect((await act(job, 'resume')).json()).toMatchObject({
    status: 'submitted',
    mayStillCharge: false,
    canStopWaiting: true,
  });
});

test('几个页面同时用同一份报价提交：只有一个成功', async () => {
  const { me, shot, studio } = context;
  const { offers } = await me.preview(shot);
  const post = (index: number) =>
    me.send('POST', `/api/segments/${shot.segment.id}/videos`, {
      body: {
        requestId: crypto.randomUUID(),
        fingerprint: offers[index]?.fingerprint,
        mode: offers[index]?.mode,
      },
    });
  // 先锁住作品，让它们都核对完报价，一起等在保存的地方。
  const lock = await studio.pool.connect();
  await lock.query('begin');
  await lock.query('select from works for update');
  const posting = [0, 1, 0, 1].map(post);
  await expect
    .poll(async () => {
      const { rows } = await studio.pool.query(
        `select count(*)::int as count from pg_stat_activity
         where datname = current_database() and wait_event_type = 'Lock'`,
      );
      return rows[0].count;
    })
    .toBe(4);
  await lock.query('rollback');
  lock.release();
  const all = await Promise.all(posting);
  expect(all.map(({ statusCode }) => statusCode).sort()).toEqual([201, 409, 409, 409]);
});

test('成片被下架、不知道有没有扣费：不用再等，核对之后马上能决定', async () => {
  const { fake } = context;
  fake.state.batchProgress = ['failed'];
  fake.state.failure = 'result_unavailable';
  fake.next('query', ({ reply }) => reply(404, sandAiError('generation_not_found')), 1000);
  await start();
  const job = await submit();
  const ended = await until(job, ({ problem }) => problem.includes('不确定有没有扣费'));
  expect(ended).toMatchObject({ canStopWaiting: true, mayStillCharge: false });
  expect((await act(job, 'stop-waiting', { charged: false })).statusCode).toBe(200);
  expect(costOf(await context.me.readJob(job.id)).costState).toBe('released');
});

test('已经结算、准备下载时成片被下架：说清楚是怎么回事', async () => {
  const { fake } = context;
  fake.state.batchProgress = ['finished', 'failed'];
  fake.state.failure = 'result_unavailable';
  fake.next('download', ({ reply }) => reply(404, {}));
  fake.next('query', ({ reply }) => reply(404, sandAiError('generation_not_found')), 1000);
  await start();
  const stopped = await wait(await submit(), 'download_failed');
  expect(stopped.problem).toContain('成片已经被供应商删除或下架');
  expect(stopped.problem).not.toContain('unavailable');
  expect(costOf(stopped)).toEqual({ costCents: CENTS, costState: 'settled' });
});

test('填成还在做的别的批次：不用等它结束，马上能改填；它的期限不算到自己头上', async () => {
  const { fake, me, studio } = context;
  fake.state.batchProgress = ['running'];
  await start();
  const job = await lost();
  fake.recover();
  // studio 以外的批次，早就过了最晚的时间。
  const [own] = batches();
  if (!own) throw new Error('没有批次');
  const outside = { ...own, id: '777', key: 'outside', customId: 'outside' };
  fake.batches.set('777', { ...outside, expiresAt: '2026-01-01T00:00:00.000Z' });
  await act(job, 'resolve', { action: 'provider_id', providerJobId: '777' });
  const waiting = await until(job, ({ expiresAt }) => expiresAt !== null);
  expect(waiting).toMatchObject({ status: 'submitted', canResume: true });
  // 供应商自己给的编号不能改。
  const direct = await submit();
  await until(direct, ({ providerStatus }) => providerStatus === 'running');
  expect((await act(direct, 'resume', { providerJobId: '888' })).statusCode).toBe(409);
  const claim = { providerJobId: '888', account: null };
  const latest = await me.readJob(direct.id);
  expect(await transitions.resumeWaiting(studio.db, latest, claim, me.account.id)).toBe(false);

  await stop();
  // 填同一个，没有变化；另一个任务的，数据库会拦下。
  const same = await act(job, 'resume', { providerJobId: '777' });
  expect([same.statusCode, same.json().events.length]).toEqual([200, waiting.events.length]);
  expect((await act(job, 'resume', { providerJobId: latest.providerJobId })).statusCode).toBe(409);
  const changed = await act(job, 'resume', { providerJobId: own.id });
  // 预算一直占着，没有释放过，不能说成“重新占用”。
  const steps = messages(await context.me.readJob(job.id));
  expect(steps).toContain('预算照旧占用');
  expect(steps).not.toContain('重新占用');
  expect(changed.json()).toMatchObject({
    status: 'submitted',
    providerJobId: own.id,
    expiresAt: null,
    mayStillCharge: true,
    costCents: CENTS,
    costState: 'reserved',
  });
  fake.state.batchProgress = ['finished'];
  await start();
  const done = await wait(job, 'succeeded');
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
});

test('没有给时长，文件又比请求的短很多：不直接算完成，让人看过再决定', async () => {
  const { fake, me } = context;
  fake.state.outputDuration = null;
  const short = await fake.makeVideo(4);
  fake.next(
    'download',
    ({ response }) => {
      response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': short.length });
      response.end(short);
    },
    3,
  );
  await start();
  const stopped = await wait(await submit(), 'download_failed');
  expect(stopped.problem).toContain('请求的是 5 秒');
  expect((await me.shotJobs(context.shot.id)).candidates).toEqual([]);
  await act(stopped, 'received', { action: 'accept', mediaId: stopped.received?.mediaId });
  await wait(stopped, 'succeeded');
});

test('人填的编号，查到之后补上最晚的时间', async () => {
  const { fake } = context;
  fake.next('batch', ({ proceed, response }) => {
    proceed();
    response.destroy();
  });
  fake.next('batch', ({ response }) => response.destroy(), 1000);
  fake.state.batchProgress = ['running'];
  await start();
  const job = await submit();
  await until(job, ({ problem }) => problem.includes('会自动再交'));
  await setJob(job, { resubmit_until: await ago('1 minute') });
  await wait(job, 'unknown');
  const [batch] = batches();
  await act(job, 'resolve', { action: 'provider_id', providerJobId: batch?.id });
  const found = await until(job, ({ expiresAt }) => expiresAt !== null);
  expect(found.expiresAt).toBe(batch?.expiresAt);
});

test('在跑的时候换成另一个账户的密钥：编号留着，换回来就接着查', async () => {
  const { fake, me, provider } = context;
  fake.state.batchProgress = ['running'];
  await start();
  const job = await submit();
  const { providerJobId } = await until(job, ({ providerStatus }) => providerStatus === 'running');
  let { version } = provider;
  const changeKey = async (key: string) => {
    const url = `/api/providers/${provider.id}`;
    const saved = await me.send('PATCH', url, { body: change(version, { key }) });
    ({ version } = saved.json());
  };
  let isOther = true;
  fake.next(
    'batchQuery',
    ({ reply, proceed }) => {
      if (isOther) return reply(404, sandAiError('batch_not_found'));
      const { status, body } = proceed();
      return reply(status, body);
    },
    10_000,
  );
  fake.state.key = 'sk-sand-other-org';
  await changeKey('sk-sand-other-org');
  const waiting = await until(job, ({ problem }) => problem.includes('换回原来的密钥'));
  expect(waiting).toMatchObject({ status: 'submitted', providerJobId });
  isOther = false;
  fake.state.key = KEY;
  await changeKey(KEY);
  fake.state.batchProgress = ['finished'];
  await wait(job, 'succeeded');
});

test.each<[number | null, string]>([
  [null, '供应商没有给时长'],
  [0, '供应商没有给时长'],
  // 没有超过模型能生成的，但和请求的差很多。
  [30, '供应商说有 30 秒，和请求的差太多'],
  [2, '供应商说有 2 秒，和请求的差太多'],
  // 差 1 秒也不行：检查文件时差半秒就不收，结算不能比它松。
  [4, '供应商说有 4 秒，和请求的差太多'],
  [6, '供应商说有 6 秒，和请求的差太多'],
  [1e12, '供应商说有 1000000000000 秒，和请求的差太多'],
])('供应商给的时长是 %s：视频照样下载，按请求的时长结算并写明', async (duration, why) => {
  context.fake.state.outputDuration = duration;
  await start();
  const done = await wait(await submit(), 'succeeded');
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
  expect(messages(done)).toContain(`${why}，按请求的 5 秒结算 1.50 元`);
  expect(messages(done)).toContain('文件实际');
});

test('旧报价：别的页面刚提交过，要看过提醒才能再提交', async () => {
  const { me, shot } = context;
  const { offers } = await me.preview(shot);
  const post = (index: number) =>
    me.send('POST', `/api/segments/${shot.segment.id}/videos`, {
      body: {
        requestId: crypto.randomUUID(),
        fingerprint: offers[index]?.fingerprint,
        mode: offers[index]?.mode,
      },
    });
  expect((await post(0)).statusCode).toBe(201);
  const stale = await post(1);
  expect([stale.statusCode, stale.json().error]).toEqual([409, 'quote_changed']);
  expect((await submit()).status).toBe('queued');
});

test('旧报价：别的页面提交的那一个已经做完、没有刷新的页面也不能再提交', async () => {
  const { me, shot } = context;
  const { quote } = await me.preview(shot);
  const post = () =>
    me.send('POST', `/api/segments/${shot.segment.id}/videos`, {
      body: { requestId: crypto.randomUUID(), fingerprint: quote?.fingerprint },
    });
  await start();
  const first = await post();
  expect(first.statusCode).toBe(201);
  await wait(first.json<Job>(), 'succeeded');
  const stale = await post();
  expect([stale.statusCode, stale.json().error]).toEqual([409, 'quote_changed']);
  expect((await me.shotJobs(shot.id)).jobs).toHaveLength(1);
  expect((await submit()).status).toBe('queued');
});

test('再交之前重新上传素材，拖过了能放心再交的时间：不发出去', async () => {
  const { fake, studio } = context;
  const failing = Promise.withResolvers<void>();
  fake.next('batch', ({ response }) => {
    response.destroy();
    failing.resolve();
  });
  await start();
  const uploading = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const job = await submit();
  await failing.promise;
  fake.next('upload', async ({ reply, proceed }) => {
    uploading.resolve();
    await gate.promise;
    const { status, body } = proceed();
    reply(status, body);
  });
  await studio.db.deleteFrom('vendor_assets').execute();
  await uploading.promise;
  await setJob(job, { resubmit_until: await ago('10 minutes') });
  gate.resolve();
  await wait(job, 'unknown');
  expect(fake.count('batch')).toBe(1);
});

test('过了能放心再交的时间，后台正在运行时也不再交', async () => {
  const { fake } = context;
  fake.next('batch', ({ response }) => response.destroy(), 1000);
  await start();
  const job = await submit();
  await until(job, ({ problem }) => problem.includes('会自动再交'));
  await setJob(job, {
    resubmit_until: await ago('1 second'),
    next_attempt_at: await ago('1 second'),
  });
  // 改之前可能刚好发出了一次。
  await new Promise((resolve) => setTimeout(resolve, 200));
  const before = fake.count('batch');
  await wait(job, 'unknown');
  expect(fake.count('batch')).toBe(before);
});

test('上传期间换过密钥：这个编号属于原来的账户，不记下来', async () => {
  const { fake, me, provider, studio } = context;
  const uploading = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  fake.next('upload', async ({ reply, proceed }) => {
    uploading.resolve();
    await gate.promise;
    const { status, body } = proceed();
    reply(status, body);
  });
  await start();
  const job = await submit();
  await uploading.promise;
  fake.next('upload', ({ reply }) => reply(503, sandAiError('00006')), 1000);
  await me.send('PATCH', `/api/providers/${provider.id}`, {
    body: change(provider.version, { key: KEY }),
  });
  gate.resolve();
  await until(job, ({ problem }) => problem.includes('素材还没有上传好'));
  expect(await studio.db.selectFrom('vendor_assets').selectAll().execute()).toEqual([]);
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
  const made = studio.db.selectFrom('media_files').select(['width', 'height']);
  expect(await made.where('id', '=', done.result?.mediaId ?? '').executeTakeFirstOrThrow()).toEqual(
    { width: 1080, height: 1920 },
  );
  expect(messages(done)).toContain('再交一次');
  const requests = await studio.db.selectFrom('simulated_requests').select('id').execute();
  expect(requests).toHaveLength(1);
  expect(fake.requests).toEqual([]);
  // 只有模拟的在等时，不提醒扣费。
  await pickShot(shot);
  expect((await me.preview(shot)).pending.count).toBe(0);
});

describe('正好在提交时取消，又没有收到回答：不再交，先问供应商收到没有', () => {
  const cancelNow = (job: Job) => context.me.post(`/api/batches/${job.requestId}/cancel`);
  /** 供应商收下了没有，回答都断开。 */
  async function breakOff(isReceived: boolean) {
    const hit = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    context.fake.next('batch', async ({ proceed, response }) => {
      if (isReceived) proceed();
      hit.resolve();
      await go.promise;
      response.destroy();
    });
    await start();
    const job = await submit();
    await hit.promise;
    expect(await cancelNow(job)).toMatchObject({ cancelled: 0, submitting: 1 });
    return { job, answer: () => go.resolve() };
  }

  test('没有收到：取消，释放预算，一个会花钱的都没有建', async () => {
    const { job, answer } = await breakOff(false);
    answer();
    const cancelled = await wait(job, 'cancelled');
    expect(messages(cancelled)).toContain('问过供应商，它没有收到这一次');
    expect(messages(cancelled)).not.toContain('再交一次');
    expect(costOf(cancelled)).toEqual({ costCents: 0, costState: 'released' });
    // 问的那一份生成不了，还占住了编号，原来那一次晚到也不会再建。
    expect(batches()).toMatchObject([{ key: job.id, total: 2, body: { model: 'cancelled' } }]);
    expect(context.fake.generations.size).toBe(0);
  });

  test('收到了：照收下的记，写明没有取消', async () => {
    const { job, answer } = await breakOff(true);
    answer();
    const done = await wait(job, 'succeeded');
    expect(messages(done)).toContain('没有取消');
    expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
    expect(batches()).toMatchObject([{ key: job.id, total: 1 }]);
    expect(context.fake.generations.size).toBe(1);
  });

  test('供应商说不清：标为状态不明，写明取消过；人核对之后可以结束', async () => {
    const { job, answer } = await breakOff(true);
    context.fake.next('batch', ({ reply }) => reply(400, sandAiError('invalid_request')));
    answer();
    const unknown = await wait(job, 'unknown');
    expect(unknown.problem).toContain('你取消过，可能已经扣费');
    expect(messages(unknown)).toContain('你取消过，可能已经扣费');
    expect(costOf(unknown)).toEqual({ costCents: CENTS, costState: 'reserved' });
    await act(unknown, 'resolve', { action: 'not_submitted' });
    expect(costOf(await context.me.readJob(job.id))).toEqual({
      costCents: 0,
      costState: 'released',
    });
  });

  test('已经在等着再交时才取消，一直问不到：过了时间标为状态不明，重启之后也不再交', async () => {
    context.fake.next('batch', ({ response }) => response.destroy(), 1000);
    await start();
    const job = await submit();
    await until(job, ({ problem }) => problem.includes('会自动再交'));
    await stop('kill');
    await cancelNow(job);
    await start();
    const asking = await until(job, ({ problem }) => problem.includes('正在问它上一次收到没有'));
    expect(asking.problem).toContain('你取消过，不会再交');
    await stop();
    await setJob(job, { resubmit_until: await ago('1 second') });
    await start();
    const unknown = await wait(job, 'unknown');
    expect(unknown.problem).toContain('你取消过，可能已经扣费');
    expect(batches()).toEqual([]);
  });

  test('收到了回答：照收下的记，不标为状态不明', async () => {
    const hit = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    context.fake.next('batch', async ({ proceed, reply }) => {
      const { status, body } = proceed();
      hit.resolve();
      await go.promise;
      reply(status, body);
    });
    await start();
    const job = await submit();
    await hit.promise;
    await cancelNow(job);
    go.resolve();
    const done = await wait(job, 'succeeded');
    expect(messages(done)).toContain('没有取消');
    expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
    expect(batches()).toHaveLength(1);
  });
});
