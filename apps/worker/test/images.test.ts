import { recoverInterrupted, transitions } from '@green-fruit/jobs';
import { type ImageInput, readImageAsset } from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import {
  type ImageGeneration,
  type Job,
  jobStatusLabel,
  type Reference,
  SAMPLE_SCRIPT,
} from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type BedrockImages, startBedrockImages } from '../../../test/support/bedrock-images.ts';
import {
  asked,
  chooseImages,
  imageClient,
  MANUAL,
  parts,
  WRITTEN,
} from '../../../test/support/image-settings.ts';
import { scriptClient } from '../../../test/support/script-client.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startTextProvider, type TextProvider } from '../../../test/support/text-provider.ts';
import { chooseTextModel } from '../../../test/support/text-settings.ts';
import { waitForJob } from '../../../test/support/worker.ts';
import { expectRecordsHaveFiles, settingsClient } from '../../api/test/support.ts';
import { textModelOpener } from '../src/text-model.ts';
import { createVendors } from '../src/vendors.ts';
import { runWorker } from '../src/worker.ts';

/** 真实的接口服务、数据库、文件和后台循环，只有 Bedrock 和文字模型的供应商是假的。 */
vi.setConfig({ testTimeout: 60_000 });
let bedrock: BedrockImages;
let text: TextProvider;
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let runtime: ModelRuntime;
let stop: () => Promise<void> = async () => {};

