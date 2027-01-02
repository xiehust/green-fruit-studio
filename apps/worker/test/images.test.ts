import type { ServerResponse } from 'node:http';
import { recoverInterrupted, transitions } from '@green-fruit/jobs';
import type { ImageInput } from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import { type ImageGeneration, type Job, SAMPLE_SCRIPT } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { chooseImages, imageClient, MANUAL } from '../../../test/support/image-settings.ts';
import { makeImage } from '../../../test/support/images.ts';
import { imageError, type Minimax, startMinimax } from '../../../test/support/minimax.ts';
import { addOldBedrock, OLD_BILL, OLD_LABELS } from '../../../test/support/old-bedrock.ts';
import { scriptClient } from '../../../test/support/script-client.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startTextProvider, type TextProvider } from '../../../test/support/text-provider.ts';
import { chooseTextModel } from '../../../test/support/text-settings.ts';
import { waitForJob } from '../../../test/support/worker.ts';
import { change, expectRecordsHaveFiles, settingsClient } from '../../api/test/support.ts';
import { textModelOpener } from '../src/text-model.ts';
import { createVendors } from '../src/vendors.ts';
import { runWorker } from '../src/worker.ts';

/** 出图任务的规矩：真实的接口服务、数据库、文件和后台循环，只有供应商是假的。MiniMax 自己的在 minimax-images.test.ts。 */
vi.setConfig({ testTimeout: 60_000 });
let minimax: Minimax;
let text: TextProvider;
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let runtime: ModelRuntime;
const KEY = 'sk-minimax-test-only';
let stop: () => Promise<void> = async () => {};

