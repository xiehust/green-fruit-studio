import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDiskMediaStore, type MediaStore } from '@green-fruit/media';
import {
  createSandAiVendor,
  downloadProblem,
  modelRuntimeFromEnv,
  readSandAiBalance,
  type SandAiLimits,
} from '@green-fruit/models/sand-ai';
import type { VideoMode } from '@green-fruit/shared';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { makeImage } from '../../../test/support/images.ts';
import { type SandAi, sandAiError, startSandAi } from '../../../test/support/sand-ai.ts';
import {
  LinkExpiredError,
  type MaterialFile,
  NeedsPersonError,
  NeedsTopUpError,
  RateLimitedError,
  RejectedError,
  RetryLaterError,
} from '../src/index.ts';

const KEY = 'sk-sand-very-secret-7f3a';
const SECRETS = /sk-sand|secret-in|link-secret/;
const signal = new AbortController().signal;

let fake: SandAi;
let directory: string;
let media: MediaStore;
let files: MaterialFile[];
let cached: Map<string, string>;

beforeAll(async () => {
  fake = await startSandAi({ key: KEY });
  directory = await mkdtemp(join(tmpdir(), 'green-fruit-media-'));
  media = await createDiskMediaStore(directory);
  const image = { mediaId: crypto.randomUUID(), contentType: 'image/png' } as const;
  const audio = { mediaId: crypto.randomUUID(), contentType: 'audio/wav' } as const;
  await media.write(image.mediaId, await makeImage());
  await media.write(audio.mediaId, Buffer.from('RIFF'));
  files = [
    { role: 'reference_image', ...image },
    { role: 'reference_audio', ...audio, seconds: 5 },
  ];
});
afterAll(async () => {
  await fake.stop();
  await rm(directory, { recursive: true });
});
beforeEach(() => {
  fake.reset();
  cached = new Map();
});

function vendor({
  limits = {} as Partial<SandAiLimits>,
  env = {},
  key = KEY,
  mode = 'realtime' as VideoMode,
  model = 'magi-2',
} = {}) {
  return createSandAiVendor({
    runtime: modelRuntimeFromEnv({ ...fake.env, ...env }),
    model,
    key,
    account: 'account-1',
    mode,
    media,
    assets: {
      find: async (id) => cached.get(id) ?? null,
      save: async (id, assetId) => void cached.set(id, assetId),
      forget: async (ids) => {
        for (const id of ids) cached.delete(id);
      },
    },
    limits,
  });
}
const SUBMISSION = {
  jobId: 'job',
  prompt: '第 0 秒开始，她抬头。',
  durationSeconds: 5,
  aspectRatio: '9:16',
  scenario: 'success',
} as const;
const CONTEXT = { jobId: 'job', isClaimed: false, freshLink: false };
async function submit(options: Parameters<typeof vendor>[0] = {}) {
  const real = vendor(options);
  const uploads = (await real.upload?.(files, signal)) ?? [];
  return real.submit({ ...SUBMISSION, files, uploads });
}
const failureOf = async (work: Promise<unknown>): Promise<Error> => {
  const error = await work.then(
    () => new Error('没有失败'),
    (reason) => reason as Error,
  );
  // 供应商的原文、密钥和链接里的令牌都不能带出来，因为错误会写进数据库和日志。
  expect(`${error.message} ${error.stack} ${JSON.stringify(error.cause)}`).not.toMatch(SECRETS);
  return error;
};

test('先上传素材，再按官方的格式建任务；同一份素材只上传一次', async () => {
  const { providerJobId } = await submit();
  expect([...fake.assets.values()].map(({ name, type }) => [name, type])).toEqual([
    [`${files[0]?.mediaId}.png`, 'image/png'],
    [`${files[1]?.mediaId}.wav`, 'audio/wav'],
  ]);
  const [image, audio] = [...fake.assets.keys()];
  expect(fake.generations.get(providerJobId)?.body).toEqual({
    model: 'magi-2',
    parts: [
      { type: 'text', text: SUBMISSION.prompt },
      { type: 'reference_image', image: { assetId: image } },
      { type: 'reference_audio', audio: { assetId: audio } },
    ],
    duration: 5,
    aspectRatio: '9:16',
    resolution: '1080p',
    enhancePrompt: false,
    generateAudio: true,
    safetyIdentifier: 'job',
  });
  await submit();
  expect(fake.count('upload')).toBe(2);
  expect(fake.generations.size).toBe(2);
});

