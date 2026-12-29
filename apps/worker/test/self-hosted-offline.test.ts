import { transitions } from '@green-fruit/jobs';
import type { EpisodeProgress, Home, Job, Provider } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { messages } from './magi-support.ts';
import { RELEASED, selfHostedForEachTest } from './self-hosted-support.ts';
import { costOf } from './support.ts';

const { context, start, stop, wait, until, act } = selfHostedForEachTest();

/** 机器平时是关着的，也随时可能被收回：没有回答、连不上、重新开过。 */

test('提交没有收到回答：不自动重交，由人结束后重新生成', async () => {
  context.omni.next('create', ({ response, proceed }) => {
    proceed();
    response.destroy();
    return null;
  });
  await start();
  const unknown = await wait(await context.me.submitVideo(context.shot), 'unknown');
  expect(unknown.problem).toContain('没有收到回答');
  expect(context.omni.count('create')).toBe(1);
  const ended = await act(unknown, 'resolve', { action: 'not_submitted' });
  expect(ended.json<Job>()).toMatchObject({ status: 'cancelled', ...RELEASED });
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
});

test.each(['off', 'gone'] as const)(
  '提交时机器没开（%s）：说清原因，开了自动接着交',
  async (how) => {
    if (how === 'off') await context.omni.turnOff();
    else context.omni.state.isGone = true;
    await start();
    const job = await context.me.submitVideo(context.shot);
    const waiting = await until(job, ({ problem }) => problem.includes('连不上'));
    expect(waiting).toMatchObject({ status: 'queued', canCancel: true, stall: 'off' });
    expect(waiting.problem).toContain('“我的机器”没有开，或者隧道断了');
    if (how === 'off') await context.omni.turnOnAgain();
    else context.omni.state.isGone = false;
    await wait(job, 'succeeded');
    // 机器没了时，隧道的这一头还能连上。先看过它在不在，所以没有一次弄不清收到没有。
    expect(context.omni.count('create')).toBe(1);
  },
);

test('正在启动、还不能用时等它，不算失败', async () => {
  context.omni.next('health', () => ({ status: 503, body: {} }), 2);
  await start();
  const job = await context.me.submitVideo(context.shot);
  await until(job, ({ problem }) => problem.includes('可能正在启动'));
  await wait(job, 'succeeded');
});

test('提交时一直连不上：到时间就结束，不一直等', async () => {
  await context.omni.turnOff();
  await start(300);
  const failed = await wait(await context.me.submitVideo(context.shot), 'failed');
  expect(failed.problem).toContain('等了 1 分钟，先不再试，没有交上去');
  expect(costOf(failed)).toEqual(RELEASED);
});

test('生成途中隧道断了：说清原因，接好后把结果取回来，不重新提交', async () => {
  context.omni.state.runMs = null;
  await start();
  const job = await context.me.submitVideo(context.shot);
  await until(job, ({ providerStatus }) => providerStatus === 'running');
  await context.omni.turnOff();
  const lost = await until(job, ({ problem }) => problem !== '');
  expect(lost).toMatchObject({ status: 'submitted', stall: 'off', canEnd: true });
  const { rows } = await context.studio.pool.query(
    'select episode_id as id from shots join scenes on scenes.id = shots.scene_id where shots.id = $1',
    [context.shot.id],
  );
  const progress = await context.me.send('GET', `/api/episodes/${rows[0].id}/progress`);
  const { shots } = progress.json<EpisodeProgress>();
  expect(shots.find(({ shotId }) => shotId === context.shot.id)).toMatchObject({
    active: 'off',
    attentionJobId: null,
  });
  expect(lost.problem).toContain('“我的机器”没有开，或者隧道断了');
  context.omni.finishRunning();
  await context.omni.reconnect();
  expect(await wait(job, 'succeeded')).toMatchObject({ problem: '', stall: null });
  expect(context.omni.count('create')).toBe(1);
});

test('一直连不上：到时间就停下，马上能重新生成；隧道接好后也能接着查', async () => {
  context.omni.state.runMs = null;
  await start(300);
  const job = await context.me.submitVideo(context.shot);
  await until(job, ({ providerStatus }) => providerStatus === 'running');
  context.omni.state.isGone = true;
  const stopped = await wait(job, 'failed');
  expect(stopped).toMatchObject({ stopped: true, canResume: true, ...RELEASED });
  expect(stopped.problem).toContain('等了 1 分钟，先不等了');
  // 不会再扣费，所以不算还在等。
  expect((await context.me.preview(context.shot)).pending.count).toBe(0);
  context.omni.state.isGone = false;
  context.omni.finishRunning();
  expect((await act(job, 'resume')).statusCode).toBe(200);
  await wait(job, 'succeeded');
  expect(context.omni.count('create')).toBe(1);
});

test('机器重开过，旧的编号查不到：标成失败，可以重新生成', async () => {
  context.omni.state.runMs = null;
  await start();
  const running = await context.me.submitVideo(context.shot);
  await until(running, ({ providerStatus }) => providerStatus === 'running');
  const queued = await context.me.submitVideo(context.shot);
  await until(queued, ({ providerStatus }) => providerStatus === 'queued');
  await context.omni.turnOff();
  await context.omni.turnOnAgain();
  for (const job of [running, queued]) {
    const failed = await wait(job, 'failed');
    expect(failed.problem).toContain('机器说没有这个任务，多半是重新开过');
    expect(failed).toMatchObject({ canResume: true, canDownloadAgain: false, ...RELEASED });
  }
  context.omni.state.runMs = 50;
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
});

