import type { ServerResponse } from 'node:http';
import type { Job, ShotJobs } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { sandAiError } from '../../../test/support/sand-ai.ts';
import { change, expectRecordsHaveFiles } from '../../api/test/support.ts';
import { KEY, magiForEachTest, messages } from './magi-support.ts';
import { costOf } from './support.ts';

/** 5 秒，实时每秒 0.5 元。 */
const CENTS = 250;
const { context, start, stop, choose, pickShot, hold, wait, act, until, makeOverdue } =
  magiForEachTest('realtime');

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

test('查询偶尔报错：接着查', async () => {
  context.fake.next('query', ({ reply }) => reply(503, sandAiError('service_unavailable')), 2);
  context.fake.next('query', ({ response }) => response.destroy());
  await start();
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
});

/** 建好任务之后密钥失效，一直查询失败，直到人可以决定不再等。 */
async function stuck() {
  context.fake.state.progress = ['processing'];
  await start();
  const job = await wait(await context.me.submitVideo(context.shot), 'submitted');
  expect(job.canStopWaiting).toBe(false);
  expect((await act(job, 'stop-waiting', { charged: false })).statusCode).toBe(409);
  context.fake.state.key = 'sk-sand-changed';
  await expect
    .poll(async () => (await context.me.readJob(job.id)).canStopWaiting, { timeout: 20_000 })
    .toBe(true);
  const latest = await context.me.readJob(job.id);
  expect(latest.problem).toContain('密钥无效');
  expect(costOf(latest)).toEqual({ costCents: CENTS, costState: 'reserved' });
  const progress = (
    await context.me.send('GET', `/api/episodes/${context.shot.episode.id}/progress`)
  ).json();
  expect(progress.shots[0].attentionJobId).toBe(job.id);
  return latest;
}

test('密钥失效、一直查不到：供应商可能还在做，只能先按扣费记账；修好之后能把结果接回来', async () => {
  const job = await stuck();
  expect(job.mayStillCharge).toBe(true);
  expect((await act(job, 'stop-waiting', {})).statusCode).toBe(400);
  const refused = await act(job, 'stop-waiting', { charged: false });
  expect(refused.statusCode).toBe(409);
  expect(refused.json().message).toContain('不等于以后不会扣');
  expect((await act(job, 'resume')).statusCode).toBe(409);

  const stopped = (await act(job, 'stop-waiting', { charged: true })).json<Job>();
  expect(stopped).toMatchObject({ status: 'failed', canResume: true, mayStillCharge: false });
  expect(costOf(stopped)).toEqual({ costCents: CENTS, costState: 'settled' });
  expect(stopped.problem).toContain(job.providerJobId);
  expect(stopped.events.at(-1)?.by).toBe('owner');
  // 重复点不会再改一次。
  expect((await act(job, 'stop-waiting', { charged: true })).statusCode).toBe(409);
  // 供应商可能还在做，再报价时要提醒。
  expect((await context.me.preview(context.shot)).pending.count).toBe(1);

  context.fake.state.key = KEY;
  context.fake.state.progress = ['succeeded'];
  const resumed = (await act(job, 'resume')).json<Job>();
  expect(resumed).toMatchObject({ status: 'submitted', canResume: false });
  expect(costOf(resumed)).toEqual({ costCents: CENTS, costState: 'reserved' });
  const done = await wait(job, 'succeeded');
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
  expect(context.fake.count('create')).toBe(1);
});

test('供应商一直说正在生成：超过 24 小时可以按没有扣费结束，之后仍能接着查', async () => {
  context.fake.state.progress = ['processing'];
  await start();
  const job = await wait(await context.me.submitVideo(context.shot), 'submitted');
  await until(job, ({ providerStatus }) => providerStatus === 'running');
  const { overdue_at } = await context.studio.db
    .selectFrom('jobs')
    .select('overdue_at')
    .where('id', '=', job.id)
    .executeTakeFirstOrThrow();
  const hours = ((overdue_at?.getTime() ?? 0) - Date.now()) / 3_600_000;
  expect(hours).toBeGreaterThan(23.9);
  expect(hours).toBeLessThan(24.1);
  expect((await act(job, 'stop-waiting', { charged: false })).statusCode).toBe(409);

  await makeOverdue(job);
  expect(await context.me.readJob(job.id)).toMatchObject({
    canStopWaiting: true,
    mayStillCharge: false,
  });
  const stopped = (await act(job, 'stop-waiting', { charged: false })).json<Job>();
  expect(costOf(stopped)).toEqual({ costCents: 0, costState: 'released' });
  expect(stopped.problem).toContain('之后仍可能有结果');
  context.fake.state.progress = ['succeeded'];
  expect((await act(job, 'resume')).statusCode).toBe(200);
  expect((await wait(job, 'succeeded')).costCents).toBe(CENTS);
});

