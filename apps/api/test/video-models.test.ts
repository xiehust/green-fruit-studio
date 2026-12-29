import { transitions } from '@green-fruit/jobs';
import { findVideoModel, type VideoModel } from '@green-fruit/models';
import { checkVideoModel, modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import type {
  ModelSettings,
  Provider,
  SegmentPreview,
  VideoModelOption,
  VideoProviderTest,
  Work,
} from '@green-fruit/shared';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { type SandAi, startSandAi } from '../../../test/support/sand-ai.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { change, completeJobs, settingsClient } from './support.ts';

const KEY = 'sk-sand-very-secret-7f3a';
let fake: SandAi;
let studio: Studio;
let me: ReturnType<typeof settingsClient>;

beforeAll(async () => {
  fake = await startSandAi({ key: KEY });
});
afterAll(() => fake.stop());
beforeEach(async () => {
  fake.reset();
  const models = modelRuntimeFromEnv({ ...fake.env, SECRETS_KEY: 'ab'.repeat(32) });
  studio = await startStudio({ config: { models } });
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(() => studio.stop());

const provider = (changes: object = {}) => ({
  requestId: crypto.randomUUID(),
  name: 'Sand.ai',
  protocol: 'sand_ai',
  auth: 'bearer',
  key: KEY,
  ...changes,
});
const addProvider = () => me.post<Provider>('/api/providers', provider());
const readModels = async () =>
  (await me.send('GET', '/api/video-models')).json<VideoModelOption[]>();
const magi = async () => (await readModels()).find(({ id }) => id === 'magi-2');

test('没有密钥、停用、换了主密钥时不能选，写明原因；普通成员也能看', async () => {
  expect(await magi()).toMatchObject({
    available: false,
    problem: expect.stringContaining('没有密钥'),
    upscale: null,
    canCancel: false,
    modes: [
      { mode: 'batch', maxWaitHours: 72 },
      { mode: 'realtime', maxWaitHours: null },
    ],
  });
  const saved = await addProvider();
  expect(await magi()).toMatchObject({ available: true, problem: null });
  const member = await studio.signedIn('member', 'member');
  const seen = await member.send('GET', '/api/video-models');
  expect(seen.statusCode).toBe(200);
  expect(seen.body).not.toMatch(/7f3a/);

  await me.post(`/api/providers/${saved.id}/disable`);
  expect((await magi())?.problem).toContain('停用');
  await me.post(`/api/providers/${saved.id}/restore`);
  // 服务器换了接口地址，要重新填密钥，不自动发到新地址。
  const elsewhere = modelRuntimeFromEnv({ SECRETS_KEY: 'ab'.repeat(32) });
  const model = findVideoModel('magi-2') as VideoModel;
  expect(await checkVideoModel(studio.db, elsewhere, model)).toEqual({
    problem: expect.stringContaining('接口地址换过了'),
  });
  // 有人直接改了数据库里的地址：密钥不会发过去。
  await studio.db.updateTable('providers').set({ base_url: 'https://evil.example' }).execute();
  expect((await magi())?.available).toBe(false);
});

test('作品选默认模型和方式，生成段可以另选；不能用的、不认识的都选不了', async () => {
  const { work, shot } = await me.newReadyShot();
  expect(work).toMatchObject({ videoModel: 'simulated:MiniMax-H3', videoMode: 'batch' });
  const patchWork = async (changes: object) => {
    const { version } = (await me.send('GET', `/api/works/${work.id}`)).json<Work>();
    return me.send('PATCH', `/api/works/${work.id}`, { body: change(version, changes) });
  };
  const patchSegment = async (videoModel: string | null) => {
    const { videoModel: replaces } = (await me.readShot(shot.id)).segment;
    return me.send('POST', `/api/segments/${shot.segment.id}/video-model`, {
      body: { videoModel, replaces },
    });
  };
  for (const patch of [
    (id: string) => patchWork({ videoModel: id }),
    (id: string) => patchSegment(id),
  ]) {
    expect((await patch('magi-2')).statusCode).toBe(409);
    expect((await patch('nonsense')).statusCode).toBe(400);
  }
  expect((await patchWork({ videoMode: 'someday' })).statusCode).toBe(400);

  await addProvider();
  const saved = await patchWork({ videoModel: 'magi-2', videoMode: 'realtime' });
  expect(saved.json()).toMatchObject({ videoModel: 'magi-2', videoMode: 'realtime' });
  expect(await me.preview(shot)).toMatchObject({
    videoModel: 'magi-2',
    modelLabel: 'MAGI-2',
    quote: { mode: 'realtime', cents: 250, simulated: false },
    offers: [{ mode: 'realtime' }, { mode: 'batch', cents: 150 }],
  });
  await patchSegment('simulated:MiniMax-H3');
  expect((await me.readShot(shot.id)).segment.videoModel).toBe('simulated:MiniMax-H3');
  expect((await me.preview(shot)).videoModel).toBe('simulated:MiniMax-H3');
  await patchSegment(null);
  expect((await me.preview(shot)).videoModel).toBe('magi-2');
});

test('整个 studio 的默认：新作品照它来，已有的不变；写明了的以写明的为准', async () => {
  const settings = async () => (await me.send('GET', '/api/model-settings')).json<ModelSettings>();
  const setDefault = async (changes: object) => {
    const { version } = (await settings()).videoDefault;
    return me.send('PATCH', '/api/video-default', { body: change(version, changes) });
  };
  const newWork = (changes: object = {}) =>
    me.post<Work>('/api/works', {
      requestId: crypto.randomUUID(),
      name: '青果',
      aspectRatio: '9:16',
      styleType: 'anime',
      styleDescription: '',
      ...changes,
    });
  const videoOf = ({ videoModel, videoMode }: Work) => [videoModel, videoMode];

  const old = await newWork();
  expect(videoOf(old)).toEqual(['simulated:MiniMax-H3', 'batch']);
  // 和作品里一样，现在用不了的、不认识的都不能选。
  expect((await setDefault({ videoModel: 'magi-2' })).statusCode).toBe(409);
  expect((await setDefault({ videoModel: 'nonsense' })).statusCode).toBe(400);
  expect((await setDefault({})).statusCode).toBe(400);

  const saved = await addProvider();
  const set = await setDefault({ videoModel: 'magi-2', videoMode: 'realtime' });
  expect(set.json()).toMatchObject({ videoModel: 'magi-2', videoMode: 'realtime', version: 2 });
  // 看着旧的内容改，不会覆盖。
  const stale = await me.send('PATCH', '/api/video-default', {
    body: change(1, { videoMode: 'batch' }),
  });
  expect([stale.statusCode, stale.json().latest.videoMode]).toEqual([409, 'realtime']);

  // 普通成员新建的也一样。
  const member = settingsClient(await studio.signedIn('member', 'member'));
  const body = { ...(await newWork()), requestId: crypto.randomUUID() };
  expect(videoOf(body)).toEqual(['magi-2', 'realtime']);
  const { name, aspectRatio, styleType, styleDescription, requestId } = body;
  const theirs = await member.post<Work>('/api/works', {
    ...{ name, aspectRatio, styleType, styleDescription, requestId },
  });
  expect(videoOf(theirs)).toEqual(['magi-2', 'realtime']);
  expect(videoOf(await newWork({ videoModel: 'simulated:magi-2' }))).toEqual([
    'simulated:magi-2',
    'batch',
  ]);
  expect(videoOf((await me.send('GET', `/api/works/${old.id}`)).json())).toEqual(videoOf(old));
  expect((await settings()).works.find(({ id }) => id === old.id)).toEqual({
    id: old.id,
    name: '青果',
    videoModel: 'simulated:MiniMax-H3',
    videoMode: 'batch',
  });

  // 供应商停用之后仍然照默认的来，不悄悄换成模拟的。
  await me.post(`/api/providers/${saved.id}/disable`);
  expect(videoOf(await newWork())).toEqual(['magi-2', 'realtime']);
});

test('另选模型不影响正在写的站位；在别处换过时不覆盖，重复提交没有关系', async () => {
  const { shot } = await me.newReadyShot();
  const url = `/api/segments/${shot.segment.id}`;
  const pick = (videoModel: string | null, replaces: string | null) =>
    me.send('POST', `${url}/video-model`, { body: { videoModel, replaces } });
  expect((await pick('simulated:magi-2', null)).statusCode).toBe(200);
  expect((await pick('simulated:magi-2', null)).statusCode).toBe(200);
  const refused = await pick(null, 'simulated:MiniMax-H3');
  expect(refused.statusCode).toBe(409);
  expect(refused.json().latest.videoModel).toBe('simulated:magi-2');
  // 站位还是用打开页面时的版本保存。
  const saved = await me.send('PATCH', url, {
    body: change(shot.segment.version, { blocking: '阿栀在左' }),
  });
  expect(saved.json()).toMatchObject({ blocking: '阿栀在左', videoModel: 'simulated:magi-2' });
  const missing = await me.send('POST', `/api/segments/${crypto.randomUUID()}/video-model`, {
    body: { videoModel: null, replaces: null },
  });
  expect(missing.statusCode).toBe(404);
});

test('选好之后密钥没了：不能提交，旧报价也不行', async () => {
  const saved = await addProvider();
  const { work, shot } = await me.newReadyShot();
  const { version } = (await me.send('GET', `/api/works/${work.id}`)).json<Work>();
  await me.send('PATCH', `/api/works/${work.id}`, {
    body: change(version, { videoModel: 'magi-2' }),
  });
  const { quote } = await me.preview(shot);
  expect((await me.send('DELETE', `/api/providers/${saved.id}`)).statusCode).toBe(204);
  const after: SegmentPreview = await me.preview(shot);
  expect(after).toMatchObject({ quote: null, offers: [] });
  expect(after.problems.join()).toContain('没有密钥');
  // 仍然能看到会发什么。
  expect(after.request?.prompt).toContain('【分镜过程】');
  const response = await me.send('POST', `/api/segments/${shot.segment.id}/videos`, {
    body: { requestId: crypto.randomUUID(), fingerprint: quote?.fingerprint },
  });
  expect(response.statusCode).toBe(409);
  expect(response.json().message).toContain('没有密钥');
});

test('只剩批量在供应商那里等时，写明是在等，不用一直盯着', async () => {
  const { shot, work } = await me.newReadyShot();
  await me.post(`/api/segments/${shot.segment.id}/video-model`, {
    videoModel: 'simulated:magi-2',
    replaces: null,
  });
  const activity = async () => {
    const progress = await me.send('GET', `/api/episodes/${shot.episode.id}/progress`);
    const summary = await me.send('GET', `/api/works/${work.id}/summary`);
    return [progress.json().shots[0].active, summary.json().active];
  };
  expect(await activity()).toEqual([null, null]);
  const { id } = await me.submitVideo(shot);
  expect(await activity()).toEqual(['busy', 'busy']);
  await transitions.startSubmitting(studio.db, id);
  await transitions.saveProviderJobId(studio.db, id, '123');
  expect(await activity()).toEqual(['waiting', 'waiting']);
});

test('换模型不会让已有的候选过期', async () => {
  await addProvider();
  const { shot, location } = await me.newReadyShot();
  // 有两张其他角度时，H3 只带免费的 5 张，MAGI-2 全带上。
  for (const _ of [1, 2, 3]) await me.upload(location, 'other');
  await me.approve(await me.read(location));
  await me.submitVideo(shot);
  await completeJobs(studio);
  await me.post(`/api/segments/${shot.segment.id}/video-model`, {
    videoModel: 'magi-2',
    replaces: null,
  });
  // H3 本来就带不上的图，重新定稿时多了一张，不影响它生成的候选。
  await me.upload(location, 'other');
  await me.approve(await me.read(location));
  const { candidates } = await me.shotJobs(shot.id);
  expect(candidates).toMatchObject([{ modelLabel: '模拟 MiniMax H3', expired: false }]);
});

test('视频供应商：地址固定，只能有一个，不能加文字模型，不能和文字供应商互相改', async () => {
  const refused = async (body: object) =>
    (await me.send('POST', '/api/providers', { body })).statusCode;
  expect(await refused(provider({ baseUrl: 'https://evil.example' }))).toBe(400);
  expect(await refused(provider({ auth: 'none', key: undefined }))).toBe(400);
  expect(await refused(provider({ key: undefined }))).toBe(400);

  const input = provider();
  const saved = await me.post<Provider>('/api/providers', input);
  expect(saved).toMatchObject({ baseUrl: fake.baseUrl, key: { last4: '7f3a', usable: true } });
  // 同一次新建重试，返回同一个；另外再建一个会被拒绝。
  expect((await me.post<Provider>('/api/providers', input)).id).toBe(saved.id);
  const second = await me.send('POST', '/api/providers', { body: provider({ name: '另一个' }) });
  expect(second.statusCode).toBe(409);
  expect(second.json().message).toContain('换密钥');

  const model = { requestId: crypto.randomUUID(), name: 'magi-2' };
  const added = await me.send('POST', `/api/providers/${saved.id}/models`, { body: model });
  expect(added.statusCode).toBe(400);
  const patch = (changes: object) =>
    me.send('PATCH', `/api/providers/${saved.id}`, { body: change(saved.version, changes) });
  const text = await patch({ protocol: 'openai', baseUrl: 'https://a.example', key: KEY });
  expect([text.statusCode, text.json().message]).toEqual([400, expect.stringContaining('互相改')]);
  const renamed = await patch({ name: '三呆' });
  expect(renamed.json()).toMatchObject({ name: '三呆', baseUrl: fake.baseUrl });
  expect((await magi())?.available).toBe(true);
});

test('测试密钥只查余额，不建任务；普通成员不能用', async () => {
  const saved = await addProvider();
  const run = async () =>
    (await me.send('POST', `/api/providers/${saved.id}/test`)).json<VideoProviderTest>();
  expect(await run()).toEqual({ ok: true, message: expect.any(String), balanceCents: 11_050 });
  fake.state.key = 'sk-sand-changed';
  const wrong = await run();
  expect(wrong).toMatchObject({ ok: false, message: expect.stringContaining('密钥无效') });
  expect(fake.requests.map(({ endpoint }) => endpoint)).toEqual(['balance', 'balance']);
  expect(studio.logs.join('')).not.toMatch(/sk-sand|secret-in/);
  const member = await studio.signedIn('member', 'member');
  expect((await member.send('POST', `/api/providers/${saved.id}/test`)).statusCode).toBe(403);
});
