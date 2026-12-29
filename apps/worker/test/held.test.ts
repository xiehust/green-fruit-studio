import type {
  BatchCancellation,
  BatchProgress,
  BatchQuote,
  HeldJobs,
  Home,
  RegroupPreview,
  Shot,
  WorkJobs,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { sandAiError } from '../../../test/support/sand-ai.ts';
import { magiForEachTest, messages } from './magi-support.ts';

/** 余额不足停下的真实视频：没有变的充值后接着交，停太久、内容或价格变了的先问主人。 */
const { context, start, stop } = magiForEachTest('realtime');
/** 重试的间隔都从它算，调小了测试才快。 */
const FAST = { SIMULATED_STEP_MS: '10' };
const POOR = 'insufficient_credits';

/** 账户现在有没有钱。没有时建任务都会被拒绝。 */
function account() {
  const state = { isPoor: true };
  context.fake.next(
    'create',
    ({ reply, proceed }) => {
      if (state.isPoor) return reply(400, sandAiError(POOR));
      const { status, body } = proceed();
      return reply(status, body);
    },
    2000,
  );
  return state;
}

/** 几个镜头一起提交，全部因为余额不足停下，然后停掉后台。 */
async function holdMany(count: number) {
  const { me, shot } = context;
  const shots: Shot[] = [shot];
  for (let index = 1; index < count; index += 1) {
    const next = await me.newShot(shot.scene.id);
    shots.push(await me.saveShot(next, { cast: shot.cast, action: `第 ${index + 1} 个动作` }));
    const url = `/api/segments/${next.segment.id}/video-model`;
    await me.post(url, { videoModel: 'magi-2', replaces: null });
  }
  const scope = { kind: 'scene', id: shot.scene.id };
  const { fingerprint } = await me.post<BatchQuote>('/api/batches/quote', { scope });
  const requestId = crypto.randomUUID();
  const batch = await me.post<BatchProgress>('/api/batches', { scope, requestId, fingerprint });
  await start(FAST);
  await expect
    .poll(async () => (await jobs()).map((job) => job.provider_status))
    .toEqual(shots.map(() => 'paused'));
  await stop();
  return { batch, shots };
}
/** 只提交一个，还没有开始交。 */
async function submitOne() {
  const { me, shot } = context;
  const scope = { kind: 'scene', id: shot.scene.id };
  const { fingerprint } = await me.post<BatchQuote>('/api/batches/quote', { scope });
  const requestId = crypto.randomUUID();
  const batch = await me.post<BatchProgress>('/api/batches', { scope, requestId, fingerprint });
  return { batch };
}

const jobs = () => context.studio.db.selectFrom('jobs').selectAll().orderBy('id').execute();
const jobOf = async (shot: Shot | undefined) => {
  const job = (await jobs()).find((one) => one.shot_id === shot?.id);
  if (!job) throw new Error('没有这个镜头的任务');
  return job;
};
const url = (path = '') => `/api/works/${context.shot.work.id}/held-jobs${path}`;
const readHeld = async () => (await context.me.send('GET', url())).json<HeldJobs>();
const confirm = (fingerprint: string | null) =>
  context.me.send('POST', url('/confirm'), { body: { fingerprint } });
const change = (shot: Shot | undefined, values: object) =>
  jobOf(shot).then(({ id }) =>
    context.studio.db.updateTable('jobs').set(values).where('id', '=', id).execute(),
  );
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
const reasonsOf = ({ jobs }: HeldJobs) =>
  Object.fromEntries(jobs.map(({ shotNumbers, reasons }) => [shotNumbers.join(), reasons]));
const until = ({ requestId }: BatchProgress, wanted: Partial<BatchProgress>) =>
  expect
    .poll(async () => (await context.me.send('GET', `/api/batches/${requestId}`)).json(), {
      timeout: 30_000,
    })
    .toMatchObject(wanted);
/** 等后台把变了的都标出来。 */
const untilAsked = (count: number) =>
  expect
    .poll(async () => (await jobs()).filter((job) => job.confirm_reasons !== null).length, {
      timeout: 20_000,
    })
    .toBe(count);

test('停了超过 24 小时、内容或价格变了的不自动交，其余的照样接着交；确认一次就一起交，只交一次', async () => {
  const { fake, me } = context;
  const wallet = account();
  const { batch, shots } = await holdMany(5);
  await change(shots[1], { paused_at: hoursAgo(25) });
  await change(shots[2], { cost_cents: 200 });
  await me.saveShot(await me.readShot(shots[3]?.id ?? ''), { action: '停着的时候改了动作' });
  await change(shots[4], { paused_at: hoursAgo(23) });
  const held = await readHeld();
  expect(reasonsOf(held)).toEqual({ 1: [], 2: ['waited'], 3: ['price'], 4: ['content'], 5: [] });
  expect(held).toMatchObject({ confirmCents: 750, fingerprint: expect.any(String) });
  expect(held.jobs[2]).toMatchObject({ reservedCents: 200, cents: 250 });

  wallet.isPoor = false;
  await start(FAST);
  await until(batch, { succeeded: 2, queued: 3 });
  await untilAsked(3);
  expect(fake.generations.size).toBe(2);
  const { todos } = (
    await me.send('GET', '/api/home?monthStart=2020-01-01T00:00:00Z')
  ).json<Home>();
  expect(todos.items.filter(({ kind }) => kind === 'job')).toMatchObject([
    { why: 'confirm', jobs: 3, problem: expect.stringContaining('停了超过 24 小时，内容和提交时') },
  ]);
  const [record] = (await me.shotJobs(shots[1]?.id ?? '')).jobs;
  expect(record).toMatchObject({ confirmReasons: ['waited'], canCancel: true });

  // 看过之后又变了，不能照旧的确认。
  const seen = await readHeld();
  expect(seen).toMatchObject({ confirmCents: 750, jobs: { length: 3 } });
  await me.saveShot(await me.readShot(shots[3]?.id ?? ''), { action: '又改了一次' });
  const stale = await confirm(seen.fingerprint);
  expect([stale.statusCode, stale.json().error]).toEqual([409, 'quote_changed']);

  // 预算差一点就一个都不交，说明差多少。
  const { fingerprint } = await readHeld();
  await me.setBudget(context.shot.work.id, 1200);
  const short = await confirm(fingerprint);
  expect([short.statusCode, short.json().message]).toEqual([
    409,
    expect.stringContaining('还差 0.50 元'),
  ]);
  expect((await readHeld()).jobs).toHaveLength(3);
  expect(fake.generations.size).toBe(2);

  await me.setBudget(context.shot.work.id, 1250);
  const answers = await Promise.all([confirm(fingerprint), confirm(fingerprint)]);
  expect(answers.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
  await until(batch, { succeeded: 5, costCents: 1250 });
  expect(fake.generations.size).toBe(5);
  expect((await confirm(fingerprint)).statusCode).toBe(409);
  // 交的是提交时的内容，所以改过的那个标为可能过期。
  const expired = await Promise.all(
    shots.map(async ({ id }) => (await me.shotJobs(id)).candidates.map((one) => one.expired)),
  );
  expect(expired).toEqual([[false], [false], [false], [true], [false]]);
  const work = (await me.send('GET', `/api/works/${context.shot.work.id}/jobs`)).json<WorkJobs>();
  expect(work.held).toBeNull();
});

test('确认之后余额还是不够，会再停下；没有再变就不再问，又变了才问', async () => {
  const { fake, me } = context;
  const wallet = account();
  const { batch, shots } = await holdMany(2);
  await me.saveShot(await me.readShot(shots[0]?.id ?? ''), { action: '改了' });
  await me.saveShot(await me.readShot(shots[1]?.id ?? ''), { action: '也改了' });
  const { fingerprint, confirmCents } = await readHeld();
  expect(confirmCents).toBe(500);
  expect((await confirm(fingerprint)).statusCode).toBe(200);
  await start(FAST);
  await expect
    .poll(async () => (await jobs()).map((job) => job.provider_status))
    .toEqual(['paused', 'paused']);
  await stop();
  expect(reasonsOf(await readHeld())).toEqual({ 1: [], 2: [] });
  await me.saveShot(await me.readShot(shots[1]?.id ?? ''), { action: '再改一次' });
  expect(reasonsOf(await readHeld())).toEqual({ 1: [], 2: ['content'] });

  wallet.isPoor = false;
  await start(FAST);
  await until(batch, { succeeded: 1, queued: 1 });
  await untilAsked(1);
  expect(fake.generations.size).toBe(1);
});

test('一直没有充值，也很久才轮到它时，照样马上标出来，首页提醒', async () => {
  const { fake, me } = context;
  account();
  const { shots } = await holdMany(2);
  const later = { next_attempt_at: new Date(Date.now() + 60 * 60 * 1000) };
  await change(shots[0], later);
  await change(shots[1], { ...later, paused_at: hoursAgo(25) });
  const tried = fake.count('create');
  await start(FAST);
  await untilAsked(1);
  const home = await me.send('GET', '/api/home?monthStart=2020-01-01T00:00:00Z');
  expect(home.json<Home>().todos.items.filter(({ kind }) => kind === 'job')).toMatchObject([
    { why: 'confirm', jobs: 1, cents: 250 },
    { why: 'paused', jobs: 1, cents: 250 },
  ]);
  expect(fake.count('create')).toBe(tried);
});

test('合成一段、删掉镜头都算内容变了；一次就能全部取消，预算都释放，别的作品的取消不了', async () => {
  const { fake, me } = context;
  const wallet = account();
  const { batch, shots } = await holdMany(3);
  // 删掉镜头不受停着的任务影响。
  await me.send('DELETE', `/api/shots/${shots[2]?.id}`);
  await me.saveShot(await me.readShot(shots[0]?.id ?? ''), { action: '改了' });
  await change(shots[1], { paused_at: hoursAgo(30) });
  const held = await readHeld();
  expect(reasonsOf(held)).toEqual({ 1: ['content'], 2: ['waited'], 3: ['content'] });
  const jobIds = held.jobs.map(({ id }) => id);

  const other = await me.newReadyShot();
  await me.post(`/api/works/${other.shot.work.id}/held-jobs/cancel`, { jobIds });
  expect((await readHeld()).jobs).toHaveLength(3);
  expect(await me.post(url('/cancel'), { jobIds })).toMatchObject({ jobs: [], fingerprint: null });
  wallet.isPoor = false;
  await start(FAST);
  await until(batch, { cancelled: 3, costCents: 0 });
  expect(fake.generations.size).toBe(0);
});

test('取消时正好在提交：供应商没有收下就取消，不会停在队里、充值后又交；收下了的照常做', async () => {
  const { fake, me } = context;
  const { batch } = await submitOne();
  const hit = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  fake.next('create', async ({ reply }) => {
    hit.resolve();
    await answer.promise;
    return reply(400, sandAiError(POOR));
  });
  await start(FAST);
  await hit.promise;
  const cancelled = await me.post<BatchCancellation>(`/api/batches/${batch.requestId}/cancel`);
  expect(cancelled).toMatchObject({ cancelled: 0, submitting: 1, submitted: 0 });
  answer.resolve();
  await until(batch, { cancelled: 1, costCents: 0 });
  expect(fake.generations.size).toBe(0);
  const [job] = await jobs();
  expect(messages(await me.readJob(job?.id ?? ''))).toContain('按之前的要求取消');
});

test('模拟的和真实的镜头分在一起时，先写明哪个会变成真的花钱', async () => {
  const { me, shot } = context;
  const next = await me.newShot(shot.scene.id);
  await me.saveShot(next, { cast: shot.cast, action: '第二个动作' });
  const segments = [shot.segment.id, next.segment.id];
  const input = { segments, groups: [[shot.id, next.id]] };
  const preview = () => me.post<RegroupPreview>('/api/segments/regroup/preview', input);
  // 作品默认用模拟的，合起来都用模拟的。
  expect(await preview()).toMatchObject({
    before: [{ simulated: false }, { simulated: true }],
    after: [{ simulated: true }],
    turnsReal: [],
  });
  await context.studio.db.updateTable('works').set({ video_model: 'magi-2' }).execute();
  await me.post(`/api/segments/${next.segment.id}/video-model`, {
    videoModel: 'simulated:magi-2',
    replaces: null,
  });
  const found = await preview();
  expect(found).toMatchObject({ after: [{ simulated: false, modelLabel: 'MAGI-2' }] });
  expect(found.turnsReal).toEqual([expect.stringContaining('镜头 2')]);
});