test('做好了还没有下载，机器就没了：也标成失败，可以重新生成', async () => {
  context.omni.next('content', ({ response }) => {
    response.destroy();
    context.omni.forget();
    return null;
  });
  await start();
  const failed = await wait(await context.me.submitVideo(context.shot), 'failed');
  expect(failed.problem).toContain('机器说没有这个任务，多半是重新开过');
  expect(failed).toMatchObject({ canDownloadAgain: false, ...RELEASED });
});

test('连不上时取消：马上结束，不用等机器回来', async () => {
  context.omni.state.runMs = null;
  await start();
  const job = await context.me.submitVideo(context.shot);
  await until(job, ({ providerStatus }) => providerStatus === 'running');
  await context.omni.turnOff();
  await until(job, ({ problem }) => problem.includes('连不上'));
  await act(job, 'cancel');
  expect(messages(await wait(job, 'cancelled'))).toContain('没有通知到机器');
});

test('后台重新启动：接着查同一个任务，不重新提交', async () => {
  context.omni.state.runMs = null;
  await start();
  const job = await context.me.submitVideo(context.shot);
  await until(job, ({ providerStatus }) => providerStatus === 'running');
  await stop('kill');
  context.omni.finishRunning();
  await start();
  await wait(job, 'succeeded');
  expect(context.omni.count('create')).toBe(1);
});

test('换了隧道的端口：正在等的任务照样查得到', async () => {
  context.omni.state.runMs = null;
  await start();
  const job = await context.me.submitVideo(context.shot);
  await until(job, ({ providerStatus }) => providerStatus === 'running');
  const latest = (
    await context.me.send('GET', `/api/providers/${context.provider.id}`)
  ).json<Provider>();
  const changed = await context.me.send('PATCH', `/api/providers/${context.provider.id}`, {
    body: {
      version: latest.version,
      saveId: crypto.randomUUID(),
      baseUrl: context.omni.url.replace('127.0.0.1', 'localhost'),
    },
  });
  expect(changed.statusCode, changed.body).toBe(200);
  context.omni.finishRunning();
  await wait(job, 'succeeded');
});

test('恢复备份之后：还在等机器打开的也不自动再交，不说可能扣过费，结束之后能重新生成', async () => {
  await context.omni.turnOff();
  await start();
  const job = await context.me.submitVideo(context.shot);
  await until(job, ({ stall }) => stall === 'off');
  await stop();
  const { db } = context.studio;
  expect(await transitions.settleRestored(db, '2026-12-29 15:30')).toMatchObject({
    ...{ unknown: 0, onOwnMachine: 1 },
  });
  const restored = await context.me.readJob(job.id);
  expect(restored).toMatchObject({ status: 'unknown', stall: null });
  expect(restored.problem).toContain('恢复了 2026-12-29 15:30 的备份');
  expect(restored.problem).not.toMatch(/扣|控制台/);

  await context.omni.turnOnAgain();
  await start();
  expect((await act(job, 'resolve', { action: 'not_submitted' })).statusCode).toBe(200);
  await wait(await context.me.submitVideo(context.shot), 'succeeded');
  expect(context.omni.count('create')).toBe(1);
});

test('机器刚开好、正在传素材：不再写机器没开', async () => {
  await context.omni.turnOff();
  await start();
  const job = await context.me.submitVideo(context.shot);
  await until(job, ({ stall }) => stall === 'off');
  const sending = Promise.withResolvers<void>();
  context.omni.next('create', ({ response, proceed }) => {
    void sending.promise.then(() => {
      const { status, body } = proceed();
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    });
    return null;
  });
  await context.omni.turnOnAgain();
  await until(job, ({ status, stall }) => status === 'submitting' && stall === null);
  sending.resolve();
  await wait(job, 'succeeded');
  expect(context.omni.count('create')).toBe(1);
});

test('自己停下的要提醒，由人结束的不用；结束之后接着查又停下、收起之后又停下，都重新提醒', async () => {
  context.omni.state.runMs = null;
  await start(300);
  const { me, omni } = context;
  const remind = async () => {
    const query = new URLSearchParams({ monthStart: '2026-01-01T00:00:00Z' });
    const { todos } = (await me.send('GET', `/api/home?${query}`)).json<Home>();
    return todos.items.flatMap((todo) =>
      todo.kind === 'failed' ? todo.failures.map(({ jobId }) => jobId) : [],
    );
  };
  const job = await me.submitVideo(context.shot);
  await until(job, ({ providerStatus }) => providerStatus === 'running');
  omni.break('query', () => ({ status: 500, body: {} }));
  await wait(job, 'failed');
  expect(await remind()).toEqual([job.id]);

  // 收起之后不提；接着查，又自己停下，重新提醒；还能再收起。
  const dismiss = () => me.send('POST', '/api/home/dismissals', { body: { jobIds: [job.id] } });
  expect((await dismiss()).statusCode).toBeLessThan(300);
  expect(await remind()).toEqual([]);
  await act(job, 'resume');
  await wait(job, 'failed');
  expect(await remind()).toEqual([job.id]);
  await dismiss();
  expect(await remind()).toEqual([]);

  // 由人结束的已经知道了；接着查，又自己停下的不知道。
  omni.repair();
  await act(job, 'resume');
  await until(job, ({ providerStatus }) => providerStatus === 'running');
  await context.studio.pool.query(
    `update jobs set overdue_at = now() - interval '1 second' where id = $1`,
    [job.id],
  );
  expect((await act(job, 'stop-waiting', { charged: false })).statusCode).toBe(200);
  expect(await remind()).toEqual([]);
  omni.break('query', () => ({ status: 500, body: {} }));
  await act(job, 'resume');
  await wait(job, 'failed');
  expect(await remind()).toEqual([job.id]);
});
