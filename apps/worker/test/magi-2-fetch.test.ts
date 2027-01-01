import type { ServerResponse } from 'node:http';
import type { Job, ShotJobs } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { sandAiError } from '../../../test/support/sand-ai.ts';
import { change, expectRecordsHaveFiles } from '../../api/test/support.ts';
import { KEY, magiForEachTest } from './magi-support.ts';
import { costOf } from './support.ts';

/** 5 秒，实时每秒 0.5 元。 */
const CENTS = 250;
/** 交给供应商之后：查询、下载、断开和接着来。提交在 magi-2.test.ts。 */
const { context, start, stop, pickShot, hold, wait, act, until, makeOverdue } =
  magiForEachTest('realtime');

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
