import type { Job } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { webPage } from '../../../test/support/vllm-omni.ts';
import { messages } from './magi-support.ts';
import { RELEASED, selfHostedForEachTest } from './self-hosted-support.ts';
import { costOf } from './support.ts';

const { context, start, wait, until, act } = selfHostedForEachTest();

/** 机器连得上，但一直出错。都要能结束，也不能一直显示正在生成。 */

const answers = (status: number) => () => ({ status, body: { detail: 'secret-in-message' } });
const refuseConnection = ({ response }: { response: { destroy(): void } }) => {
  response.destroy();
  return null;
};

/** 已经在生成，一直做不完。 */
async function submitRunning(): Promise<Job> {
  context.omni.state.runMs = null;
  const job = await context.me.submitVideo(context.shot);
  return until(job, ({ providerStatus }) => providerStatus === 'running');
}

test.each([
  ['密钥不对', answers(401), '密钥不对'],
  ['出错', answers(500), '服务器出错（HTTP 500）'],
  ['中间的一层报错', webPage(502), '服务器出错（HTTP 502）'],
  ['换成了网页', webPage(200), '服务器返回的是网页'],
])('查询一直%s：写明查不到进展和原因，到时间停下，修好之后能接着查', async (_, reply, reason) => {
  await start(3000);
  const job = await submitRunning();
  context.omni.break('query', reply);
  const stalled = await until(job, ({ stall }) => stall !== null);
  expect(stalled).toMatchObject({ status: 'submitted', stall: 'error', canEnd: true });
  expect(stalled.problem).toContain(`查不到进展：${reason}`);
  const stopped = await wait(job, 'failed');
  expect(stopped).toMatchObject({ stopped: true, canResume: true, stall: null, ...RELEASED });
  expect(stopped.problem).toMatch(/等了 1 分钟，先不等了。改好之后点“接着查”/);
  expect((await context.me.preview(context.shot)).pending.count).toBe(0);

  context.omni.repair();
  context.omni.finishRunning();
  expect((await act(job, 'resume')).statusCode).toBe(200);
  await wait(job, 'succeeded');
  expect(context.omni.count('create')).toBe(1);
});

test('连不上和出错轮着来：合起来算时间，不会每换一次就重新等', async () => {
  await start(2000);
  const job = await submitRunning();
  let times = 0;
  context.omni.break('query', (tools) => {
    times += 1;
    return times % 2 === 0 ? answers(500)() : refuseConnection(tools);
  });
  await wait(job, 'failed');
});

test('供应商现在打不开，例如没有了密钥：也会停下，不一直等', async () => {
  await start(500);
  const job = await submitRunning();
  await context.studio.pool.query(
    `update providers set auth = 'bearer', key_ciphertext = '\\x00', key_nonce = '\\x00', key_master = 'x', key_last4 = '0000'`,
  );
  await until(job, ({ stall }) => stall === 'error');
  const stopped = await wait(job, 'failed');
  expect(stopped).toMatchObject({ stopped: true, canResume: true, ...RELEASED });
  expect(stopped.problem).toContain('暂时不能继续。等了 1 分钟，先不等了');
});

test('查询出错时取消：照样请机器取消，马上结束', async () => {
  await start();
  const job = await submitRunning();
  context.omni.break('query', answers(500));
  await until(job, ({ stall }) => stall !== null);
  await act(job, 'cancel');
  expect(messages(await wait(job, 'cancelled'))).toContain('机器已取消，没有另外花钱');
  expect(context.omni.jobs.size).toBe(0);
});

test('查询和取消都出错：也马上结束，写明没有通知到机器', async () => {
  await start();
  const job = await submitRunning();
  context.omni.break('query', answers(401));
  context.omni.break('delete', answers(401));
  await until(job, ({ stall }) => stall !== null);
  await act(job, 'cancel');
  const cancelled = await wait(job, 'cancelled');
  expect(messages(cancelled)).toContain('没有通知到机器');
  expect(costOf(cancelled)).toEqual(RELEASED);
});

test('查得到，但一直取消不了：试过几次就结束', async () => {
  await start();
  const job = await submitRunning();
  context.omni.break('delete', answers(500));
  await act(job, 'cancel');
  expect(messages(await wait(job, 'cancelled'))).toContain('取消不了：服务器出错');
  expect(context.omni.count('delete')).toBe(3);
});

test('取消其实成功了，只是没有收到回答：写成已取消，不是失败', async () => {
  await start();
  const job = await submitRunning();
  context.omni.next('delete', (tools) => {
    tools.proceed();
    return refuseConnection(tools);
  });
  await act(job, 'cancel');
  expect(messages(await wait(job, 'cancelled'))).toContain('机器上已经没有这个任务');
  expect(context.omni.count('delete')).toBe(1);
});