test('素材在供应商那边清掉了：忘掉旧编号，过一会儿重新上传', async () => {
  await submit();
  fake.assets.clear();
  expect(await failureOf(submit())).toBeInstanceOf(RetryLaterError);
  await submit();
  expect(fake.count('upload')).toBe(4);
});

test.each([
  [400, 'insufficient_credits', NeedsTopUpError, '余额不足'],
  [400, 'content_policy_violation', RejectedError, '审核不通过'],
  [400, 'invalid_parameter', RejectedError, '参数不对'],
  [401, 'invalid_api_key', RejectedError, '密钥无效'],
  [403, 'permission_denied', RejectedError, '没有开通'],
  [403, 'organization_banned', RejectedError, '停用'],
  [422, 'something_new', RejectedError, 'HTTP 422'],
  [429, 'rate_limit_exceeded', RetryLaterError, '限制了频率'],
  [408, '', null, 'HTTP 408'],
  [500, 'internal_error', null, '内部错误'],
  [502, '', null, 'HTTP 502'],
  [503, 'service_unavailable', null, '暂时不可用'],
])('建任务时回答 %d %s', async (status, code, kind, message) => {
  fake.next('create', ({ reply }) => reply(status, code ? sandAiError(code) : '<html>secret-in'));
  const error = await failureOf(submit());
  // 没有把握说“确定没有执行”的，都不能是这两种。
  expect(error instanceof RejectedError ? RejectedError : null).toBe(
    kind === RejectedError ? kind : null,
  );
  expect(error instanceof RetryLaterError ? RetryLaterError : null).toBe(
    kind === RetryLaterError || kind === NeedsTopUpError ? RetryLaterError : null,
  );
  expect(error.message).toContain(message);
  expect(fake.count('create')).toBe(1);
});

test('参数错误时指出是哪一项，不带内容', async () => {
  fake.next('create', ({ reply }) =>
    reply(400, sandAiError('invalid_parameter', { 'parts[2].audio': 'secret-in-details' })),
  );
  expect((await failureOf(submit())).message).toContain('parts[2]');
});

test('返回了错误，但其实已经建好任务：用错误里的编号接着查', async () => {
  fake.next('create', ({ reply, proceed }) => {
    const { body } = proceed() as { body: { id: string } };
    reply(502, sandAiError('internal_error', { generation_id: body.id }));
  });
  const { providerJobId } = await submit();
  expect([...fake.generations.keys()]).toEqual([providerJobId]);
});

test('等太久、断开、回答不完整时不知道结果；没有连上时确定没有提交', async () => {
  fake.next('create', ({ proceed }) => proceed());
  const slow = await failureOf(submit({ limits: { submitMs: 200 } }));
  expect(slow.message).toContain('超时');
  fake.next('create', ({ proceed, response }) => {
    proceed();
    response.destroy();
  });
  const broken = await failureOf(submit());
  expect(broken.message).toContain('断开');
  fake.next('create', ({ reply, proceed }) => {
    proceed();
    reply(202, '{"id"');
  });
  const empty = await failureOf(submit());
  expect(fake.generations.size).toBe(3);
  for (const error of [slow, broken, empty]) {
    expect(error).not.toBeInstanceOf(RejectedError);
    expect(error).not.toBeInstanceOf(RetryLaterError);
  }

  const gone = await startSandAi({ key: KEY });
  await gone.stop();
  const env = { SAND_AI_BASE_URL: gone.baseUrl, MODEL_ALLOWED_HOSTS: gone.host };
  const uploads = files.map(() => '1');
  const unreachable = await failureOf(vendor({ env }).submit({ ...SUBMISSION, files, uploads }));
  expect(unreachable).toBeInstanceOf(RetryLaterError);
});

