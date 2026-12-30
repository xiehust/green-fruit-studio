import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import type {
  ImageGeneration,
  ModelSettings,
  Provider,
  PurposeSettings,
  Reference,
  Shot,
} from '@green-fruit/shared';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import {
  call,
  chooseMinimaxImages,
  imageClient,
  MANUAL,
} from '../../../test/support/image-settings.ts';
import { makeImage } from '../../../test/support/images.ts';
import {
  imageError,
  imageUsage,
  type Minimax,
  minimaxEnv,
  startMinimax,
} from '../../../test/support/minimax.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker, type Worker } from '../../../test/support/worker.ts';
import { change, expectRecordsHaveFiles, settingsClient } from '../../api/test/support.ts';
import { costOf } from './support.ts';

/** 用 MiniMax 出图：真实的接口服务、数据库、文件和后台进程，只有供应商是假的。 */
vi.setConfig({ testTimeout: 60_000 });
const SECRETS_KEY = 'ab'.repeat(32);
const KEY = 'sk-minimax-very-secret-7f3a';
let cn: Minimax;
let intl: Minimax;
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let owner: Awaited<ReturnType<Studio['signedIn']>>;
let provider: Provider;
let worker: Worker | null = null;
let output = '';

beforeAll(async () => {
  cn = await startMinimax({ site: 'cn', key: KEY });
  intl = await startMinimax({ site: 'intl', key: `${KEY}-intl` });
});
afterAll(async () => {
  await cn.stop();
  await intl.stop();
});
beforeEach(async () => {
  cn.reset();
  intl.reset();
  output = '';
  const models = modelRuntimeFromEnv({ ...minimaxEnv(cn, intl), SECRETS_KEY });
  studio = await startStudio({ config: { models } });
  owner = await studio.signedIn('owner', 'admin');
  me = settingsClient(owner);
  provider = await chooseMinimaxImages(owner, cn);
});
afterEach(async () => {
  await stop();
  // 密钥和供应商的原文，不能留在日志和数据库里。
  const secret = /sk-minimax|secret-in/;
  expect(output).not.toMatch(secret);
  expect(studio.logs.join('')).not.toMatch(secret);
  for (const table of ['jobs', 'job_events', 'providers']) {
    const { rows } = await studio.pool.query(`select row_to_json(t)::text as line from ${table} t`);
    expect(rows.map(({ line }) => line).join('')).not.toMatch(secret);
  }
  await studio.stop();
});

const start = async () => {
  worker = await startWorker(studio, { env: { ...minimaxEnv(cn, intl), SECRETS_KEY } });
};
async function stop(how: 'stop' | 'kill' = 'stop') {
  await worker?.[how]();
  output += worker?.output() ?? '';
  worker = null;
}
const clientOf = (reference: Pick<Reference, 'kind' | 'id'>) => imageClient(owner, reference);
/** 等全部出图任务有结论。 */
async function settled(images: ReturnType<typeof imageClient>): Promise<ImageGeneration> {
  await expect
    .poll(async () => (await images.read()).jobs.map(({ status }) => status), { timeout: 30_000 })
    .not.toEqual(
      expect.arrayContaining([expect.toBeOneOf(['queued', 'submitting', 'downloading'])]),
    );
  return images.read();
}
async function place(
  images: ReturnType<typeof imageClient>,
  jobId: string | undefined,
  ...purposes: string[]
) {
  const response = await images.tryPlace(
    jobId,
    purposes.map((purpose) => ({ purpose })),
  );
  expect(response.statusCode, response.body).toBe(200);
}
/** 一个角色，已经有一个定稿的造型，又新建了另一个。 */
async function secondLook() {
  const { shot, work } = await me.newReadyShot();
  const [cast] = shot.cast as [Shot['cast'][number]];
  await me.setBudget(work.id, 100_000);
  const look = await me.newLook(cast.characterId, '冬装');
  return { look, work, characterId: cast.characterId };
}