test('确认没有提交之后又在控制台找到了：填上编号，能接着查', async () => {
  context.fake.next('create', ({ proceed, response }) => {
    proceed();
    response.destroy();
  });
  await start();
  const unknown = await wait(await context.me.submitVideo(context.shot), 'unknown');
  // 没有防重复的，马上就标为状态不明，不等后面的检查。
  expect(unknown.problem).toContain('断开');
  expect((await context.me.preview(context.shot)).pending.count).toBe(1);
  await act(unknown, 'resolve', { action: 'not_submitted' });
  expect((await act(unknown, 'resume')).statusCode).toBe(400);
  const [providerJobId] = [...context.fake.generations.keys()];
  expect((await act(unknown, 'resume', { providerJobId })).statusCode).toBe(200);
  const done = await wait(unknown, 'succeeded');
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
});

test('换上新密钥就自动接着来，不用重新启动', async () => {
  const job = await stuck();
  context.fake.state.progress = ['succeeded'];
  const response = await context.me.send('PATCH', `/api/providers/${context.provider.id}`, {
    body: change(context.provider.version, { key: 'sk-sand-changed' }),
  });
  expect(response.statusCode).toBe(200);
  await wait(job, 'succeeded');
  // 新密钥可能是另一个账户的，旧账户里的素材不能再用。
  expect(await context.studio.db.selectFrom('vendor_assets').selectAll().execute()).toEqual([]);
});

test('停用供应商：没提交的结束，已经提交的照常完成', async () => {
  context.fake.state.progress = ['processing'];
  await start();
  const submitted = await wait(await context.me.submitVideo(context.shot), 'submitted');
  await stop();
  const queued = await context.me.submitVideo(context.shot);
  await context.me.post(`/api/providers/${context.provider.id}/disable`);
  expect((await context.me.preview(context.shot)).problems.join()).toContain('停用');
  context.fake.state.progress = ['succeeded'];
  await start();
  const failed = await wait(queued, 'failed');
  expect(failed.problem).toContain('没有提交');
  expect(costOf(failed).costState).toBe('released');
  await wait(submitted, 'succeeded');
  expect(context.fake.generations.size).toBe(1);
  // 用过的供应商不能删除，否则已经花钱的任务就查不了了。
  expect(
    (await context.me.send('DELETE', `/api/providers/${context.provider.id}`)).statusCode,
  ).toBe(409);
});

const partial = (response: ServerResponse, bytes: Buffer, length = bytes.length) => {
  response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': length });
  response.write(bytes);
};

test('链接过期、下载中断：重新查询拿新的链接，不重新生成', async () => {
  const video = await context.fake.makeVideo(5);
  context.fake.next('download', ({ reply }) => reply(403, {}));
  context.fake.next('download', ({ response }) => {
    partial(response, video.subarray(0, 2000), video.length);
    setTimeout(() => response.destroy(), 30);
  });
  await start();
  const done = await wait(await context.me.submitVideo(context.shot), 'succeeded');
  const [generation] = [...context.fake.generations.values()];
  expect(generation).toMatchObject({ downloads: 3, queries: 5 });
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
  expect(context.fake.count('create')).toBe(1);
  await expectRecordsHaveFiles(context.studio);
});

test('返回错误的文件：不当成结果，等人处理；重试后正常', async () => {
  const wrong = [
    Buffer.from('<html>expired</html>'),
    await context.fake.makeVideo(4),
    Buffer.alloc(3000),
  ];
  for (const bytes of wrong) {
    context.fake.next('download', ({ response }) => {
      partial(response, bytes);
      response.end();
    });
  }
  await start();
  const stopped = await wait(await context.me.submitVideo(context.shot), 'download_failed');
  expect(costOf(stopped)).toEqual({ costCents: CENTS, costState: 'settled' });
  expect((await context.me.shotJobs(context.shot.id)).candidates).toEqual([]);
  // 三份里只有短了一秒的那份能播放，留下来给人看。
  expect(stopped.received?.durationMs).toBeLessThan(4500);
  expect((await act(stopped, 'retry-download')).statusCode).toBe(200);
  await wait(stopped, 'succeeded');
  expect(context.fake.count('create')).toBe(1);
});

test('已经生成好，但供应商不给下载地址：钱照记，等人处理', async () => {
  context.fake.next(
    'query',
    ({ reply }) => reply(200, { status: 'succeeded', output: { videoUrl: null, duration: 5 } }),
    3,
  );
  await start();
  const stopped = await wait(await context.me.submitVideo(context.shot), 'download_failed');
  expect(stopped.problem).toContain('没有给下载地址');
  expect(costOf(stopped)).toEqual({ costCents: CENTS, costState: 'settled' });
});