test('接口要求跳转时不跟过去，密钥不会发到别处', async () => {
  fake.next('create', ({ response }) => {
    response.writeHead(307, { location: `${fake.baseUrl}/v1/balance` }).end();
  });
  // 请求已经发到了，有没有执行说不准。
  const error = await failureOf(submit());
  expect(error).not.toBeInstanceOf(RejectedError);
  expect(error).not.toBeInstanceOf(RetryLaterError);
  fake.next('upload', ({ response }) => {
    response.writeHead(307, { location: `${fake.baseUrl}/v1/balance` }).end();
  });
  cached.clear();
  // 上传时还没有建任务，所以确定没有提交。
  expect(await failureOf(submit())).toBeInstanceOf(RejectedError);
  expect(fake.count('balance')).toBe(0);
});

test('错误码和字段名里带着密钥时也不显示', async () => {
  for (const code of [`echo-${KEY}`, KEY]) {
    fake.next('create', ({ reply }) =>
      reply(400, { code, message: KEY, details: { [`duration ${KEY}`]: KEY, field: KEY } }),
    );
    const error = await failureOf(submit());
    expect(error.message).toBe('供应商返回了错误（HTTP 400，duration）');
  }
  const { providerJobId } = await submit();
  fake.next('query', ({ reply }) => reply(200, { status: 'failed', error: { code: 'sk_sand' } }));
  const failed = await vendor().query(providerJobId, signal, CONTEXT);
  expect(failed).toEqual({ status: 'failed', reason: expect.not.stringContaining('sk_sand') });
});

test('查询和提交被限流时能认出来', async () => {
  const limited: Parameters<SandAi['next']>[1] = ({ reply }) =>
    reply(429, sandAiError('rate_limit_exceeded'));
  fake.next('create', limited);
  expect(await failureOf(submit())).toBeInstanceOf(RateLimitedError);
  fake.next('query', limited);
  const query = vendor().query('123', signal, CONTEXT);
  expect(await failureOf(query)).toBeInstanceOf(RateLimitedError);
  fake.next('batchQuery', limited);
  expect(await failureOf(queryBatch('123'))).toBeInstanceOf(RateLimitedError);
});

test.each([
  [400, '00200', RejectedError],
  [400, '00003', RejectedError],
  [401, '00001', RejectedError],
  [413, '00204', RejectedError],
  [429, '00009', RetryLaterError],
  [500, '00006', RetryLaterError],
])('上传时回答 %d %s，都没有建任务', async (status, code, kind) => {
  fake.next('upload', ({ reply }) => reply(status, sandAiError(code)));
  expect(await failureOf(submit())).toBeInstanceOf(kind);
  expect(fake.count('create')).toBe(0);
});

test('查询：排队、生成中、成功；编号超过 2^53 也不变', async () => {
  const { providerJobId } = await submit();
  expect(Number.isSafeInteger(Number(providerJobId))).toBe(false);
  const query = () => vendor().query(providerJobId, signal, CONTEXT);
  expect(await query()).toEqual({ status: 'queued' });
  expect(await query()).toEqual({ status: 'running' });
  expect(await query()).toEqual({
    status: 'succeeded',
    resultUrl: expect.stringContaining(`/files/${providerJobId}-3.mp4`),
    usage: { seconds: 5, images: 0, videoSeconds: 0 },
  });
});