test('三视图：直接发中文，只带底图，不用先整理；按实际用量结算，存下改写之后的提示词', async () => {
  const { work } = await me.newReadyShot();
  await me.setBudget(work.id, 1000);
  const character = await me.newCharacter(work.id, '陆沉');
  const look = await me.newLook(character.id, '风衣');
  const images = clientOf(look);
  const before = await images.read();
  expect(before.model).toMatchObject({
    ...{ label: 'MiniMax-H3-Image', language: 'zh', simulated: false },
    where: 'MiniMax · 国内站',
    uploadNote: expect.stringContaining('没有写保留多久'),
  });
  expect(before.writer).toBeNull();
  expect(before.targets[0]).toMatchObject({ cents: 18, problem: null, references: [] });
  await images.generate();
  await start();
  const { candidates, jobs } = await settled(images);
  expect(jobs).toHaveLength(1);
  expect(cn.drawn).toHaveLength(1);
  const [sent] = cn.drawn;
  expect(sent).toMatchObject({ n: 1, size: '2496x1664', aigc_watermark: false });
  expect(sent?.images).toHaveLength(1);
  expect(sent?.prompt).toContain('横着分成三格');
  expect(sent?.prompt).toContain('长相：左眼下有一颗痣');
  expect(sent?.prompt).toContain('造型：白衬衫');
  expect(sent?.prompt).toContain('画面里不要出现：');
  // 4000 × 15 + 1000 × 10 + 4096 × 25，每百万元，是 0.1724 元。
  expect(candidates[0]).toMatchObject({
    ...{ costCents: 18, simulated: false, modelLabel: 'MiniMax-H3-Image' },
    revisedPrompt: expect.stringMatching(/^改写过：/),
    image: { width: 2496, height: 1664 },
  });
  await place(images, candidates[0]?.jobId, 'front', 'side', 'face');
  await expectRecordsHaveFiles(studio);
});

test('换造型：默认带上同一个人已经定稿的脸和正面，写明哪几张、加多少钱；主人能去掉', async () => {
  const { look } = await secondLook();
  const images = clientOf(look);
  const [quote] = (await images.read()).targets;
  expect(quote).toMatchObject({ cents: 28, referenceCents: 5 });
  expect(quote?.references.map(({ label }) => label)).toEqual([
    '“校服”定稿的脸部特写',
    '“校服”定稿的正面',
  ]);
  await images.generate();
  await images.generate({ without: [quote?.references[1]?.mediaId] });
  await start();
  const { candidates, jobs } = await settled(images);
  expect(cn.drawn.map(({ images: own }) => own.length).toSorted()).toEqual([2, 3]);
  expect(jobs.map(({ estimatedCents }) => estimatedCents)).toEqual([23, 28]);
  expect(candidates.map(({ references }) => references.length).toSorted()).toEqual([1, 2]);
  const full = cn.drawn.find(({ images: own }) => own.length === 3);
  expect(full?.prompt).toContain('图2、图3 是这个人已经定稿的样子');
  expect(full?.prompt).toContain('衣服不要照它');
});

const sizeOf = async (dataUrl: string | undefined) => {
  const { width = 0, height = 0 } = await sharp(
    Buffer.from(dataUrl?.split(',')[1] ?? '', 'base64'),
  ).metadata();
  return { width, height, pixels: width * height };
};

test('照着一张改、换颜色：都在那一张上改，其余不变，不用语言模型', async () => {
  const { look } = await secondLook();
  const images = clientOf(look);
  await images.generate();
  await start();
  const [first] = (await settled(images)).candidates;
  await images.generate({ revise: { jobId: first?.jobId, note: '毛衣换成黑色' } });
  const recolored = await images.tryRecolor({ jobId: first?.jobId });
  expect(recolored.statusCode, recolored.body).toBe(201);
  await settled(images);
  const [drawn, ...edits] = cn.drawn;
  // 官方参考价按 1K 的图写，所以送 1K 的；在一张上改时送原来那么大的，报价也按那么大算。
  expect((await sizeOf(drawn?.images[0]?.image_url)).pixels).toBeLessThanOrEqual(1024 * 1024);
  expect(await sizeOf(edits[0]?.images[0]?.image_url)).toMatchObject({ width: 2496, height: 1664 });
  const { jobs, targets, recolor } = await images.read();
  expect(jobs.map(({ estimatedCents }) => estimatedCents)).toEqual([33, 33, 28]);
  expect([targets[0]?.reviseCents, recolor?.cents]).toEqual([33, 33]);
  expect(edits.map(({ images: own }) => own.length)).toEqual([1, 1]);
  const texts = edits.map(({ prompt }) => prompt).join('\n');
  expect(texts).toContain('只改图1 里的这一处：毛衣换成黑色');
  expect(texts).toContain('仍然是横着的三格');
  const { candidates } = await images.read();
  expect(candidates).toHaveLength(3);
  expect(candidates.find(({ note }) => note)?.basis).toBe('在另一张上改');
});

