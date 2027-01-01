import { expect, test } from 'vitest';
import { sandAiError } from '../../../test/support/sand-ai.ts';
import { expectRecordsHaveFiles } from '../../api/test/support.ts';
import { magiForEachTest, messages } from './magi-support.ts';
import { costOf } from './support.ts';

/** 5 秒，实时每秒 0.5 元。 */
const CENTS = 250;
const { context, start, choose, wait, act } = magiForEachTest('realtime');

test('从提交到保存：直接是 1080p，花费记在真实的一边', async () => {
  await start();
  const job = await context.me.submitVideo(context.shot);
  expect(job).toMatchObject({ simulated: false, modelLabel: 'MAGI-2', estimatedCents: CENTS });
  const done = await wait(job, 'succeeded');
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
  expect(done.result?.durationMs).toBeGreaterThan(4900);

  const { spending, candidates } = await context.me.shotJobs(context.shot.id);
  expect(spending).toEqual({
    real: { reservedCents: 0, settledCents: CENTS },
    simulated: { reservedCents: 0, settledCents: 0 },
  });
  expect(candidates[0]).toMatchObject({ modelLabel: 'MAGI-2', upscale: null, expired: false });
  const [generation] = [...context.fake.generations.values()];
  expect(generation?.body.parts[0]?.text).toBe(candidates[0]?.prompt);
  // 参考图只上传一次，第二个任务直接用。
  const uploaded = context.fake.count('upload');
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
  expect(context.fake.count('upload')).toBe(uploaded);
  await expectRecordsHaveFiles(context.studio);
});

test('带着白模：先上传视频，再写成 reference_video，价格不变', async () => {
  const before = await context.me.preview(context.shot);
  await context.me.post(`/api/segments/${context.shot.segment.id}/previz`, {
    requestId: crypto.randomUUID(),
    code: "camera(1, { look: [0, 1, 0] })\nbeat([0, 2], '起风')",
    replaces: null,
  });
  const after = await context.me.preview(context.shot);
  expect(after.quote?.cents).toBe(before.quote?.cents);
  expect(after.quote?.fingerprint).not.toBe(before.quote?.fingerprint);
  await start();
  // 五秒的白模要先画成视频，核少的机器要十几秒。
  await wait(await context.me.submitVideo(context.shot), 'succeeded', 60_000);
  const [generation] = [...context.fake.generations.values()];
  const { parts } = generation?.body ?? { parts: [] };
  expect(parts.at(-1)).toEqual({
    type: 'reference_video',
    video: { assetId: expect.any(String) },
  });
  expect(parts[0]?.text).toContain('@视频1：灰色的 3D 动作预演');
  await expectRecordsHaveFiles(context.studio);
}, 90_000);

test('MAGI-2.5 带着白模：报价、占用和结算都算上白模的钱；用同一把密钥', async () => {
  await choose(context.shot, 'magi-2-5');
  expect((await context.me.preview(context.shot)).quote?.cents).toBe(CENTS);
  await context.me.post(`/api/segments/${context.shot.segment.id}/previz`, {
    requestId: crypto.randomUUID(),
    code: "camera(1, { look: [0, 1, 0] })\nbeat([0, 2], '起风')",
    replaces: null,
  });
  // 5 秒：出视频每秒 0.5 元，白模每秒 0.3 元。
  expect((await context.me.preview(context.shot)).quote?.cents).toBe(400);
  await start();
  const job = await context.me.submitVideo(context.shot);
  expect(job).toMatchObject({ simulated: false, modelLabel: 'MAGI-2.5', estimatedCents: 400 });
  const done = await wait(job, 'succeeded', 60_000);
  expect(costOf(done)).toEqual({ costCents: 400, costState: 'settled' });
  const [generation] = [...context.fake.generations.values()];
  expect(generation?.body).toMatchObject({ model: 'magi-2-5' });
}, 90_000);

test('供应商说没有按参考视频收费：照它结算，不算上白模的钱', async () => {
  context.fake.state.chargesVideo = false;
  await choose(context.shot, 'magi-2-5');
  await context.me.post(`/api/segments/${context.shot.segment.id}/previz`, {
    requestId: crypto.randomUUID(),
    code: "camera(1, { look: [0, 1, 0] })\nbeat([0, 2], '起风')",
    replaces: null,
  });
  await start();
  const job = await context.me.submitVideo(context.shot);
  expect(job.estimatedCents).toBe(400);
  const done = await wait(job, 'succeeded', 60_000);
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
  expect(messages(done)).toContain('按实际用量结算 2.50 元');
}, 90_000);

test('没有开通 MAGI-2.5：任务失败，写明怎么办，不花钱', async () => {
  context.fake.state.closedModels = ['magi-2-5'];
  await choose(context.shot, 'magi-2-5');
  await start();
  const failed = await wait(await context.me.submitVideo(context.shot), 'failed');
  expect(messages(failed)).toContain('还没有开通这个视频模型');
  expect(costOf(failed)).toEqual({ costCents: 0, costState: 'released' });
});

test('模拟的和真实的任务同时进行，各找各的供应商', async () => {
  const real = await context.me.submitVideo(context.shot);
  await choose(context.shot, 'simulated:magi-2');
  const magi = await context.me.submitVideo(context.shot);
  await choose(context.shot, null);
  const h3 = await context.me.submitVideo(context.shot);
  await start();
  for (const job of [real, magi, h3]) await wait(job, 'succeeded');
  expect(context.fake.generations.size).toBe(1);
  const simulated = await context.studio.db
    .selectFrom('simulated_requests')
    .select('payload')
    .execute();
  expect(simulated.map(({ payload }) => (payload as { model: string }).model).sort()).toEqual([
    'MiniMax-H3',
    'magi-2',
  ]);
  const { candidates } = await context.me.shotJobs(context.shot.id);
  expect(candidates.map(({ modelLabel, upscale }) => [modelLabel, upscale !== null])).toEqual([
    ['模拟 MiniMax H3', true],
    ['模拟 MAGI-2', false],
    ['MAGI-2', false],
  ]);
});