test('查询：失败的原因、取消、没有地址、没有用量、查不到', async () => {
  const { providerJobId } = await submit();
  const query = (id = providerJobId) => vendor().query(id, signal, CONTEXT);
  fake.state.progress = ['failed'];
  fake.state.failure = 'content_policy_violation';
  const failed = await query();
  expect(failed).toEqual({ status: 'failed', reason: expect.stringContaining('审核不通过') });
  expect(JSON.stringify(failed)).not.toMatch(SECRETS);
  fake.state.progress = ['canceled'];
  expect(await query()).toEqual({ status: 'cancelled' });
  fake.next('query', ({ reply }) =>
    reply(200, { status: 'succeeded', output: { videoUrl: null, duration: 5 } }),
  );
  expect(await query()).toMatchObject({ resultUrl: null, usage: { seconds: 5 } });
  fake.next('query', ({ reply }) => reply(200, { status: 'succeeded' }));
  expect(await query()).toMatchObject({ usage: { seconds: 0 } });
  fake.state.progress = ['something_new'];
  await failureOf(query());

  expect(await query('123')).toEqual({ status: 'not_found' });
  const before = fake.requests.length;
  // 人可能填错编号，不能让它改变请求的地址。
  for (const id of ['../balance', 'sim-1', '', '1?x=1']) {
    expect(await query(id)).toEqual({ status: 'not_found' });
  }
  expect(fake.requests).toHaveLength(before);
});

test.each([401, 429, 500, 503])('查询时回答 %d，只是这次没有查到', async (status) => {
  fake.next('query', ({ reply }) => reply(status, sandAiError('invalid_api_key')));
  const error = await failureOf(vendor().query('123', signal, CONTEXT));
  expect(error.message).toContain('密钥无效');
});

test('没有取消接口', async () => {
  await expect(vendor().cancel('123', signal)).rejects.toThrow(RejectedError);
  expect(fake.requests).toEqual([]);
});

async function finished() {
  const { providerJobId } = await submit();
  fake.state.progress = ['succeeded'];
  const status = await vendor().query(providerJobId, signal, CONTEXT);
  if (status.status !== 'succeeded' || !status.resultUrl) throw new Error('没有成功');
  return status.resultUrl;
}
const read = async (content: AsyncIterable<Uint8Array>) => {
  const chunks: Uint8Array[] = [];
  for await (const chunk of content) chunks.push(chunk);
  return Buffer.concat(chunks);
};

test('下载：给出文件大小，不把密钥发给下载地址', async () => {
  const url = await finished();
  const { content, bytes } = await vendor().download(url, signal);
  const file = await read(content);
  expect(file.equals(await fake.makeVideo(5))).toBe(true);
  expect(bytes).toBe(file.byteLength);
  expect(fake.requests.at(-1)).toMatchObject({ endpoint: 'download', authorization: undefined });
});

test.each([401, 403, 404, 410])('下载链接过期（%d）', async (status) => {
  const url = await finished();
  fake.next('download', ({ reply }) => reply(status, {}));
  expect(await failureOf(vendor().download(url, signal))).toBeInstanceOf(LinkExpiredError);
});

test('下载中途断开、卡住、跳转、返回网页都算失败', async () => {
  const url = await finished();
  const start = (response: import('node:http').ServerResponse) => {
    response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': 1000 });
    response.write(Buffer.alloc(100));
  };
  fake.next('download', ({ response }) => {
    start(response);
    setTimeout(() => response.destroy(), 30);
  });
  const broken = await vendor().download(url, signal);
  expect((await failureOf(read(broken.content))).message).toContain('断开');

  fake.next('download', ({ response }) => start(response));
  const stuck = await vendor({ limits: { downloadSilentMs: 200 } }).download(url, signal);
  expect((await failureOf(read(stuck.content))).message).toContain('太久没有收到新内容');

  fake.next('download', ({ response }) => {
    response.writeHead(302, { location: `${fake.baseUrl}/v1/balance` }).end();
  });
  expect((await failureOf(vendor().download(url, signal))).message).toContain('跳转');
  expect(fake.count('balance')).toBe(0);

  fake.next('download', ({ response }) => {
    response.writeHead(200, { 'content-type': 'text/html' }).end('<html>');
  });
  expect((await failureOf(vendor().download(url, signal))).message).toContain('网页');
});

