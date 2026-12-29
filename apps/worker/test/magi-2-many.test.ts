import { setTimeout as sleep } from 'node:timers/promises';
import type { BatchCancellation, BatchProgress, BatchQuote, Home } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { sandAiError } from '../../../test/support/sand-ai.ts';
import { magiForEachTest } from './magi-support.ts';

/** 一次提交很多个真实任务：供应商太频繁、余额不足、其中一个失败时怎么办。 */
const { context, start } = magiForEachTest('realtime');
/** 重试的间隔都从它算，调小了测试才快。 */
const FAST = { SIMULATED_STEP_MS: '10' };

/** 再加几个一样的镜头，一起提交。 */
async function submitMany(count: number, added = count - 1) {
  const { me, shot } = context;
  for (let index = 0; index < added; index += 1) {
    const next = await me.newShot(shot.scene.id);
    await me.saveShot(next, { cast: shot.cast, action: `第 ${index + 2} 个动作` });
    await me.post(`/api/segments/${next.segment.id}/video-model`, {
      videoModel: 'magi-2',
      replaces: null,
    });
  }
  const scope = { kind: 'scene', id: shot.scene.id };
  const quote = await me.post<BatchQuote>('/api/batches/quote', { scope });
  expect(quote.real).toMatchObject({ jobs: count, cents: 250 * count });
  return me.post<BatchProgress>('/api/batches', {
    scope,
    requestId: crypto.randomUUID(),
    fingerprint: quote.fingerprint,
  });
}
const read = async ({ requestId }: BatchProgress) =>
  (await context.me.send('GET', `/api/batches/${requestId}`)).json<BatchProgress>();
const until = (batch: BatchProgress, wanted: Partial<BatchProgress>) =>
  expect.poll(() => read(batch), { timeout: 30_000 }).toMatchObject(wanted);

test('每分钟只收几个：排队慢慢交，不会一个接一个地被拒绝，最后都做好，每段只有一个', async () => {
  const { fake } = context;
  const WINDOW_MS = 600;
  const LIMIT = 3;
  let taken: number[] = [];
  fake.next(
    'create',
    ({ reply, proceed }) => {
      taken = taken.filter((at) => at > Date.now() - WINDOW_MS);
      if (taken.length >= LIMIT) return reply(429, sandAiError('rate_limit_exceeded'));
      taken.push(Date.now());
      const { status, body } = proceed();
      return reply(status, body);
    },
    500,
  );
  const batch = await submitMany(10);
  await start(FAST);
  await until(batch, { succeeded: 10, costCents: 2500 });
  expect(fake.generations.size).toBe(10);
  // 被拒绝之后其余的也歇一会儿：每歇一次，最多有正在提交的那 4 个再碰一次壁。
  expect(fake.count('create')).toBeLessThan(80);
});

test('余额不足时其余的一起停下，写明原因，首页也提醒；充值后自动继续，都不用重新提交', async () => {
  const { fake, me } = context;
  let isPoor = true;
  fake.next(
    'create',
    ({ reply, proceed }) => {
      if (isPoor) return reply(400, sandAiError('insufficient_credits'));
      const { status, body } = proceed();
      return reply(status, body);
    },
    500,
  );
  const batch = await submitMany(8);
  await start(FAST);
  await until(batch, { queued: 8, problem: expect.stringContaining('充值之后') });
  const jobs = async () => context.studio.db.selectFrom('jobs').selectAll().execute();
  await expect
    .poll(async () => (await jobs()).map((job) => job.provider_status))
    .toEqual(Array.from({ length: 8 }, () => 'paused'));
  // 只有正在提交的那几个碰了壁，其余的没有再试。
  expect(fake.count('create')).toBeLessThanOrEqual(8);
  const { todos } = (
    await me.send('GET', '/api/home?monthStart=2020-01-01T00:00:00Z')
  ).json<Home>();
  expect(todos.items.filter(({ kind }) => kind === 'job')).toMatchObject([
    { why: 'paused', jobs: 8, cents: 2000, problem: expect.stringContaining('余额不足') },
  ]);
  const { jobs: records } = await me.shotJobs(context.shot.id);
  expect(records[0]).toMatchObject({ canCancel: true, providerStatus: 'paused' });

  isPoor = false;
  await until(batch, { succeeded: 8, costCents: 2000 });
  expect(fake.generations.size).toBe(8);
  for (const { problem, provider_status } of await jobs()) {
    expect([problem, provider_status]).not.toContain('paused');
    expect(problem).toBe('');
  }
});

test('停着的一批可以取消；其中一个失败不影响别的', async () => {
  const { fake, me } = context;
  const poor = await submitMany(3);
  fake.next('create', ({ reply }) => reply(400, sandAiError('insufficient_credits')), 500);
  await start(FAST);
  await until(poor, { queued: 3, problem: expect.stringContaining('余额不足') });
  await expect
    .poll(async () => {
      const answer = await me.post<BatchCancellation>(`/api/batches/${poor.requestId}/cancel`);
      return answer.progress.cancelled;
    })
    .toBe(3);
  await sleep(100);
  expect(await read(poor)).toMatchObject({ cancelled: 3, costCents: 0 });

  fake.reset();
  fake.next('create', ({ reply }) => reply(400, sandAiError('content_policy_violation')));
  const next = await submitMany(3, 0);
  await until(next, { succeeded: 2, failed: 1, costCents: 500 });
});