test('地点：全景照着画风图，其他角度照着自己的全景，要是同一个地方', async () => {
  const { work } = await me.newReadyShot();
  await me.setBudget(work.id, 1000);
  const images = clientOf(await me.newLocation(work.id, '面馆'));
  await images.generate({}, 'wide');
  await start();
  const [wide] = (await settled(images)).candidates;
  await place(images, wide?.jobId, 'wide');
  await images.generate({}, 'other');
  await settled(images);
  const [first, second] = cn.drawn;
  expect(first).toMatchObject({ size: '1536x2720' });
  expect(first?.prompt).toContain('图1 只学画法和颜色');
  expect(second?.prompt).toContain('图1 是这个地方的全景');
  const { width, height, pixels } = await sizeOf(second?.images[0]?.image_url);
  expect(width / height).toBeCloseTo(1536 / 2720, 2);
  expect(pixels).toBeLessThanOrEqual(1024 * 1024);
});

test.each([
  ['描述没有通过审核', () => imageError(422, 1026), 'failed', '内容审核不通过', 0],
  ['画出来的没有通过审核', () => imageError(422, 1027), 'failed', '没有通过画出来的图', 0],
  ['余额不足', () => imageError(402, 1008), 'failed', '余额不足', 0],
  [
    '写明一张都没有画成',
    () => imageError(500, 1000, { generated_images: 0 }),
    'failed',
    '没有扣费',
    0,
  ],
  ['出错了，没有写画没画成', () => imageError(500, 1000), 'unknown', '供应商出错了', 18],
  ['回答是网页', () => ({ status: 200, body: '<html>', type: 'text/html' }), 'unknown', '网页', 18],
  [
    '写着画了 0 张',
    () => ({ status: 200, body: { data: [], usage: { generated_images: 0 } } }),
    'failed',
    '没有扣费',
    0,
  ],
  [
    '只有半截回答',
    () => ({ status: 200, body: '{"created":1,"da', type: 'application/json' }),
    'unknown',
    '读不出来',
    18,
  ],
  ['说画好了，没有图', () => ({ status: 200, body: { data: [{}] } }), 'failed', '没有给图', 18],
] as const)('%s：只交一次，按官方写的记钱', async (_what, answer, status, reason, cents) => {
  cn.next('images', answer);
  const { work } = await me.newReadyShot();
  await me.setBudget(work.id, 1000);
  const images = clientOf(await me.newLocation(work.id, '面馆'));
  await images.generate({}, 'wide');
  await start();
  const [job] = (await settled(images)).jobs;
  expect(job).toMatchObject({ status, problem: expect.stringContaining(reason) });
  expect(costOf(job as NonNullable<typeof job>).costCents).toBe(cents);
  expect(cn.drawn).toHaveLength(1);
});

test('等回答时被强行结束：不知道画没画成，不自动再交', async () => {
  const reached = Promise.withResolvers<void>();
  cn.next('images', () => {
    reached.resolve();
    return undefined;
  });
  const { work } = await me.newReadyShot();
  await me.setBudget(work.id, 1000);
  const images = clientOf(await me.newLocation(work.id, '面馆'));
  await images.generate({}, 'wide');
  await start();
  await reached.promise;
  await stop('kill');
  await start();
  await expect
    .poll(async () => (await images.read()).jobs[0]?.status, { timeout: 30_000 })
    .toBe('unknown');
  expect(cn.drawn).toHaveLength(1);
});

test('用量离谱或者没有给：最多记报价的十倍，没有或者太少就按报价', async () => {
  const { work } = await me.newReadyShot();
  await me.setBudget(work.id, 10_000);
  const images = clientOf(await me.newLocation(work.id, '面馆'));
  const picture = await sharp({
    create: { width: 1536, height: 2720, channels: 3, background: '#345' },
  })
    .png()
    .toBuffer();
  const answer = (usage?: object) => () => ({
    status: 200,
    body: { data: [{ b64_json: picture.toString('base64') }], ...(usage ? { usage } : {}) },
  });
  const huge = imageUsage(1);
  huge.output_tokens_details.image_tokens = 1e9;
  cn.next('images', answer(huge));
  cn.next('images', answer());
  const tiny = imageUsage(1);
  tiny.output_tokens_details.image_tokens = 1;
  cn.next('images', answer(tiny));
  await images.generate({ count: 3 }, 'wide');
  await start();
  const { candidates } = await settled(images);
  expect(candidates.map(({ costCents }) => costCents).toSorted((a, b) => a - b)).toEqual([
    18, 18, 180,
  ]);
});