test('下载地址不在允许的域名里，或者指向内网时，不下载，要人处理', async () => {
  const other = vendor({ env: { SAND_AI_DOWNLOAD_DOMAINS: '' } });
  const error = await failureOf(other.download(await finished(), signal));
  expect(error).toBeInstanceOf(NeedsPersonError);
  expect(error.message).toContain('SAND_AI_DOWNLOAD_DOMAINS');
  expect(fake.count('download')).toBe(0);

  // 域名是对的，但解析到内网。
  const runtime = modelRuntimeFromEnv({});
  const tricked = createSandAiVendor({
    model: 'magi-2',
    runtime: {
      ...runtime,
      resolve: (_host, _options, done) => done(null, [{ address: '169.254.169.254', family: 4 }]),
    },
    key: KEY,
    account: '',
    mode: 'realtime',
    media,
    assets: { find: async () => null, save: async () => {}, forget: async () => {} },
  });
  const blocked = await failureOf(tricked.download('https://cdn.sandai.cn/a.mp4', signal));
  expect(blocked).toBeInstanceOf(NeedsPersonError);
  expect(blocked.message).toContain('内网');
});

test.each([
  ['https://cdn.sandai.cn/a.mp4', true],
  ['https://sandai.cn/a.mp4', true],
  ['https://static.magi.world/a.mp4', true],
  ['https://files.example.com/a.mp4', true],
  ['http://cdn.sandai.cn/a.mp4', false],
  ['https://cdn.sandai.cn:8443/a.mp4', false],
  ['https://user:pw@cdn.sandai.cn/a.mp4', false],
  ['https://evilsandai.cn/a.mp4', false],
  ['https://sandai.cn.evil.com/a.mp4', false],
  ['https://127.0.0.1/a.mp4', false],
  ['file:///etc/passwd', false],
  ['不是地址', false],
])('能不能从 %s 下载：%s', (url, allowed) => {
  const runtime = modelRuntimeFromEnv({ SAND_AI_DOWNLOAD_DOMAINS: 'files.example.com' });
  expect(downloadProblem(url, runtime) === null).toBe(allowed);
});

test('服务器配置写错时拒绝启动', () => {
  expect(modelRuntimeFromEnv({}).sandAi.baseUrl).toBe('https://api.sandai.cn');
  for (const env of [
    { SAND_AI_BASE_URL: 'http://api.sandai.cn' },
    { SAND_AI_BASE_URL: 'https://api.sandai.cn/v1' },
    { SAND_AI_BASE_URL: 'nonsense' },
    { SAND_AI_DOWNLOAD_DOMAINS: 'cn' },
    { SAND_AI_DOWNLOAD_DOMAINS: 'https://files.example.com' },
    { SAND_AI_POLL_MS: '0' },
    { SAND_AI_BATCH_HOURS: '0' },
    { SAND_AI_BATCH_HOURS: '169' },
    { SAND_AI_BATCH_HOURS: '1.5' },
  ]) {
    expect(() => modelRuntimeFromEnv(env)).toThrow('SAND_AI_');
  }
});

test('查余额：换算成分；密钥不对时说明原因', async () => {
  const runtime = modelRuntimeFromEnv(fake.env);
  expect(await readSandAiBalance(runtime, KEY)).toEqual({ ok: true, cents: 11_050 });
  fake.next('balance', ({ reply }) => reply(200, { availableBalance: '1.005', currency: 'USD' }));
  expect(await readSandAiBalance(runtime, KEY)).toEqual({ ok: true, cents: null });
  const wrong = await readSandAiBalance(runtime, 'sk-sand-wrong');
  expect(wrong).toEqual({ ok: false, message: expect.stringContaining('密钥无效') });
});

// ---- MAGI-2.5 ----

