import type {
  MachineStatus,
  Provider,
  VideoModelOption,
  VideoProviderTest,
} from '@green-fruit/shared';
import { afterAll, afterEach, beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest';
import { startH3Image } from '../../../test/support/h3-image.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { type Omni, startOmni, webPage } from '../../../test/support/vllm-omni.ts';
import { change, settingsClient } from './support.ts';

let omni: Omni;
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
beforeAll(async () => {
  omni = await startOmni();
});
afterAll(() => omni.stop());
beforeEach(async () => {
  omni.state.models = ['/models/MAGI-2'];
  omni.state.isGone = false;
  omni.requests.length = 0;
  // 没有放行名单，也没有主密钥。
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(() => studio.stop());

const provider = (changes: object = {}) => ({
  requestId: crypto.randomUUID(),
  name: '我的机器',
  protocol: 'self_hosted_magi',
  auth: 'none',
  baseUrl: omni.url,
  ...changes,
});
const add = (changes: object = {}) => me.post<Provider>('/api/providers', provider(changes));
const refuse = async (changes: object) => {
  const response = await me.send('POST', '/api/providers', { body: provider(changes) });
  return [response.statusCode, response.json().message];
};
const readModel = async () =>
  (await me.send('GET', '/api/video-models'))
    .json<VideoModelOption[]>()
    .find(({ id }) => id === 'self-hosted-magi-2');

test('没有填地址时不列出来，也不能选；填好就能选，不收钱，能取消，新作品的默认不变', async () => {
  expect(await readModel()).toBeUndefined();
  const { shot } = await me.newReadyShot();
  const early = await me.send('POST', `/api/segments/${shot.segment.id}/video-model`, {
    body: { videoModel: 'self-hosted-magi-2', replaces: null },
  });
  expect([early.statusCode, early.json().message]).toEqual([
    409,
    expect.stringContaining('填写地址'),
  ]);

  await add();
  expect(await readModel()).toMatchObject({
    available: true,
    simulated: false,
    free: true,
    canCancel: true,
    modes: [{ mode: 'realtime', priceNote: expect.stringContaining('不另外计费') }],
  });
  expect((await me.newWork()).videoModel).toBe('simulated:MiniMax-H3');
});

test.each(['http://127.0.0.1:8000', 'http://localhost:8000/v1/', 'http://[::1]:8000/v1/videos'])(
  '写明是本机的地址不用放行，用 http 也行：%s',
  async (baseUrl) => {
    expect((await add({ baseUrl })).baseUrl).toBe(new URL(baseUrl).origin);
  },
);

test.each([
  ['http://192.168.1.5:8000', 'MODEL_ALLOWED_HOSTS'],
  ['http://10.0.0.5:8000', 'MODEL_ALLOWED_HOSTS'],
  ['http://169.254.169.254', 'MODEL_ALLOWED_HOSTS'],
  ['http://127.0.0.2:8000', 'MODEL_ALLOWED_HOSTS'],
  ['http://magi.example.com:8000', 'https'],
  ['http://127.0.0.1.example.com', 'https'],
  ['https://192.168.1.5:8000', '本机、内网'],
])('别的地址照原来的规矩，不放松：%s', async (baseUrl, reason) => {
  expect(await refuse({ baseUrl })).toEqual([400, expect.stringContaining(reason)]);
});

test('本机的地址只对自部署的放开，语言模型仍然要放行', async () => {
  const text = { protocol: 'openai', auth: 'none', baseUrl: 'http://127.0.0.1:11434/v1' };
  expect(await refuse(text)).toEqual([400, expect.stringContaining('MODEL_ALLOWED_HOSTS')]);
});

test('只能有一个；要填地址；不能改成别的接口', async () => {
  expect(await refuse({ baseUrl: null })).toEqual([400, expect.stringContaining('接口地址')]);
  const saved = await add();
  expect(saved).toMatchObject({ key: null, auth: 'none' });
  expect((await refuse({ name: '另一台' }))[0]).toBe(409);
  const patch = (changes: object) =>
    me.send('PATCH', `/api/providers/${saved.id}`, { body: change(saved.version, changes) });
  const other = await patch({ protocol: 'sand_ai', auth: 'bearer', key: 'sk-sand-other-key-1' });
  expect([other.statusCode, other.json().message]).toEqual([
    400,
    expect.stringContaining('互相改'),
  ]);
  // 没有密钥，换端口不用重新填什么。
  const moved = await patch({ baseUrl: 'http://127.0.0.1:8001' });
  expect(moved.json()).toMatchObject({ baseUrl: 'http://127.0.0.1:8001', version: 2 });
});

test('H3：有自己的地址，两种权重一起列出来；提交之前就能看出机器上是另一种', async () => {
  const h3 = await startOmni({ serves: 'h3' });
  onTestFinished(() => h3.stop());
  const list = async () =>
    (await me.send('GET', '/api/video-models')).json<VideoModelOption[]>().map(({ id }) => id);
  await add();
  expect(await list()).not.toContain('self-hosted-h3');
  await add({ name: 'H3', protocol: 'self_hosted_h3', baseUrl: `${h3.url}/v1` });
  expect((await list()).slice(-3)).toEqual([
    ...['self-hosted-magi-2', 'self-hosted-fasth3', 'self-hosted-h3'],
  ]);
  const read = async (model: string) =>
    (await me.send('GET', `/api/video-models/self-hosted/status?model=${model}`)).json();
  expect(await read('self-hosted-fasth3')).toEqual({ problem: null, waits: false });
  expect(await read('self-hosted-h3')).toEqual({
    problem: expect.stringContaining('请改选“自部署 H3（草稿）”'),
    waits: false,
  });
  // 只问自己的那一台，另一台关着也不影响。
  h3.state.isGone = true;
  expect(await read('self-hosted-h3')).toMatchObject({ waits: true });
  expect(await read('self-hosted-magi-2')).toEqual({ problem: null, waits: false });
  expect((await read('magi-2')).message).toContain('不是自己部署的模型');
});

test('H3-Image：和做视频的各填各的地址；测试连接和机器状态都看自己的那一台', async () => {
  const image = await startH3Image();
  onTestFinished(() => image.stop());
  await add({ name: '视频', protocol: 'self_hosted_h3', baseUrl: 'http://127.0.0.1:9' });
  const own = { name: '图片', protocol: 'self_hosted_h3_image' };
  const saved = await add({ ...own, baseUrl: `${image.url}/v1/images/edits` });
  expect(saved.baseUrl).toBe(image.url);
  const run = async () =>
    (await me.send('POST', `/api/providers/${saved.id}/test`)).json<VideoProviderTest>();
  const status = async () =>
    (
      await me.send('GET', '/api/video-models/self-hosted/status?model=self-hosted:h3-image')
    ).json<MachineStatus>();
  expect(await run()).toMatchObject({ ok: true, message: '能连上，机器上有 H3-Image' });
  expect(await status()).toEqual({ problem: null, waits: false });
  image.state.models = ['MiniMaxAI/MiniMax-H3'];
  const wrong = expect.stringContaining('出图和出视频是两个服务');
  expect(await run()).toMatchObject({ ok: false, message: wrong });
  expect(await status()).toEqual({ problem: wrong, waits: false });
  image.state.models = ['/data/weights'];
  expect(await run()).toMatchObject({ ok: true, message: expect.stringContaining('看不出') });
  await image.turnOff();
  expect(await status()).toMatchObject({ waits: true });
  expect(image.count('edits')).toBe(0);
});

test('测试连接：分清连不上、不是 MAGI-2；不生成', async () => {
  const saved = await add();
  const run = async () =>
    (await me.send('POST', `/api/providers/${saved.id}/test`)).json<VideoProviderTest>();
  expect(await run()).toMatchObject({ ok: true, balanceCents: null });
  omni.state.models = ['Qwen/Qwen3-32B'];
  expect(await run()).toMatchObject({
    ok: false,
    message: expect.stringContaining('不是 MAGI-2'),
  });
  // 隧道的这一头还开着，机器已经没了。
  omni.state.isGone = true;
  expect(await run()).toMatchObject({
    ok: false,
    message: expect.stringContaining('“我的机器”没有开，或者隧道断了'),
  });
  omni.state.isGone = false;
  omni.next('health', () => ({ status: 503, body: {} }));
  expect(await run()).toMatchObject({
    ok: false,
    message: expect.stringContaining('可能正在启动'),
  });
  omni.next('health', () => ({ status: 401, body: {} }));
  expect(await run()).toMatchObject({ ok: false, message: expect.stringContaining('密钥不对') });
  const asked = omni.requests.map(({ endpoint }) => endpoint);
  expect(asked.every((endpoint) => endpoint === 'health' || endpoint === 'models')).toBe(true);
  const member = await studio.signedIn('member', 'member');
  expect((await member.send('POST', `/api/providers/${saved.id}/test`)).statusCode).toBe(403);
});

test('提交之前就能看出机器没有开；没有设置、停用了时不说', async () => {
  const read = async () =>
    (await me.send('GET', '/api/video-models/self-hosted/status')).json<MachineStatus>();
  const problem = async () => (await read()).problem;
  expect(await problem()).toBeNull();
  expect(omni.requests).toHaveLength(0);
  const saved = await add({ name: 'B200' });
  expect(await problem()).toBeNull();
  omni.state.isGone = true;
  expect(await problem()).toContain('“B200”没有开，或者隧道断了');
  omni.state.isGone = false;
  omni.next('health', () => ({ status: 503, body: {} }));
  expect(await read()).toEqual({
    problem: expect.stringContaining('可能正在启动'),
    waits: true,
  });
  // 等多久都一样的，不说等一会儿就好。
  for (const [override, reason] of [
    [() => ({ status: 401, body: {} }), '密钥不对'],
    [() => ({ status: 404, body: {} }), '没有这个接口'],
    [webPage(200), '返回的是网页'],
  ] as const) {
    omni.next('health', override);
    expect(await read()).toEqual({ problem: expect.stringContaining(reason), waits: false });
  }
  await me.send('POST', `/api/providers/${saved.id}/disable`);
  omni.state.isGone = true;
  expect(await problem()).toBeNull();
});