test('没有进展时，人可以马上结束，之后还能接着查；好好的不能这样结束', async () => {
  await start();
  const job = await submitRunning();
  const end = () => act(job, 'stop-waiting', { charged: false });
  expect((await end()).statusCode).toBe(409);
  context.omni.break('query', answers(500));
  await until(job, ({ canEnd }) => canEnd);
  const ended = (await end()).json<Job>();
  expect(ended).toMatchObject({ status: 'failed', stopped: true, canResume: true, ...RELEASED });
  expect(ended.events.at(-1)).toMatchObject({ by: 'owner' });
  context.omni.repair();
  context.omni.finishRunning();
  await act(job, 'resume');
  await wait(job, 'succeeded');
});

test('一个小时没有结果：从开始生成算起，之后不往后推；到了才写，人可以结束', async () => {
  await start();
  const { pool } = context.studio;
  const readDeadline = async ({ id }: Pick<Job, 'id'>) => {
    const { rows } = await pool.query('select overdue_at from jobs where id = $1', [id]);
    return (rows[0].overdue_at as Date).getTime();
  };
  const job = await submitRunning();
  const deadline = await readDeadline(job);
  expect(Math.abs(deadline - Date.now() - 60 * 60_000)).toBeLessThan(30_000);
  const asked = context.omni.count('query');
  await expect
    .poll(() => context.omni.count('query'), { timeout: 20_000 })
    .toBeGreaterThan(asked + 3);
  expect(await readDeadline(job)).toBe(deadline);
  expect(await context.me.readJob(job.id)).toMatchObject({ canStopWaiting: false, canEnd: false });

  await pool.query(`update jobs set overdue_at = now() - interval '1 second' where id = $1`, [
    job.id,
  ]);
  expect(await context.me.readJob(job.id)).toMatchObject({
    ...{ canStopWaiting: true, canEnd: true, stall: null, mayStillCharge: false },
  });
  await act(job, 'stop-waiting', { charged: false });
  // 接着查时重新算，不会一回来又说一个小时没有结果。
  await act(job, 'resume');
  await until(job, ({ providerStatus }) => providerStatus === 'running');
  expect(await context.me.readJob(job.id)).toMatchObject({ canStopWaiting: false });
});

test('偶尔说没有这个任务：再问几次，恢复了就照常', async () => {
  await start();
  const job = await submitRunning();
  context.omni.next('query', answers(404), 2);
  const stalled = await until(job, ({ stall }) => stall !== null);
  expect(stalled).toMatchObject({ status: 'submitted', stall: 'missing' });
  await until(job, ({ stall }) => stall === null);
  context.omni.next('query', answers(404), 3);
  await until(job, ({ stall }) => stall === 'missing');
  await until(job, ({ stall }) => stall === null);
  context.omni.finishRunning();
  await wait(job, 'succeeded');
});

test('连续几次都说没有：认定没有了，之后想接着查也可以', async () => {
  await start();
  const job = await submitRunning();
  context.omni.break('query', answers(404));
  const lost = await wait(job, 'failed');
  expect(lost).toMatchObject({ stopped: true, canResume: true, ...RELEASED });
  expect(lost.problem).toContain('机器说没有这个任务');
  context.omni.repair();
  context.omni.finishRunning();
  await act(job, 'resume');
  await wait(job, 'succeeded');
  expect(context.omni.count('create')).toBe(1);
});

test('做好了，但一直查不到下载地址：也有时限，可以重新下载', async () => {
  context.omni.next('content', (tools) => {
    context.omni.break('query', answers(500));
    return refuseConnection(tools);
  });
  await start(2000);
  const failed = await wait(await context.me.submitVideo(context.shot), 'download_failed');
  expect(failed.problem).toContain('先不等了');
  context.omni.repair();
  await act(failed, 'retry-download');
  await wait(failed, 'succeeded');
});

test.each([500, 502, 503])(
  '提交时机器出错（%d）：不知道收下没有，请人决定，不自动重交',
  async (status) => {
    // 已经收下了，只是回答的时候出错。
    context.omni.next('create', ({ proceed }) => {
      proceed();
      return answers(status)();
    });
    await start();
    const job = await wait(await context.me.submitVideo(context.shot), 'unknown');
    expect(job.problem).toContain('不知道收下了没有');
    await expect.poll(() => context.omni.jobs.size).toBe(1);
    expect(context.omni.count('create')).toBe(1);
  },
);

test('机器说太频繁：确定没有收下，过一会儿自动再交', async () => {
  context.omni.next('create', answers(429));
  await start();
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
  expect(context.omni.count('create')).toBe(2);
});

test.each([
  ['密钥不对', answers(401), '密钥不对'],
  ['不让用', answers(403), '不让用'],
  ['没有这个接口', answers(404), '没有这个接口'],
  ['网页', webPage(200), '返回的是网页'],
])('提交前看机器时得到的是%s：马上说清原因，不等半小时', async (_, reply, reason) => {
  context.omni.break('health', reply);
  await start();
  const failed = await wait(await context.me.submitVideo(context.shot), 'failed');
  expect(failed.problem).toContain(reason);
  expect(failed.problem).not.toContain('可能正在启动');
  expect(context.omni.count('health')).toBe(1);
  expect(context.omni.count('create')).toBe(0);
});