const MODES = ['realtime', 'batch'] as const;
test.each(MODES)(
  'MAGI-2.5，%s：只有模型的编号不同；带着参考视频时，写明用了多少秒',
  async (mode) => {
    const options = { model: 'magi-2-5', mode };
    const real = vendor(options);
    expect(real.model).toBe('magi-2-5');
    const clip = { mediaId: crypto.randomUUID(), contentType: 'video/mp4', seconds: 5 };
    await media.write(clip.mediaId, Buffer.from('mp4'));
    const all: MaterialFile[] = [...files, { role: 'reference_video', ...clip }];
    const uploads = (await real.upload?.(all, signal)) ?? [];
    const { providerJobId } = await real.submit({ ...SUBMISSION, files: all, uploads });
    await vi.waitFor(async () => {
      expect(await real.query(providerJobId, signal, CONTEXT)).toMatchObject({
        status: 'succeeded',
        usage: { seconds: 5, images: 0, videoSeconds: 5 },
      });
    });
    const [made] = [...fake.generations.values()];
    expect(made?.body).toMatchObject({ model: 'magi-2-5', resolution: '1080p', duration: 5 });
  },
);

test.each(MODES)('MAGI-2.5，%s：说没有按参考视频收费时算 0 秒；没有这一项时不猜', async (mode) => {
  const options = { model: 'magi-2-5', mode };
  const usageWhen = async (inputVideoDuration: number | null | undefined) => {
    const { providerJobId } = await submit(options);
    const [endpoint, status] = mode === 'batch' ? ['batchResult', 'finished'] : ['query', ''];
    fake.state.batchProgress = ['finished'];
    fake.next(endpoint as 'query' | 'batchResult', ({ reply }) => {
      const usage = { details: { outputVideoDuration: 5, inputVideoDuration } };
      const output = { videoUrl: 'https://files.example.com/a.mp4', duration: 5 };
      const row = { custom_id: 'job', task_id: '1', status: 'succeeded', output, usage };
      reply(200, status ? `${JSON.stringify(row)}\n` : row);
    });
    const found = await vendor(options).query(providerJobId, signal, CONTEXT);
    return found.status === 'succeeded' ? found.usage : found;
  };
  expect(await usageWhen(5)).toEqual({ seconds: 5, images: 0, videoSeconds: 5 });
  expect(await usageWhen(null)).toEqual({ seconds: 5, images: 0, videoSeconds: 0 });
  expect(await usageWhen(undefined)).toEqual({ seconds: 5, images: 0 });
});

test('没有开通 MAGI-2.5：写明去哪里开通，不会再交；批量要等轮到它时才知道，算失败', async () => {
  fake.state.closedModels = ['magi-2-5'];
  const error = await failureOf(submit({ model: 'magi-2-5' }));
  expect(error).toBeInstanceOf(RejectedError);
  expect(error.message).toContain('还没有开通这个视频模型，请到 Sand.ai 开放平台的控制台开通');
  expect(fake.generations.size).toBe(0);

  const options = { model: 'magi-2-5', mode: 'batch' } as const;
  const { providerJobId } = await submit(options);
  await vi.waitFor(async () => {
    expect(await vendor(options).query(providerJobId, signal, CONTEXT)).toMatchObject({
      status: 'failed',
      reason: expect.stringContaining('还没有开通这个视频模型'),
    });
  });
});

// ---- 批量 ----

const batch = (options: Parameters<typeof vendor>[0] = {}) => vendor({ ...options, mode: 'batch' });
const submitBatch = (options: Parameters<typeof vendor>[0] = {}) =>
  submit({ ...options, mode: 'batch' });
const queryBatch = (id: string, context = {}) =>
  batch().query(id, signal, { ...CONTEXT, ...context });

test('批量：一个任务一批，用任务编号作键；给出最晚的时间', async () => {
  const { providerJobId, expiresAt } = await submitBatch({ env: { SAND_AI_BATCH_HOURS: '24' } });
  const [made] = [...fake.batches.values()];
  expect(made).toMatchObject({ id: providerJobId, key: 'job', customId: 'job', window: '24h' });
  expect(made?.body).toMatchObject({ model: 'magi-2', duration: 5, enhancePrompt: false });
  expect((expiresAt?.getTime() ?? 0) - Date.now()).toBeGreaterThan(23.9 * 3_600_000);
  // 同一个键再交，还是同一批。
  expect((await submitBatch()).providerJobId).toBe(providerJobId);
  expect(fake.batches.size).toBe(1);
  expect(batch()).toMatchObject({ account: 'account-1', repeatable: { forMs: 3_600_000 } });
  expect(vendor().repeatable).toBeUndefined();
});