beforeEach(async () => {
  bedrock = await startBedrockImages();
  text = await startTextProvider('openai');
  runtime = {
    ...modelRuntimeFromEnv({ MODEL_ALLOWED_HOSTS: text.host }),
    bedrock: bedrock.overrides,
  };
  studio = await startStudio({ config: { models: runtime } });
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(async () => {
  await stop();
  await studio.stop();
  await bedrock.stop();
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
    simulated: { reservedCents: 0, settledCents: 112 },
    real: { reservedCents: 0, settledCents: 0 },
  });
  expect(bedrock.calls).toHaveLength(0);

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

test('用 Bedrock 出三视图：发的是底图和看到的提示词，用图片自己的区域，按张结算', async () => {
  await chooseImages(me);
  start();
  const { look, images } = await newLook();
  const sheet = { figure: 'woman', outfit: 'coat', hair: 'long' } as const;
  const state = await images.generate({ sheet, manual: MANUAL });
  expect(state.model).toMatchObject({
    simulated: false,
    where: expect.stringContaining('us-west-2'),
  });
  const done = await wait(ofKind(state, 'image')[0], 'succeeded');
  expect(done).toMatchObject({ costCents: 56, costState: 'settled', simulated: false });

  expect(bedrock.calls).toHaveLength(1);
  const [call] = bedrock.calls;
  expect(call?.model).toBe('us.stability.stable-image-control-structure-v1:0');
  expect(call?.authorization).toContain('/us-west-2/');
  const base = await readImageAsset('sheets/woman-coat-long.png');
  expect(call?.body.image).toBe(base.toString('base64'));
  expect(call?.body).toMatchObject({ control_strength: 0.6, negative_prompt: 'belt' });
  expect(call?.body.prompt).toBe(
    'character sheet. young woman, (black hair:1.4). plain grey background',
  );
  // 称呼不发出去。
  expect(JSON.stringify(call?.body.prompt)).not.toContain('阿栀');

  const [candidate] = (await images.read()).candidates;
  expect(candidate).toMatchObject({
    seed: call?.body.seed,
    prompt: call?.body.prompt,
    avoid: 'belt',
    basis: '底图：女，长外套，长发',
    modelLabel: 'Stability 图片服务（Control Structure）',
  });
  expect((await me.read(look)).images).toEqual([]);
});

test('换颜色：发的是选中的那一张，得到新的候选，原来那张还在', async () => {
  await chooseImages(me);
  start();
  const { images } = await newLook();
  await wait(ofKind(await images.generate({ manual: MANUAL }), 'image')[0], 'succeeded');
  const [first] = (await images.read()).candidates;
  const response = await images.tryRecolor({});
  expect(response.statusCode).toBe(201);
  await wait(ofKind(response.json(), 'image')[0], 'succeeded');
  const [, call] = bedrock.calls;
  expect(call).toMatchObject({
    model: 'us.stability.stable-image-search-recolor-v1:0',
    body: { select_prompt: 'hair', prompt: 'dark navy blue hair' },
  });
  const { candidates, draft } = await images.read();
  expect(candidates.map(({ basis }) => basis)).toEqual([
    '在另一张上换颜色：hair → dark navy blue',
    first?.basis,
  ]);
  // 再出一次时，接着用的是上次写的提示词，不是换颜色的那几个字。
  expect(draft.manual).toEqual({ ...MANUAL, outdated: false });
  const materials = await studio.db
    .selectFrom('job_files')
    .select('media_id')
    .where('role', '=', 'material')
    .execute();
  expect(materials).toEqual([{ media_id: first?.image.id }]);
});

test('地点：第一个照自带的画风图，之后照已有的全景，其他角度照自己的全景', async () => {
  await chooseImages(me);
  start();
  const { work } = await newLook();
  const station = await me.newLocation(work.id, '旧站台');
  const roof = await me.newLocation(work.id, '天台');
  const [one, two] = [imageClient(me, station), imageClient(me, roof)];
  const wide = {
    manual: {
      ...{ description: 'old platform, night', layout: 'another angle' },
      ...{ finish: '', avoid: '' },
    },
  };
  await wait(ofKind(await one.generate(wide, 'wide'), 'image')[0], 'succeeded');
  expect(bedrock.calls[0]?.body).toMatchObject({
    image: (await readImageAsset('styles/anime.jpg')).toString('base64'),
    aspect_ratio: '9:16',
    fidelity: 0.1,
  });
  const other = await one.tryGenerate(wide, 'other');
  expect([other.statusCode, other.json().message]).toEqual([
    409,
    expect.stringContaining('先放好全景'),
  ]);
  const [picture] = (await one.read()).candidates;
  expect((await one.tryPlace(picture?.jobId, [{ purpose: 'wide' }])).statusCode).toBe(200);
  const [placed] = (await me.read(station)).images;
  expect(placed).toMatchObject({ purpose: 'wide', id: picture?.image.id, width: 768 });

  const content = await studio.media.read(picture?.image.id ?? '');
  const bytes = Buffer.concat((await content?.toArray()) ?? []).toString('base64');
  expect((await two.read()).targets[0]?.basis).toBe('照着“旧站台”的画风');
  await wait(ofKind(await two.generate(wide, 'wide'), 'image')[0], 'succeeded');
  expect(bedrock.calls[1]?.body.image).toBe(bytes);
  await wait(ofKind(await one.generate(wide, 'other'), 'image')[0], 'succeeded');
  expect(bedrock.calls[2]?.body.image).toBe(bytes);
  expect(bedrock.calls[2]?.body.prompt).toContain('another angle');
});

test('断开之后不知道有没有扣费：标为状态不明，占着预算，不自动重试，由人决定', async () => {
  await chooseImages(me);
  bedrock.respondWith('disconnect');
  start();
  const { work, images } = await newLook();
  const job = await wait(ofKind(await images.generate({ manual: MANUAL }), 'image')[0], 'unknown');
  expect(job).toMatchObject({ costCents: 56, costState: 'reserved' });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(bedrock.calls).toHaveLength(1);
  const resolved = await me.post<Job>(`/api/jobs/${job.id}/resolve`, { action: 'charged' });
  expect(resolved).toMatchObject({ status: 'failed', costState: 'settled', costCents: 56 });
  const { budget } = await images.read();
  expect(budget.spending.real).toEqual({ reservedCents: 0, settledCents: 56 });
  const wrong = await me.send('POST', `/api/jobs/${job.id}/resolve`, {
    body: { action: 'provider_id', providerJobId: 'x' },
  });
  expect(wrong.statusCode).toBe(400);
  expect(work.id).toBeTruthy();
});

test('没有执行的不花钱；处理过但没有图的按扣费记', async () => {
  await chooseImages(me);
  start();
  const { images } = await newLook();
  bedrock.respondWith({
    status: 404,
    type: 'ResourceNotFoundException',
    message: 'This Model is marked by provider as Legacy',
  });
  const refused = await wait(
    ofKind(await images.generate({ manual: MANUAL }), 'image')[0],
    'failed',
  );
  expect(refused).toMatchObject({ costState: 'released', costCents: 0 });
  expect(refused.problem).toContain('没有扣费');

  bedrock.respondWith({ finishReason: 'Filter reason: prompt' });
  const filtered = await wait(
    ofKind(await images.generate({ manual: MANUAL }), 'image')[0],
    'failed',
  );
  expect(filtered).toMatchObject({ costState: 'settled', costCents: 56 });
  expect(filtered.events.at(-1)?.message).toContain('先按扣费记');
});

test('太频繁时回到排队，过一会儿自动再试，种子不变', async () => {
  await chooseImages(me);
  let refusals = 0;
  const picture = await readImageAsset('sheets/woman-coat-long.png');
  bedrock.respondWith(() => {
    refusals += 1;
    return refusals === 1 ? { status: 429, type: 'ThrottlingException' } : { image: picture };
  });
  start();
  const { images } = await newLook();
  await wait(ofKind(await images.generate({ manual: MANUAL }), 'image')[0], 'succeeded');
  expect(bedrock.calls).toHaveLength(2);
  expect(bedrock.calls[0]?.body.seed).toBe(bedrock.calls[1]?.body.seed);
});

const BUSY = { status: 503, type: 'ServiceUnavailableException' };

test('供应商太忙：隔一会儿再试，试 3 次就停下，每次都先按扣费占着；由人决定再试或者不出了', async () => {
  await chooseImages(me);
  const picture = await readImageAsset('sheets/woman-coat-long.png');
  bedrock.respondWith(BUSY);
  start();
  const { work, images } = await newLook({ budgetCents: 56 * 4 });
  const [first] = ofKind(await images.generate({ manual: MANUAL }), 'image');
  const stopped = await wait(first, 'unknown');
  expect(bedrock.calls).toHaveLength(3);
  expect(stopped).toMatchObject({ isBusy: true, costCents: 168, costState: 'reserved' });
  expect(jobStatusLabel(stopped)).toBe('供应商太忙');
  expect(stopped.problem).toBe('供应商太忙，试了 3 次都没有收，没有出图。可能没有扣费，也可能有');
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(bedrock.calls).toHaveLength(3);

  // 再占用一份会超过上限时不试，原来的还停着。
  await me.setBudget(work.id, 56 * 3);
  const over = await me.send('POST', `/api/jobs/${first?.id}/retry`);
  expect([over.statusCode, over.json().message]).toEqual([
    409,
    expect.stringContaining('还差 0.56 元'),
  ]);
  await me.setBudget(work.id, 56 * 4);
  bedrock.respondWith({ image: picture });
  // 同时点两次，只试一次。
  const both = await Promise.all([1, 2].map(() => me.send('POST', `/api/jobs/${first?.id}/retry`)));
  expect(both.map(({ statusCode }) => statusCode).toSorted()).toEqual([200, 409]);
  expect(await wait(first, 'succeeded')).toMatchObject({ costCents: 56, isBusy: false });
  expect(bedrock.calls).toHaveLength(4);

  bedrock.respondWith(BUSY);
  await me.setBudget(work.id, 100_000);
  const [second] = ofKind(await images.generate({ manual: MANUAL }), 'image');
  await wait(second, 'unknown');
  const ended = await me.post<Job>(`/api/jobs/${second?.id}/resolve`, { action: 'charged' });
  expect(ended).toMatchObject({ status: 'failed', costCents: 168, costState: 'settled' });
  expect(ended.events.at(-1)?.message).toContain('不确定有没有扣费，先按扣费记 1.68 元');
});

test('太忙之后取消，或者之后又被拒绝：前面的可能扣了费，不直接释放', async () => {
  await chooseImages(me);
  let refusal: { status: number; type: string } = BUSY;
  bedrock.respondWith(() => {
    const now = refusal;
    refusal = { status: 400, type: 'ValidationException' };
    return now;
  });
  start();
  const { images } = await newLook();
  const [refused] = ofKind(await images.generate({ manual: MANUAL }), 'image');
  expect(await wait(refused, 'unknown')).toMatchObject({ isBusy: true, costCents: 56 });

  bedrock.respondWith(BUSY);
  const [job] = ofKind(await images.generate({ manual: MANUAL }), 'image');
  await vi.waitFor(async () => {
    const { status, problem } = await me.readJob(job?.id ?? '');
    expect([status, problem]).toEqual(['queued', expect.stringContaining('错误码 503')]);
  }, 5000);
  const cancelled = await me.send('POST', `/api/jobs/${job?.id}/cancel`);
  expect(cancelled.statusCode).toBe(200);
  const stopped = await wait(job, 'unknown');
  expect(stopped).toMatchObject({ isBusy: true, costState: 'reserved' });
  const released = await me.post<Job>(`/api/jobs/${job?.id}/resolve`, { action: 'not_submitted' });
  expect(released).toMatchObject({ status: 'cancelled', costCents: 0 });
});

test('正好在提交时要求取消：太忙不再试，留着占用等人决定；限流的直接取消；交成了照常保存', async () => {
  await chooseImages(me);
  const picture = await readImageAsset('sheets/woman-coat-long.png');
  const { images } = await newLook();
  const { id: userId } = await studio.db.selectFrom('users').select('id').executeTakeFirstOrThrow();
  let answer: { image: Buffer } | { status: number; type: string } = BUSY;
  bedrock.respondWith(async () => {
    // 请求已经发出去，还没有回答。
    const { id } = await studio.db
      .selectFrom('jobs')
      .select('id')
      .where('status', '=', 'submitting')
      .executeTakeFirstOrThrow();
    expect(await transitions.cancelSendingImage(studio.db, id, userId)).toBe(true);
    return answer;
  });
  start();
  const make = async () => {
    const calls = bedrock.calls.length;
    const [job] = ofKind(await images.generate({ manual: MANUAL }), 'image');
    return { job, calls };
  };
  const busy = await make();
  const stopped = await wait(busy.job, 'unknown');
  expect(stopped).toMatchObject({ isBusy: true, costCents: 56, cancelRequested: false });
  // 平常 10 秒之后会再试，测试里很快。
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(bedrock.calls).toHaveLength(busy.calls + 1);

  answer = { status: 429, type: 'ThrottlingException' };
  const limited = await make();
  expect(await wait(limited.job, 'cancelled')).toMatchObject({ costCents: 0 });
  expect(bedrock.calls).toHaveLength(limited.calls + 1);

  answer = { image: picture };
  const done = await make();
  expect(await wait(done.job, 'succeeded')).toMatchObject({ costCents: 56 });
});

test('限流一直不好，过了 10 分钟就结束，没有扣费', async () => {
  await chooseImages(me);
  bedrock.respondWith(async () => {
    await studio.db
      .updateTable('jobs')
      .set({ refused_since: new Date(Date.now() - 11 * 60_000) })
      .execute();
    return { status: 429, type: 'ThrottlingException' };
  });
  start();
  const { images } = await newLook();
  const job = await wait(ofKind(await images.generate({ manual: MANUAL }), 'image')[0], 'failed');
  expect(job).toMatchObject({ costState: 'released', costCents: 0 });
  expect(job.problem).toContain('供应商限流');
  expect(job.problem).toContain('没有扣费');
  expect(bedrock.calls).toHaveLength(2);
});

test('同一个供应商的视频因为余额不足停下时，图片不跟着停；正在提交时要求过取消的，没有交成就取消', async () => {
  const provider = await chooseImages(me);
  const { images } = await newLook();
  const [job] = ofKind(await images.generate({ manual: MANUAL }), 'image');
  const paused = { id: crypto.randomUUID(), provider_id: provider.id };
  await transitions.holdQueue(studio.db, paused, 60_000, '余额不足');
  const row = await studio.db.selectFrom('jobs').selectAll().executeTakeFirstOrThrow();
  expect(row).toMatchObject({ paused_at: null, provider_status: null, problem: '' });
  bedrock.respondWith(async () => {
    await studio.db.updateTable('jobs').set({ cancel_requested_at: new Date() }).execute();
    return { status: 429, type: 'ThrottlingException' };
  });
  start();
  expect(await wait(job, 'cancelled')).toMatchObject({ costState: 'released', costCents: 0 });
  expect(bedrock.calls).toHaveLength(1);
});

test('收到的图坏了：内容留着，试几次还不行就等人，可以结束，花费照记', async () => {
  await chooseImages(me);
  const picture = await readImageAsset('sheets/woman-coat-long.png');
  bedrock.respondWith({ image: picture.subarray(0, 20_000) });
  start();
  const { images } = await newLook();
  const job = await wait(
    ofKind(await images.generate({ manual: MANUAL }), 'image')[0],
    'download_failed',
  );
  expect(job).toMatchObject({ costState: 'settled', received: null, canDownloadAgain: true });
  const ended = await me.post<Job>(`/api/jobs/${job.id}/received`, { action: 'give_up' });
  expect(ended).toMatchObject({ status: 'failed', costCents: 56 });
  expect(bedrock.calls).toHaveLength(1);
});

test('提交途中后台中断：图片标为状态不明，提示词标为失败并按预计的记', async () => {
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  const { images } = await newLook();
  const [image] = ofKind(await images.generate({ manual: MANUAL }), 'image');
  const written = await images.tryWrite();
  expect(written.statusCode).toBe(201);
  const [prompt] = ofKind(written.json(), 'image_prompt');
  for (const job of [image, prompt]) await transitions.startSubmitting(studio.db, job?.id ?? '');
  expect(await recoverInterrupted(studio.db)).toBe(2);
  await wait(image, 'unknown');
  const failed = await wait(prompt, 'failed');
  expect(failed.costState).toBe('settled');
  // 预计时按要求写到最长算，记账时按实际发出去的算。
  expect(failed.costCents).toBeGreaterThan(0);
  expect(failed.costCents).toBeLessThanOrEqual(failed.estimatedCents);
});

const answering = (changes: object = {}) =>
  text.respondWith({ text: JSON.stringify({ ...WRITTEN, ...changes }) });
/** 几十个词的一件衣服，怎么都排不进图片模型看得清的长度。 */
const LONG = Array.from({ length: 60 }, () => 'red').join(' ');
const describe = (look: Reference, description: string) =>
  me.send('PATCH', me.urlOf(look), {
    body: { version: look.version, saveId: crypto.randomUUID(), description },
  });

test('点一次就好：先整理成英文再出图，一起占用预算；描述没有改时不再整理', async () => {
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  answering();
  const { look, images } = await newLook({ budgetCents: 100_000 });
  const before = await images.read();
  expect(before.draft).toMatchObject({ auto: null, manual: null, picked: null });
  const writing = before.writer?.cents ?? 0;
  expect(writing).toBeGreaterThan(0);
  const state = await images.generate({ count: 2 });
  expect(state.budget.spending.real).toEqual({ reservedCents: 112 + writing, settledCents: 0 });
  expect(ofKind(state, 'image').map(jobStatusLabel)).toEqual(['等提示词写好', '等提示词写好']);
  start();
  for (const job of ofKind(state, 'image')) await wait(job, 'succeeded');
  expect(text.requests).toHaveLength(1);
  const sent = JSON.stringify(text.requests[0]?.body);
  expect(sent).toContain('左眼下有一颗痣');

  // 底图用整理时选的，不是按中文猜的。
  const base = await readImageAsset('sheets/woman-skirt-short.png');
  expect(bedrock.calls).toHaveLength(2);
  for (const { body } of bedrock.calls) {
    expect(body.image).toBe(base.toString('base64'));
    // 先是画什么和画风，再是人和衣服，背景在最后。
    expect(body.prompt).toMatch(
      /^character turnaround sheet.*cel shading\. young woman aged 20, .*small mole\. full body, .*grey background/,
    );
    // 固定的几样还在，重复的只留一个。
    expect(body.negative_prompt).toBe(
      'extra people, back view, belt, text, different clothes, busy background, letters, watermark, logo, 3d render, photo',
    );
  }
  const after = await images.read();
  expect(after.draft).toMatchObject({
    auto: {
      description: 'young woman aged 20, (black hair:1.4), (white shirt:1.4), small mole',
      ...{ current: true, assumedOrigin: true, faint: [] },
    },
    requested: null,
    manual: null,
    sheet: { figure: 'woman', outfit: 'skirt', hair: 'short' },
  });
  expect(after.candidates[0]).toMatchObject({
    prompt: bedrock.calls[0]?.body.prompt,
    basis: '底图：女，裙子，短发',
    manual: false,
  });

  const again = await images.generate();
  expect(ofKind(again, 'image_prompt')).toHaveLength(1);
  await wait(ofKind(again, 'image')[0], 'succeeded');

  await describe(look, '灰色大衣');
  expect((await images.read()).draft.auto?.current).toBe(false);
  answering({ outfit: 'coat' });
  await wait(ofKind(await images.generate(), 'image')[0], 'succeeded');
  // 照着上一次的英文更新，没有改的地方才不会换一种写法。
  const update = JSON.stringify(text.requests[0]?.body);
  expect(update).toContain('灰色大衣');
  expect(update).toContain('young woman aged 20');
  expect(update).toContain('后来改过');
});

test('没有整理好：停在那里说明，一张图都不出，出图的预算全部释放', async () => {
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  start();
  const { images } = await newLook({ budgetCents: 1_000_000 });
  for (const [answer, words] of [
    [JSON.stringify({ ...WRITTEN, realPerson: '像刘某某', key: [] }), '像刘某某'],
    [JSON.stringify({ ...WRITTEN, key: parts('年轻女人') }), '还有中文'],
    ['{"description":1}', '不符合格式'],
    ['好的，我来写', '格式'],
  ] as const) {
    text.respondWith({ text: answer });
    const state = await images.generate({ count: 2 });
    const prompt = await wait(ofKind(state, 'image_prompt')[0], 'failed');
    expect(prompt.problem).toContain(words);
    expect(prompt.costState).toBe('settled');
    for (const image of ofKind(state, 'image').slice(0, 2)) {
      const failed = await wait(image, 'failed');
      expect(failed).toMatchObject({ costState: 'released', costCents: 0 });
      expect(failed.problem).toContain('没有整理好');
    }
  }
  expect(bedrock.calls).toHaveLength(0);
  const { draft, budget } = await images.read();
  expect(draft.auto).toBeNull();
  expect(budget.spending.real.reservedCents).toBe(0);
  // 改好之后，再点一次就好。
  answering();
  await wait(ofKind(await images.generate(), 'image')[0], 'succeeded');
});

test('照着出好的一张用中文说要改哪里：只改那一处，第一张用同一个种子', async () => {
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  answering();
  start();
  const { images } = await newLook({ budgetCents: 100_000 });
  await wait(ofKind(await images.generate(), 'image')[0], 'succeeded');
  const recolored = await images.tryRecolor({});
  await wait(ofKind(recolored.json(), 'image')[0], 'succeeded');
  const [first] = (await images.read()).candidates;
  // 模型把要改的放进了不要紧的，程序把它提到前面。
  answering({
    ...{ key: parts('young woman', '(black hair:1.4)'), outfit: 'coat' },
    rest: [...parts('white shoes'), asked('(ankle-length coat:1.5)')],
  });
  const revise = { jobId: first?.jobId, note: '大衣再长一点' };
  const state = await images.generate({ revise, count: 2 });
  for (const job of ofKind(state, 'image')) await wait(job, 'succeeded');
  const sent = JSON.stringify(text.requests[0]?.body);
  expect(sent).toContain('大衣再长一点');
  expect(sent).toContain('young woman aged 20');
  // 图上换过的颜色，英文里还没有写，也要告诉模型。
  expect(sent).toContain('dark navy blue hair');
  const { candidates, draft } = await images.read();
  expect(candidates[0]).toMatchObject({ note: '大衣再长一点', manual: false });
  expect(candidates.slice(0, 2).map(({ seed }) => seed)).toContain(first?.seed);
  const revised = 'young woman, (black hair:1.4), (ankle-length coat:1.5), white shoes';
  expect(candidates[0]?.prompt).toContain(`cel shading. ${revised}. full body`);
  // 要求不会自己跟到下一次：默认还是按描述画，要带上得自己选。
  expect(draft.auto?.description).toContain('young woman aged 20, (black hair:1.4)');
  expect(draft.requested).toMatchObject({ description: revised, notes: ['大衣再长一点'] });
  const requests = text.requests.length;
  await wait(ofKind(await images.generate(), 'image')[0], 'succeeded');
  expect((await images.read()).candidates[0]?.prompt).toContain('young woman aged 20');
  const carry = draft.requested?.jobId;
  await wait(ofKind(await images.generate({ carry }), 'image')[0], 'succeeded');
  const carried = (await images.read()).candidates[0];
  expect(carried?.prompt).toContain(revised);
  expect(carried?.basis).toBe('底图：女，长外套，短发');
  expect(text.requests).toHaveLength(requests);

  // 照着带要求的那一张再改，两句都记着；旧的那一份就不能再带了。
  answering({ key: [...parts('young woman'), asked('open collar')] });
  const collar = { jobId: carried?.jobId, note: '领子敞开' };
  await wait(ofKind(await images.generate({ revise: collar }), 'image')[0], 'succeeded');
  expect((await images.read()).draft.requested?.notes).toEqual(['大衣再长一点', '领子敞开']);
  expect((await images.tryGenerate({ carry })).json().error).toBe('quote_changed');
  // 描述改过之后，以前的要求不一定还说得通，不再提。
  await describe(await me.read(state.jobs[0]?.reference as Reference), '灰色大衣');
  expect((await images.read()).draft.requested).toBeNull();
});

test('要紧的写得太长：先请模型缩短一次，还不行就写明哪几样排不进去，不拿去出图', async () => {
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  start();
  const { images } = await newLook({ budgetCents: 1_000_000 });
  const long = { ...WRITTEN, key: [...parts('young woman'), ...parts(LONG, '(white shirt:1.4)')] };
  text.respondWith(() => ({
    text: JSON.stringify(text.requests.length === 1 ? long : WRITTEN),
  }));
  await wait(ofKind(await images.generate(), 'image')[0], 'succeeded');
  expect(text.requests).toHaveLength(2);
  const again = JSON.stringify(text.requests[1]?.body);
  expect(again).toContain('排不进去');
  expect(again).toContain('原文里的 (white shirt:1.4)');

  text.respondWith({ text: JSON.stringify(long) });
  await describe(await me.read((await images.read()).jobs[0]?.reference as Reference), '灰色大衣');
  const state = await images.generate();
  const prompt = await wait(ofKind(state, 'image_prompt')[0], 'failed');
  expect(prompt.problem).toContain('原文里的 (white shirt:1.4)');
  expect(prompt.problem).toContain('请把外观描述或关键外貌删短一些');
  expect(await wait(ofKind(state, 'image')[0], 'failed')).toMatchObject({ costState: 'released' });
  expect(bedrock.calls).toHaveLength(1);
});

test('正在请模型缩短时后台中断：两次都算进花费', async () => {
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  const { images } = await newLook({ budgetCents: 100_000 });
  const conclude = async (key: object[]) => {
    const state = await images.generate();
    const id = ofKind(state, 'image_prompt')[0]?.id ?? '';
    const value = { ...WRITTEN, key };
    await transitions.startSubmitting(studio.db, id);
    await transitions.saveAnswer(studio.db, id, {
      ...{ number: 1, raw: JSON.stringify(value), value, problems: ['不合格'], failure: null },
      ...{ usage: { inputTokens: 1000, outputTokens: 1000, cachedInputTokens: 0 }, note: '' },
    });
    await recoverInterrupted(studio.db);
    return wait({ id }, 'failed');
  };
  const once = await conclude(parts('年轻女人'));
  const twice = await conclude(parts('young woman', LONG));
  expect(twice.problem).toContain('排不进去');
  expect(twice.costCents).toBeGreaterThan(once.costCents);
});

test('主人自己改过的英文不会被自动整理盖掉；照着它再改，仍然算主人的', async () => {
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  start();
  const { look, images } = await newLook({ budgetCents: 100_000 });
  await wait(ofKind(await images.generate({ manual: MANUAL }), 'image')[0], 'succeeded');
  expect(text.requests).toHaveLength(0);
  await describe(look, '灰色大衣');
  expect((await images.read()).draft.manual).toEqual({ ...MANUAL, outdated: true });

  // 前面那一段也是主人写的，多长都不拦。
  const red = { key: [...parts('young woman'), asked('(red hair:1.4)')], rest: [] };
  answering({ ...red, avoid: 'hat' });
  const [first] = (await images.read()).candidates;
  const revise = { jobId: first?.jobId, note: '头发换成红的' };
  await wait(ofKind(await images.generate({ revise }), 'image')[0], 'succeeded');
  const { draft, candidates } = await images.read();
  expect(draft).toMatchObject({
    auto: null,
    manual: {
      ...{ ...MANUAL, description: 'young woman, (red hair:1.4)', avoid: 'hat' },
      outdated: false,
    },
  });
  expect(candidates[0]?.prompt).toBe(
    'character sheet. young woman, (red hair:1.4). plain grey background',
  );

  // 改回自动的。
  answering();
  await wait(ofKind(await images.generate(), 'image')[0], 'succeeded');
  expect((await images.read()).draft).toMatchObject({ auto: { current: true }, manual: null });

  // 之后又用自己的，再照着自动的那一张改，也不会把自己的换掉。
  await wait(ofKind(await images.generate({ manual: MANUAL }), 'image')[0], 'succeeded');
  const automatic = (await images.read()).candidates.find(({ manual }) => !manual);
  answering();
  const collar = { jobId: automatic?.jobId, note: '领子立起来' };
  await wait(ofKind(await images.generate({ revise: collar }), 'image')[0], 'succeeded');
  expect((await images.read()).draft.manual).toMatchObject(MANUAL);
});

test('等着提示词的图能单独取消；取消提示词，图也一起结束', async () => {
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  answering();
  const { images } = await newLook({ budgetCents: 100_000 });
  const state = await images.generate({ count: 2 });
  const [kept, dropped] = ofKind(state, 'image');
  await me.post(`/api/jobs/${dropped?.id}/cancel`);
  start();
  await wait(kept, 'succeeded');
  await wait(dropped, 'cancelled');
  expect(bedrock.calls).toHaveLength(1);
  await stop();

  await describe(await me.read(state.jobs[0]?.reference as Reference), '蓝色大衣');
  // 图全部取消了，还没有开始的整理也不做，不为它花钱。
  const none = await images.generate({ count: 2 });
  await Promise.all(
    ofKind(none, 'image')
      .slice(0, 2)
      .map(({ id }) => me.post(`/api/jobs/${id}/cancel`)),
  );
  const prompt = await wait(ofKind(none, 'image_prompt')[0], 'cancelled');
  expect(prompt).toMatchObject({ costCents: 0, costState: 'released' });
  expect(prompt.events.at(-1)?.message).toContain('等着它的图都取消了');

  await describe(await me.read(state.jobs[0]?.reference as Reference), '灰色大衣');
  const next = await images.generate({ count: 2 });
  await me.post(`/api/jobs/${ofKind(next, 'image_prompt')[0]?.id}/cancel`);
  for (const job of ofKind(next, 'image').slice(0, 2)) await wait(job, 'cancelled');
  expect((await images.read()).budget.spending.real.reservedCents).toBe(0);
});

test('整理途中后台中断：提示词按预计的记，等着它的图结束，不花钱', async () => {
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  const { images } = await newLook({ budgetCents: 100_000 });
  const state = await images.generate();
  await transitions.startSubmitting(studio.db, ofKind(state, 'image_prompt')[0]?.id ?? '');
  start();
  await wait(ofKind(state, 'image_prompt')[0], 'failed');
  expect(await wait(ofKind(state, 'image')[0], 'failed')).toMatchObject({ costState: 'released' });
  expect(bedrock.calls).toHaveLength(0);
});

test('恢复备份之后：还没有交上去的真实任务都不自动再交，按种类停下等人决定；模拟的照常做', async () => {
  // 模拟的，不花钱。
  const free = await newLook();
  const simulated = ofKind(await free.images.generate(), 'image')[0];
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  answering();
  const manual = await newLook({ budgetCents: 100_000 });
  const written = ofKind(await manual.images.generate({ manual: MANUAL }), 'image')[0];
  const waiting = await (await newLook({ budgetCents: 100_000 })).images.generate();
  const script = scriptClient(me);
  const { episodes } = await script.paste(manual.work.id, SAMPLE_SCRIPT.text);
  await script.submit(manual.work.id, [episodes[0]?.id ?? '']);
  const breakdown = (await script.readEpisode(episodes[0]?.id ?? '')).jobs[0];

  const takenAt = '2026-12-29 15:30';
  expect(await transitions.settleRestored(studio.db, takenAt)).toEqual({
    unknown: 1,
    onOwnMachine: 0,
    failed: 3,
    retried: 0,
  });
  // 再做一遍也不变。
  expect(await transitions.settleRestored(studio.db, takenAt)).toEqual({
    unknown: 0,
    onOwnMachine: 0,
    failed: 0,
    retried: 0,
  });
  start();
  await wait(simulated, 'succeeded');
  const problem = expect.stringContaining(`恢复了 ${takenAt} 的备份`);
  expect(await me.readJob(written?.id ?? '')).toMatchObject({
    ...{ status: 'unknown', costState: 'reserved', costCents: 56, problem },
  });
  for (const job of [...waiting.jobs, breakdown]) {
    const now = await me.readJob(job?.id ?? '');
    expect(now, now.kind).toMatchObject({ status: 'failed', costState: 'settled', problem });
    expect(now.costCents).toBe(now.estimatedCents);
  }
  expect(bedrock.calls).toHaveLength(0);
  expect(text.requests).toHaveLength(0);
});

test('恢复备份之后：太忙停下的图照旧等人决定，写明之后可能又试过；再恢复一次只留最近的说明', async () => {
  await chooseImages(me);
  const { images } = await newLook({ budgetCents: 100_000 });
  const image = ofKind(await images.generate({ manual: MANUAL }), 'image')[0];
  await studio.pool.query(
    `update jobs set status = 'unknown', busy_refusals = 3, problem = '供应商太忙' where id = $1`,
    [image?.id],
  );
  for (const takenAt of ['2026-12-28 10:00', '2026-12-29 15:30']) {
    expect(await transitions.settleRestored(studio.db, takenAt)).toMatchObject({ retried: 1 });
  }
  const now = await me.readJob(image?.id ?? '');
  expect(now).toMatchObject({ status: 'unknown', isBusy: true, costState: 'reserved' });
  expect(now.problem).toMatch(/^供应商太忙。恢复了 2026-12-29 15:30 的备份.*可能又试过/);
  expect(now.problem).not.toContain('2026-12-28');
});

test('没有整理好的图，数据库不让它开始；整理好的内容写过就不能再改', async () => {
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  answering();
  const { images } = await newLook({ budgetCents: 100_000 });
  const state = await images.generate();
  const [image] = ofKind(state, 'image');
  await expect(transitions.startSubmitting(studio.db, image?.id ?? '')).rejects.toThrow(
    'jobs_prompt_check',
  );
  start();
  await wait(image, 'succeeded');
  await expect(
    studio.db
      .updateTable('jobs')
      .set({ final_input: '{}' })
      .where('id', '=', image?.id ?? '')
      .execute(),
  ).rejects.toThrow('不可修改');
});

test('只整理、先看看：不出图，之后出图直接用它', async () => {
  await chooseImages(me);
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  answering();
  start();
  const { images } = await newLook({ budgetCents: 100_000 });
  const response = await images.tryWrite();
  expect(response.statusCode).toBe(201);
  await wait(ofKind(response.json(), 'image_prompt')[0], 'succeeded');
  expect(bedrock.calls).toHaveLength(0);
  await wait(ofKind(await images.generate(), 'image')[0], 'succeeded');
  expect(text.requests).toHaveLength(1);
});

test('模拟的图不看提示词：选了语言模型也不花钱整理', async () => {
  await chooseTextModel(me, { baseUrl: text.baseUrl });
  start();
  const { images } = await newLook();
  const state = await images.generate();
  await wait(ofKind(state, 'image')[0], 'succeeded');
  expect(ofKind(state, 'image_prompt')).toEqual([]);
  expect(text.requests).toHaveLength(0);
  const { candidates } = await images.read();
  const refused = await images.tryGenerate({
    revise: { jobId: candidates[0]?.jobId, note: '大衣再长一点' },
  });
  expect(refused.statusCode).toBe(409);
});

test('任务里存着提交时的全部内容，之后改描述、换设置都不影响', async () => {
  const provider = await chooseImages(me);
  const { look, images } = await newLook();
  const state = await images.generate({ manual: MANUAL });
  await describe(look, '灰色大衣');
  start();
  await wait(ofKind(state, 'image')[0], 'succeeded');
  const row = await studio.db.selectFrom('jobs').selectAll().executeTakeFirstOrThrow();
  const input = row.input as ImageInput;
  expect(row).toMatchObject({ provider_id: provider.id, look_id: look.id, image_target: 'sheet' });
  expect(bedrock.calls[0]?.body).toMatchObject({ prompt: input.prompt, seed: input.seed });
});

test('排队时删掉或停用了，就不再为它花钱', async () => {
  await chooseImages(me);
  const { work, look, images } = await newLook();
  const deleted = await images.generate({ manual: MANUAL, count: 2 });
  await me.send('DELETE', me.urlOf(look));
  const station = await me.newLocation(work.id, '旧站台');
  const disabled = await imageClient(me, station).generate({ manual: MANUAL }, 'wide');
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
  expect(bedrock.calls).toHaveLength(0);
});

test('供应商停用之后，还没有发出去的结束，不花钱', async () => {
  const provider = await chooseImages(me);
  const { images } = await newLook();
  const state = await images.generate({ manual: MANUAL });
  await me.post(`/api/providers/${provider.id}/disable`);
  start();
  const job = await wait(ofKind(state, 'image')[0], 'failed');
  expect(job).toMatchObject({ costState: 'released' });
  expect(job.problem).toContain('停用');
  expect(bedrock.calls).toHaveLength(0);
});