test('照着改、换颜色里要求像真人的，不提交；太窄长的定稿图不带', async () => {
  const { look, characterId } = await secondLook();
  const images = clientOf(look);
  await images.generate();
  await start();
  const [first] = (await settled(images)).candidates;
  const revise = { jobId: first?.jobId, note: '改成长得像某明星的样子' };
  const refused = await images.tryGenerate({ revise });
  expect([refused.statusCode, refused.json().message]).toEqual([
    400,
    expect.stringContaining('只能画虚构的人物'),
  ]);
  expect(cn.drawn).toHaveLength(1);
  // 官方不收比 4:1 更窄长的，最近定稿的那个造型只带得上脸。
  const narrow = await me.newLook(characterId, '睡衣');
  await me.upload(narrow, 'front', { bytes: await makeImage({ width: 260, height: 1200 }) });
  await me.upload(narrow, 'side');
  await me.approve(await me.upload(narrow, 'face'));
  const third = clientOf(await me.newLook(characterId, '雨衣'));
  expect((await third.read()).targets[0]?.references.map(({ label }) => label)).toEqual([
    '“睡衣”定稿的脸部特写',
  ]);
});

test('供应商画的长宽不对：看得到，但是放进图位时说明裁不成三格', async () => {
  const wrong = await sharp({
    create: { width: 2496, height: 1000, channels: 3, background: '#345' },
  })
    .png()
    .toBuffer();
  cn.next('images', () => ({
    status: 200,
    body: { data: [{ b64_json: wrong.toString('base64') }], usage: imageUsage(1) },
  }));
  const { look } = await secondLook();
  const images = clientOf(look);
  await images.generate();
  await start();
  const [candidate] = (await settled(images)).candidates;
  const placed = await images.tryPlace(candidate?.jobId, [{ purpose: 'front' }]);
  expect([placed.statusCode, placed.json().message]).toEqual([
    409,
    expect.stringContaining('裁不成三格'),
  ]);
});

test('国际站：价格不一样；排队时换了站点，不照旧的价格交', async () => {
  const { work } = await me.newReadyShot();
  await me.setBudget(work.id, 1000);
  const images = clientOf(await me.newLocation(work.id, '面馆'));
  await images.generate({}, 'wide');
  const moved = await me.send('PATCH', `/api/providers/${provider.id}`, {
    body: change(provider.version, { region: 'intl', key: intl.key }),
  });
  expect(moved.statusCode, moved.body).toBe(200);
  await start();
  const { jobs, model, targets } = await settled(images);
  expect(jobs[0]).toMatchObject({ status: 'failed', problem: expect.stringContaining('国际站') });
  expect(model.label).toBe('MiniMax-H3-Image（国际站）');
  expect(targets[0]?.cents).toBe(22);
  await images.generate({}, 'wide');
  const [job] = (await settled(images)).jobs;
  expect(job?.status).toBe('succeeded');
  expect(job?.consoleUrl).toContain('platform.minimax.io');
  expect([cn.drawn.length, intl.drawn.length]).toEqual([0, 1]);
});

test('没有写描述、要求像真人的，都不提交', async () => {
  const { work } = await me.newReadyShot();
  await me.setBudget(work.id, 1000);
  const noodles = await me.newLocation(work.id, '面馆');
  const save = (description: string, version: number) =>
    me.send('PATCH', `/api/locations/${noodles.id}`, { body: change(version, { description }) });
  await save('', 1);
  const images = clientOf(noodles);
  expect((await images.read()).targets[0]?.problem).toContain('先写描述');
  await save('墙上挂着长得像某明星本人的海报', 2);
  expect((await images.tryGenerate({}, 'wide')).json().message).toContain('只能画虚构的人物');
  expect(cn.drawn).toEqual([]);
});

test('以前给别的图片模型自己写的英文，换成 MiniMax 之后不接着用', async () => {
  const { look } = await secondLook();
  const images = clientOf(look);
  const { purposes } = await call<ModelSettings>(owner, 'GET', '/api/model-settings');
  const saved = purposes.find(({ purpose }) => purpose === 'look_image');
  const choose = (image: object | null, version: number) =>
    call<PurposeSettings>(owner, 'PATCH', '/api/purposes/look_image', {
      ...{ version, saveId: crypto.randomUUID(), image },
    });
  // 先换成模拟的，自己写一份英文。
  const { version } = await choose(null, saved?.version ?? 0);
  await start();
  await images.generate({ manual: MANUAL, scenario: 'success' });
  expect((await settled(images)).draft.manual).toMatchObject(MANUAL);
  await choose({ providerId: provider.id, modelId: 'minimax:h3-image' }, version);
  const { draft, candidates } = await images.read();
  expect(draft.manual).toBeNull();
  expect(draft.auto?.description).toContain('造型：');
  // 当时用的还看得到。
  expect(candidates[0]).toMatchObject({ manual: true, avoid: MANUAL.avoid });
});