test.each([
  [429, 'rate_limit_exceeded', RetryLaterError],
  [400, 'invalid_request', RejectedError],
  [401, 'invalid_api_key', RejectedError],
  [503, 'service_unavailable', null],
])('批量提交时回答 %d %s', async (status, code, kind) => {
  fake.next('batch', ({ reply }) => reply(status, sandAiError(code)));
  const error = await failureOf(submitBatch());
  expect(error instanceof RejectedError || error instanceof RetryLaterError).toBe(kind !== null);
  if (kind) expect(error).toBeInstanceOf(kind);
});

test('批量查询：排队、在跑、暂停、继续、先到一部分结果、结束', async () => {
  const { providerJobId } = await submitBatch();
  fake.state.batchProgress = ['pending', 'paused', 'running', 'partial'];
  expect(await queryBatch(providerJobId)).toEqual({
    status: 'queued',
    expiresAt: expect.any(Date),
  });
  const paused = await queryBatch(providerJobId);
  expect(paused).toEqual({
    status: 'paused',
    reason: expect.stringContaining('充值'),
    expiresAt: expect.any(Date),
  });
  expect(await queryBatch(providerJobId)).toMatchObject({ status: 'running' });
  // 批次还没有结束，自己那一行先好了，不用等。
  expect(await queryBatch(providerJobId)).toMatchObject({
    status: 'succeeded',
    usage: { seconds: 5, images: 0 },
  });
  expect(fake.count('query')).toBe(0);
});

test('批量结果只写了一半，或者还没有这一行：在跑时接着等，结束了算查询失败', async () => {
  const { providerJobId } = await submitBatch();
  fake.state.batchProgress = ['partial', 'finished', 'finished'];
  fake.next('batchResult', ({ response }) => response.end('{"custom_id":"job","status":"succ'));
  expect(await queryBatch(providerJobId)).toMatchObject({ status: 'queued' });
  fake.next('batchResult', ({ response }) => response.end(''));
  await failureOf(queryBatch(providerJobId));
  expect(await queryBatch(providerJobId)).toMatchObject({ status: 'succeeded' });
});

test('填错的编号是别的任务的批次，或者查不到', async () => {
  const { providerJobId } = await submitBatch();
  fake.state.batchProgress = ['finished'];
  expect(await queryBatch(providerJobId, { jobId: 'other' })).toEqual({
    status: 'not_found',
    reason: expect.stringContaining('另一个任务'),
  });
  expect(await queryBatch('123')).toEqual({ status: 'not_found' });
  expect(await queryBatch('../balance')).toEqual({ status: 'not_found' });
});

test.each([
  ['batch_expired', '改用实时'],
  ['content_policy_violation', '审核不通过'],
  ['invalid_reference_media', '参考素材不合要求'],
  ['generation_timeout', '处理超时'],
  ['generation_failed', '生成失败'],
  ['insufficient_credits', '余额不足'],
  ['asset_not_found', '重新提交'],
  ['image_unavailable', '参考图'],
  ['material_source_unresolved', '哪份参考素材'],
])('批量失败的原因 %s 有看得懂的说明', async (code, text) => {
  const { providerJobId } = await submitBatch();
  fake.state.batchProgress = ['failed'];
  fake.state.failure = code;
  const status = await queryBatch(providerJobId);
  expect(status).toMatchObject({ status: 'failed', reason: expect.stringContaining(text) });
  expect('staleUploads' in status).toBe(code === 'asset_not_found');
  expect(JSON.stringify(status)).not.toMatch(SECRETS);
});

test('供应商取消了批量任务，算取消', async () => {
  const { providerJobId } = await submitBatch();
  fake.state.batchProgress = ['failed'];
  fake.state.failure = 'generation_canceled';
  expect(await queryBatch(providerJobId)).toEqual({ status: 'cancelled' });
});