beforeEach(async () => {
  minimax = await startMinimax({ site: 'cn', key: KEY });
  text = await startTextProvider('openai');
  runtime = modelRuntimeFromEnv({
    ...{ ...minimax.env, SECRETS_KEY: 'ab'.repeat(32) },
    MODEL_ALLOWED_HOSTS: `${text.host},${minimax.env.MODEL_ALLOWED_HOSTS}`,
  });
  studio = await startStudio({ config: { models: runtime } });
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(async () => {
  await stop();
  await studio.stop();
  await minimax.stop();
  await text.stop();
});

function start() {
  const { db, pool, media } = studio;
  const controller = new AbortController();
  const running = runWorker(
    {
      db,
      media,
      ...createVendors({ db, media, stepMs: 40 }, runtime),
      openTextModel: textModelOpener({ db, runtime, simulatedDelayMs: 40 }),
    },
    pool,
    controller.signal,
    20,
  );
  stop = async () => {
    controller.abort();
    await running;
    stop = async () => {};
  };
}
async function newLook({ budgetCents = 10_000 } = {}) {
  const work = await me.newWork();
  await me.setBudget(work.id, budgetCents);
  const look = await me.newLook((await me.newCharacter(work.id)).id);
  return { work, look, images: imageClient(me, look) };
}
const wait = (job: Pick<Job, 'id'> | undefined, status: Job['status']) =>
  waitForJob(me.readJob, job?.id ?? '', status);
const ofKind = ({ jobs }: ImageGeneration, kind: Job['kind']) =>
  jobs.filter((job) => job.kind === kind);

test('没有选图片模型时用模拟的：不联网，出一套三视图，放进图位，花费和真实的分开', async () => {
  start();
  const { look, images } = await newLook();
  const state = await images.generate({ count: 2 });
  expect(state.model.simulated).toBe(true);
  for (const job of ofKind(state, 'image')) await wait(job, 'succeeded');
  const { candidates, budget } = await images.read();
  expect(candidates).toHaveLength(2);
  expect(new Set(candidates.map(({ seed }) => seed)).size).toBe(2);
  expect(candidates[0]).toMatchObject({
    simulated: true,
    target: 'sheet',
    image: { width: 1800, height: 1200, contentType: 'image/png' },
    placed: [],
  });
  expect(budget.spending).toEqual({
    simulated: { reservedCents: 0, settledCents: 44 },
    real: { reservedCents: 0, settledCents: 0 },
  });
  expect(minimax.drawn).toHaveLength(0);

  const placed = await images.tryPlace(candidates[1]?.jobId, [
    { purpose: 'front' },
    { purpose: 'side' },
    { purpose: 'face' },
  ]);
  expect(placed.statusCode).toBe(200);
  expect((await me.read(look)).images.map(({ purpose }) => purpose)).toEqual([
    'front',
    'side',
    'face',
  ]);
  await me.approve(await me.read(look));
  await expectRecordsHaveFiles(studio);
});

/** 断开连接，不知道画没画成。 */
const HANG_UP: Parameters<Minimax['next']>[1] = ({ response }) => {
  response.destroy();
  return undefined;
};
const LIMITED = () => imageError(429, 1002);

test('断开之后不知道有没有扣费：标为状态不明，占着预算，不自动重试，由人决定', async () => {
  await chooseImages(me);
  minimax.next('images', HANG_UP);
  start();
  const { images } = await newLook();
  const job = await wait(ofKind(await images.generate(), 'image')[0], 'unknown');
  expect(job).toMatchObject({ costCents: 22, costState: 'reserved' });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(minimax.drawn).toHaveLength(1);
  const resolved = await me.post<Job>(`/api/jobs/${job.id}/resolve`, { action: 'charged' });
  expect(resolved).toMatchObject({ status: 'failed', costState: 'settled', costCents: 22 });
  const { budget } = await images.read();
  expect(budget.spending.real).toEqual({ reservedCents: 0, settledCents: 22 });
  const wrong = await me.send('POST', `/api/jobs/${job.id}/resolve`, {
    body: { action: 'provider_id', providerJobId: 'x' },
  });
  expect(wrong.statusCode).toBe(400);
});

test('太频繁时回到排队，过一会儿自动再试，发的还是同一份', async () => {
  await chooseImages(me);
  minimax.next('images', LIMITED);
  start();
  const { images } = await newLook();
  await wait(ofKind(await images.generate(), 'image')[0], 'succeeded');
  expect(minimax.drawn).toHaveLength(2);
  expect(minimax.drawn[0]).toEqual(minimax.drawn[1]);
});

test('限流一直不好，过了 10 分钟就结束，没有扣费', async () => {
  await chooseImages(me);
  minimax.next('images', LIMITED, 100);
  const { images } = await newLook();
  const [job] = ofKind(await images.generate(), 'image');
  start();
  // 等第一次拒绝记下来再改，不然会被它盖掉。
  const since = async () =>
    (await studio.db.selectFrom('jobs').select('refused_since').executeTakeFirstOrThrow())
      .refused_since;
  await expect.poll(since).not.toBeNull();
  await studio.pool.query(`update jobs set refused_since = now() - interval '11 minutes'`);
  const failed = await wait(job, 'failed');
  expect(failed).toMatchObject({ costState: 'released', costCents: 0 });
  expect(failed.problem).toContain('限制了频率');
  expect(failed.problem).toContain('没有扣费');
});

test('视频因为余额不足停下时，图片不跟着停；正在提交时要求过取消的，没有交成就取消', async () => {
  const provider = await chooseImages(me);
  const { images } = await newLook();
  const [job] = ofKind(await images.generate(), 'image');
  const paused = { id: crypto.randomUUID(), provider_id: provider.id };
  await transitions.holdQueue(studio.db, paused, 60_000, '余额不足');
  const row = await studio.db.selectFrom('jobs').selectAll().executeTakeFirstOrThrow();
  expect(row).toMatchObject({ paused_at: null, provider_status: null, problem: '' });
  // 等它要求过取消，再回答。
  let held: Parameters<Parameters<Minimax['next']>[1]>[0] | null = null;
  minimax.next('images', (call) => {
    held = call;
    return undefined;
  });
  start();
  await expect.poll(() => held).not.toBeNull();
  await studio.db.updateTable('jobs').set({ cancel_requested_at: new Date() }).execute();
  const { status, body } = LIMITED();
  const { response } = held as unknown as { response: ServerResponse };
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  expect(await wait(job, 'cancelled')).toMatchObject({ costState: 'released', costCents: 0 });
  expect(minimax.drawn).toHaveLength(1);
});

test('收到的图坏了：内容留着，试几次还不行就等人，可以结束，花费照记', async () => {
  await chooseImages(me);
  const picture = await makeImage({ width: 2496, height: 1664 });
  const half = picture.subarray(0, picture.length >> 1).toString('base64');
  minimax.next('images', () => ({ status: 200, body: { data: [{ b64_json: half }] } }));
  start();
  const { images } = await newLook();
  const job = await wait(ofKind(await images.generate(), 'image')[0], 'download_failed');
  expect(job).toMatchObject({ costState: 'settled', received: null, canDownloadAgain: true });
  const ended = await me.post<Job>(`/api/jobs/${job.id}/received`, { action: 'give_up' });
  expect(ended).toMatchObject({ status: 'failed', costCents: 22 });
  expect(minimax.drawn).toHaveLength(1);
});

test('提交途中后台中断：标为状态不明', async () => {
  await chooseImages(me);
  const { images } = await newLook();
  const [image] = ofKind(await images.generate(), 'image');
  await transitions.startSubmitting(studio.db, image?.id ?? '');
  expect(await recoverInterrupted(studio.db)).toBe(1);
  await wait(image, 'unknown');
});

test('恢复备份之后：还没有交上去的真实任务都不自动再交，按种类停下等人决定；模拟的照常做', async () => {
  // 模拟的，不花钱。
  const free = await newLook();
  const simulated = ofKind(await free.images.generate(), 'image')[0];
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  const real = await newLook({ budgetCents: 100_000 });
  const image = ofKind(await real.images.generate(), 'image')[0];
  const script = scriptClient(me);
  const { episodes } = await script.paste(real.work.id, SAMPLE_SCRIPT.text);
  await script.submit(real.work.id, [episodes[0]?.id ?? '']);
  const breakdown = (await script.readEpisode(episodes[0]?.id ?? '')).jobs[0];

  const takenAt = '2026-12-29 15:30';
  const none = { unknown: 0, onOwnMachine: 0, failed: 0, music: 0, retried: 0 };
  const first = await transitions.settleRestored(studio.db, takenAt);
  expect(first).toEqual({ ...none, unknown: 1, failed: 1 });
  // 再做一遍也不变。
  expect(await transitions.settleRestored(studio.db, takenAt)).toEqual(none);
  start();
  await wait(simulated, 'succeeded');
  const problem = expect.stringContaining(`恢复了 ${takenAt} 的备份`);
  expect(await me.readJob(image?.id ?? '')).toMatchObject({
    ...{ status: 'unknown', costState: 'reserved', costCents: 22, problem },
  });
  const now = await me.readJob(breakdown?.id ?? '');
  expect(now).toMatchObject({ status: 'failed', costState: 'settled', problem });
  expect(now.costCents).toBe(now.estimatedCents);
  expect(minimax.drawn).toHaveLength(0);
  expect(text.requests).toHaveLength(0);
});

test('模拟的图不看提示词，也不能照着要求改', async () => {
  start();
  const { images } = await newLook();
  await wait(ofKind(await images.generate(), 'image')[0], 'succeeded');
  const { candidates } = await images.read();
  const refused = await images.tryGenerate({
    revise: { jobId: candidates[0]?.jobId, note: '大衣再长一点' },
  });
  expect(refused.statusCode).toBe(409);
});

test('任务里存着提交时的全部内容，之后改描述、换设置都不影响', async () => {
  const provider = await chooseImages(me);
  const { look, images } = await newLook();
  const state = await images.generate();
  await me.send('PATCH', me.urlOf(look), {
    body: change(look.version, { description: '灰色大衣' }),
  });
  start();
  await wait(ofKind(state, 'image')[0], 'succeeded');
  const row = await studio.db.selectFrom('jobs').selectAll().executeTakeFirstOrThrow();
  const { prompt } = row.input as ImageInput;
  expect(row).toMatchObject({ provider_id: provider.id, look_id: look.id, image_target: 'sheet' });
  expect(minimax.drawn[0]?.prompt).toBe(prompt);
  expect(prompt).not.toContain('灰色大衣');
});

test('自己改过的提示词接着用，直到改回照描述拼的；换颜色不影响它', async () => {
  await chooseImages(me);
  start();
  const { look, images } = await newLook();
  await wait(ofKind(await images.generate({ manual: MANUAL }), 'image')[0], 'succeeded');
  expect(minimax.drawn[0]?.prompt.split('\n')).toEqual([
    ...[MANUAL.layout, MANUAL.description, MANUAL.finish],
    `画面里不要出现：${MANUAL.avoid}`,
  ]);
  const recolored = await images.tryRecolor({});
  await wait(ofKind(recolored.json(), 'image')[0], 'succeeded');
  expect(minimax.drawn[1]?.prompt).toContain('把头发的颜色换成深蓝');
  const { candidates, draft } = await images.read();
  expect(candidates.map(({ basis }) => basis)).toEqual([
    '在另一张上换颜色：头发 → 深蓝',
    candidates[1]?.basis,
  ]);
  expect(draft.manual).toEqual({ ...MANUAL, outdated: false });
  await me.send('PATCH', me.urlOf(look), {
    body: change(look.version, { description: '灰色大衣' }),
  });
  expect((await images.read()).draft.manual?.outdated).toBe(true);
  await images.generate();
  expect((await images.read()).draft.manual).toBeNull();
});

test('排队时删掉或停用了，就不再为它花钱', async () => {
  await chooseImages(me);
  const { work, look, images } = await newLook();
  const deleted = await images.generate({ count: 2 });
  await me.send('DELETE', me.urlOf(look));
  const station = await me.newLocation(work.id, '旧站台');
  const disabled = await imageClient(me, station).generate({}, 'wide');
  await me.post(`${me.urlOf(station)}/disable`);
  start();
  for (const [state, words] of [
    [deleted, '删掉'],
    [disabled, '停用'],
  ] as const) {
    for (const image of ofKind(state, 'image')) {
      const job = await wait(image, 'failed');
      expect(job.costState).toBe('released');
      expect(job.problem).toContain(words);
    }
  }
  expect(minimax.drawn).toHaveLength(0);
});

test('供应商停用之后，还没有发出去的结束，不花钱', async () => {
  const provider = await chooseImages(me);
  const { images } = await newLook();
  const state = await images.generate();
  await me.post(`/api/providers/${provider.id}/disable`);
  start();
  const job = await wait(ofKind(state, 'image')[0], 'failed');
  expect(job).toMatchObject({ costState: 'released' });
  expect(job.problem).toContain('停用');
  expect(minimax.drawn).toHaveLength(0);
});

test('以前用 Bedrock 的：请主人重新选，图和花费都在，没做完的都有交代，不再花钱', async () => {
  const { work, look, images } = await newLook();
  const old = await addOldBedrock(studio, { workId: work.id, lookId: look.id });
  const before = await images.read();
  expect(before.model).toMatchObject({ missing: true });
  expect(before.targets[0]?.problem).toContain('重新选');
  expect((await images.tryGenerate()).statusCode).toBe(409);
  // 出好的图能看、能放进图位，也看得到当时的英文和去哪里核对。
  expect(before.candidates).toMatchObject([
    { costCents: 56, prompt: 'young woman', avoid: 'belt', modelLabel: OLD_LABELS[0] },
  ]);
  expect(before.draft.manual).toBeNull();
  expect((await images.tryPlace(old.done, [{ purpose: 'front' }])).statusCode).toBe(200);
  for (const [index, id] of [old.done, ...old.queued].entries()) {
    const { modelLabel, consoleUrl } = await me.readJob(id);
    expect([modelLabel, consoleUrl]).toEqual([OLD_LABELS[Math.max(0, index - 1)], OLD_BILL]);
  }

  start();
  for (const id of old.queued) {
    expect(await wait({ id }, 'failed')).toMatchObject({
      ...{ costState: 'released', problem: expect.stringContaining('已经不能用了') },
    });
  }
  // 等着整理英文的，和它一起结束。
  expect(await wait({ id: old.writing }, 'failed')).toMatchObject({ costState: 'released' });
  expect(await wait({ id: old.waiting }, 'failed')).toMatchObject({
    ...{ costState: 'released', problem: expect.stringContaining('请重新出图') },
  });
  // 太忙停下的，照旧由人决定按不按扣费记。
  expect(await me.readJob(old.busy)).toMatchObject({
    ...{ isBusy: true, costCents: 168, consoleUrl: OLD_BILL },
  });
  await me.post(`/api/jobs/${old.busy}/resolve`, { action: 'charged' });
  const { budget } = await images.read();
  expect(budget.spending.real).toEqual({ reservedCents: 0, settledCents: 56 + 168 });

  // 重新选了就能接着出，也能在以前的图上改。
  await chooseImages(me);
  const revised = await images.generate({ revise: { jobId: old.done, note: '头发短一点' } });
  await wait(ofKind(revised, 'image')[0], 'succeeded');
  expect(minimax.drawn[0]?.prompt).toContain('头发短一点');
});

test('恢复备份之后：以前太忙停下的图照旧等人决定，写明之后可能又试过；再恢复一次只留最近的说明', async () => {
  const { work, look } = await newLook();
  const { busy } = await addOldBedrock(studio, { workId: work.id, lookId: look.id });
  for (const takenAt of ['2026-12-28 10:00', '2026-12-29 15:30']) {
    expect(await transitions.settleRestored(studio.db, takenAt)).toMatchObject({ retried: 1 });
  }
  const now = await me.readJob(busy);
  expect(now).toMatchObject({ status: 'unknown', isBusy: true, costState: 'reserved' });
  expect(now.problem).toMatch(/^供应商太忙。恢复了 2026-12-29 15:30 的备份.*可能又试过/);
  expect(now.problem).toContain('处理之前，先到控制台核对');
  expect(now.problem).not.toContain('2026-12-28');
});