test('下载的域名不认识：不下载，写明怎么办；放行之后接着下载', async () => {
  await start({ SAND_AI_DOWNLOAD_DOMAINS: '' });
  const stopped = await wait(await context.me.submitVideo(context.shot), 'download_failed');
  expect(stopped.problem).toContain('SAND_AI_DOWNLOAD_DOMAINS');
  // 钱已经付了，再报价时先提醒把它下载好。
  expect((await context.me.preview(context.shot)).pending).toMatchObject({ count: 0, paid: 1 });
  expect(context.fake.count('download')).toBe(0);
  // 自动重试没有用，所以马上停下来，不再查。
  expect([...context.fake.generations.values()]).toMatchObject([{ queries: 3 }]);
  await stop();
  await start();
  await act(stopped, 'retry-download');
  await wait(stopped, 'succeeded');
  expect(context.fake.count('create')).toBe(1);
});

test('付过费的视频，决定不要了之后还能重新下载，不再花钱；也不能当成没有扣费', async () => {
  await start({ SAND_AI_DOWNLOAD_DOMAINS: '' });
  const stopped = await wait(await context.me.submitVideo(context.shot), 'download_failed');
  await act(stopped, 'received', { action: 'give_up' });
  const ended = await wait(stopped, 'failed');
  expect(ended).toMatchObject({ canDownloadAgain: true, canResume: false, stopped: false });
  expect(costOf(ended)).toEqual({ costCents: CENTS, costState: 'settled' });
  // 已经决定不要，再报价时不再提醒。
  expect((await context.me.preview(context.shot)).pending).toMatchObject({ count: 0, paid: 0 });
  expect((await act(ended, 'stop-waiting', { charged: false })).statusCode).toBe(409);
  await stop();
  await start();
  expect((await act(ended, 'retry-download')).statusCode).toBe(200);
  const done = await wait(ended, 'succeeded');
  expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
  expect(context.fake.count('create')).toBe(1);
});

test('没有生成出来的，不能重新下载', async () => {
  context.fake.next('create', ({ reply }) => reply(400, sandAiError('invalid_request')));
  await start();
  const failed = await wait(await context.me.submitVideo(context.shot), 'failed');
  expect(failed.canDownloadAgain).toBe(false);
  expect((await act(failed, 'retry-download')).statusCode).toBe(409);
});

test.each(['upload', 'query', 'download'] as const)(
  '后台在这一步被强行结束：%s。重新启动后接着来，只生成一次',
  async (endpoint) => {
    const reached = hold(endpoint);
    await start();
    const job = await context.me.submitVideo(context.shot);
    await reached;
    await stop('kill');
    await start();
    const done = await wait(job, 'succeeded');
    expect(costOf(done)).toEqual({ costCents: CENTS, costState: 'settled' });
    expect(context.fake.count('create')).toBe(1);
    await expectRecordsHaveFiles(context.studio);
  },
);

test.each([true, false])(
  '建任务途中被强行结束，供应商收到了：%s。状态不明，不自动重交',
  async (accepted) => {
    const reached = hold('create', accepted);
    await start();
    const job = await context.me.submitVideo(context.shot);
    await reached;
    await stop('kill');
    await start();
    const unknown = await wait(job, 'unknown');
    expect(costOf(unknown)).toEqual({ costCents: CENTS, costState: 'reserved' });
    expect(context.fake.count('create')).toBe(1);
    const [id] = [...context.fake.generations.keys()];
    const resolution = id
      ? { action: 'provider_id', providerJobId: id }
      : { action: 'not_submitted' };
    expect((await act(unknown, 'resolve', resolution)).statusCode).toBe(200);
    const ended = await wait(job, accepted ? 'succeeded' : 'cancelled');
    expect(ended.costCents).toBe(accepted ? CENTS : 0);
    expect(context.fake.count('create')).toBe(1);
  },
);

test('有台词时，把整段配音作为参考音频一起送过去，并提醒配音是模拟的', async () => {
  const spoken = await context.me.newReadyShot({ texts: ['你来了。'] });
  await pickShot(spoken.shot);
  await start();
  await context.me.speak(context.shot.id);
  await expect
    .poll(async () => (await context.me.shotJobs(context.shot.id)).lines[0]?.take, {
      timeout: 15_000,
    })
    .toBeTruthy();
  const { simulatedSpeech, quote } = await context.me.preview(context.shot);
  expect(simulatedSpeech).toBe(true);
  expect(quote).toMatchObject({ simulated: false });
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
  const [generation] = [...context.fake.generations.values()];
  const parts = generation?.body.parts ?? [];
  expect(parts.at(-1)?.type).toBe('reference_audio');
  expect(parts[0]?.text).toContain('“你来了。”');
  const { spending }: ShotJobs = await context.me.shotJobs(context.shot.id);
  expect(spending.real.settledCents).toBe(CENTS);
  expect(spending.simulated.settledCents).toBeGreaterThan(0);
});