test('成片被下架：能查到时长就结算，查不到就不猜有没有扣费', async () => {
  const { providerJobId } = await submitBatch();
  fake.state.batchProgress = ['failed'];
  fake.state.failure = 'result_unavailable';
  expect(await queryBatch(providerJobId)).toMatchObject({ status: 'succeeded' });
  fake.next('query', ({ reply }) => reply(404, sandAiError('generation_not_found')));
  expect(await queryBatch(providerJobId)).toEqual({
    status: 'unavailable',
    reason: expect.stringContaining('不确定有没有扣费'),
  });
});

test('批量的链接过期后，用单个任务的编号换新的；换不到就用原来的', async () => {
  const { providerJobId } = await submitBatch();
  fake.state.batchProgress = ['finished'];
  const urlOf = async (context = {}) => {
    const status = await queryBatch(providerJobId, context);
    return status.status === 'succeeded' ? status.resultUrl : null;
  };
  expect(await urlOf()).toContain('-0.mp4');
  expect(await urlOf({ freshLink: true })).toContain('-1.mp4');
  fake.next('query', ({ reply }) => reply(404, sandAiError('generation_not_found')));
  expect(await urlOf({ freshLink: true })).toContain('-0.mp4');
  fake.state.linkExpiresAt = '2020-01-01T00:00:00Z';
  expect(await urlOf()).toContain('-2.mp4');
});

test('批量也能用单个任务的编号查，靠任务编号证明是同一个，不管现在是什么状态', async () => {
  const { providerJobId } = await submitBatch();
  fake.state.batchProgress = ['finished'];
  await queryBatch(providerJobId);
  const [task = ''] = [...fake.generations.keys()];
  const claimed = { isClaimed: true };
  expect(await queryBatch(task, claimed)).toMatchObject({ status: 'succeeded' });
  const other = { status: 'not_found', reason: expect.stringContaining('另一个视频') };
  expect(await queryBatch(task, { ...claimed, jobId: 'other' })).toEqual(other);
  for (const status of ['queued', 'processing', 'failed', 'canceled']) {
    fake.next('query', ({ reply }) => reply(200, { status, safetyIdentifier: 'other' }));
    expect(await queryBatch(task, claimed)).toEqual(other);
  }
  // 官方网页上生成的视频没有我们的编号，证明不了，不能取回来记账。
  fake.next('query', ({ reply }) => reply(200, { status: 'failed', safetyIdentifier: null }));
  expect(await queryBatch(task, claimed)).toEqual({
    status: 'not_found',
    reason: expect.stringContaining('证明不了'),
  });
  // 只是这一次没有查到，不能当成没有这个编号。
  fake.next('query', ({ reply }) => reply(503, sandAiError('service_unavailable')));
  await failureOf(queryBatch(task, claimed));
});

test('实时：人填的编号同样要证明；供应商自己给的编号没有写明时照样用', async () => {
  const { providerJobId } = await submit();
  const query = (context = {}) => vendor().query(providerJobId, signal, { ...CONTEXT, ...context });
  expect(await query({ jobId: 'other', isClaimed: true })).toMatchObject({ status: 'not_found' });
  // 标识对不上只说明接口和文档不一样，编号是供应商给的，已经付费的结果不能丢。只记一次日志。
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (const status of ['queued', 'processing']) {
    fake.next('query', ({ reply }) => reply(200, { status, safetyIdentifier: 'JOB' }));
    expect((await query({ jobId: 'changed' })).status).not.toBe('not_found');
  }
  expect(warn).toHaveBeenCalledTimes(1);
  expect(String(warn.mock.calls[0])).not.toContain('JOB');
  warn.mockRestore();
  const silent: Parameters<SandAi['next']>[1] = ({ reply }) => reply(200, { status: 'processing' });
  fake.next('query', silent);
  expect(await query()).toEqual({ status: 'running' });
  fake.next('query', silent);
  expect(await query({ isClaimed: true })).toMatchObject({ status: 'not_found' });
});