test.each([
  ['generation_failed', '生成失败'],
  ['content_policy_violation', '审核不通过'],
  ['insufficient_credits', '余额不足'],
])('生成之后才失败（%s）：释放预算', async (code, reason) => {
  context.fake.state.progress = ['queued', 'failed'];
  context.fake.state.failure = code;
  await start();
  const failed = await wait(await context.me.submitVideo(context.shot), 'failed');
  expect(failed.problem).toContain(reason);
  expect(costOf(failed)).toEqual({ costCents: 0, costState: 'released' });
});

test('提交时就被拒绝：结束并释放，不再重试', async () => {
  context.fake.next('create', ({ reply }) => reply(400, sandAiError('content_policy_violation')));
  await start();
  const failed = await wait(await context.me.submitVideo(context.shot), 'failed');
  expect(failed.problem).toContain('审核不通过');
  expect(costOf(failed)).toEqual({ costCents: 0, costState: 'released' });
  expect(context.fake.count('create')).toBe(1);
});

test('太频繁：回到排队，自动再试，只建一个任务', async () => {
  context.fake.next('upload', ({ reply }) => reply(429, sandAiError('00009')), 2);
  context.fake.next('create', ({ reply }) => reply(429, sandAiError('rate_limit_exceeded')), 2);
  await start();
  const job = await context.me.submitVideo(context.shot);
  // 等的时候预算一直占着。
  await expect.poll(async () => (await context.me.readJob(job.id)).problem).toContain('自动再试');
  expect(costOf(await context.me.readJob(job.id))).toEqual({
    costCents: CENTS,
    costState: 'reserved',
  });
  const done = await wait(job, 'succeeded');
  expect(done.problem).toBe('');
  expect(messages(done)).toContain('过一会儿自动再试');
  expect(context.fake.count('create')).toBe(3);
  expect(context.fake.generations.size).toBe(1);
});

test('排队等着再试时，人可以取消', async () => {
  context.fake.next('create', ({ reply }) => reply(429, sandAiError('rate_limit_exceeded')), 50);
  await start();
  const job = await context.me.submitVideo(context.shot);
  await expect.poll(async () => messages(await context.me.readJob(job.id))).toContain('自动再试');
  await expect
    .poll(async () => (await act(job, 'cancel')).statusCode, { timeout: 10_000 })
    .toBe(200);
  const cancelled = await context.me.readJob(job.id);
  expect(cancelled.status).toBe('cancelled');
  expect(costOf(cancelled)).toEqual({ costCents: 0, costState: 'released' });
});

test('素材本身不行，上传就被拒绝：没有提交，释放预算', async () => {
  context.fake.next('upload', ({ reply }) => reply(400, sandAiError('00202')));
  await start();
  const failed = await wait(await context.me.submitVideo(context.shot), 'failed');
  expect(failed.problem).toContain('没有提交');
  expect(costOf(failed).costState).toBe('released');
  expect(context.fake.count('create')).toBe(0);
});

test('建任务时断开、其实已经收到：状态不明，不自动重交；填上编号就接着来', async () => {
  context.fake.next('create', ({ proceed, response }) => {
    proceed();
    response.destroy();
  });
  await start();
  const unknown = await wait(await context.me.submitVideo(context.shot), 'unknown');
  expect(costOf(unknown)).toEqual({ costCents: CENTS, costState: 'reserved' });
  expect(unknown.whereToFindId).toContain('控制台');
  expect((await context.me.send('GET', `/api/jobs/${unknown.id}/clues`)).json()).toEqual([]);
  expect(context.fake.count('create')).toBe(1);

  // 填错了编号，查不到，仍然等人处理。
  const resolve = (providerJobId: string) =>
    act(unknown, 'resolve', { action: 'provider_id', providerJobId });
  expect((await resolve('123')).statusCode).toBe(200);
  await expect
    .poll(async () => (await context.me.readJob(unknown.id)).problem)
    .toContain('查不到这个编号');
  const [id = ''] = [...context.fake.generations.keys()];
  expect((await resolve(id)).statusCode).toBe(200);
  const done = await wait(unknown, 'succeeded');
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
  expect(context.fake.count('create')).toBe(1);
});

test('供应商返回的标识和我们写的不一样：编号是它给的，照常取回，不丢掉付过费的结果', async () => {
  context.fake.next(
    'query',
    ({ reply, proceed }) => {
      const { status, body } = proceed() as { status: number; body: object };
      reply(status, { ...body, safetyIdentifier: 'CHANGED-BY-VENDOR' });
    },
    1000,
  );
  await start();
  const done = await wait(await context.me.submitVideo(context.shot), 'succeeded');
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
});

test('提交之后不能取消，说明原因', async () => {
  context.fake.state.progress = ['processing'];
  await start();
  const job = await wait(await context.me.submitVideo(context.shot), 'submitted');
  expect(job.canCancel).toBe(false);
  const refused = await act(job, 'cancel');
  expect(refused.statusCode).toBe(409);
  expect(refused.json().message).toContain('没有取消接口');
  expect((await context.me.readJob(job.id)).cancelRequested).toBe(false);
});
