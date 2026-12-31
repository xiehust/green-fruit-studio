import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFfmpeg } from '@green-fruit/media';

export interface CreateBody {
  model: string;
  parts: ({ type: string; text?: string } & Record<string, { assetId?: string } | string>)[];
  duration: number;
  aspectRatio: string;
  resolution: string;
  enhancePrompt: boolean;
  generateAudio: boolean;
  watermark?: boolean;
  safetyIdentifier?: string;
}
export interface FakeAsset {
  id: string;
  name: string;
  type: string;
  bytes: Buffer;
}
export interface FakeGeneration {
  id: string;
  body: CreateBody;
  /** 已经被查询过几次。 */
  queries: number;
  downloads: number;
  /** 批量里的任务，跟着批次走，不看 progress。 */
  inBatch?: boolean;
}
export interface FakeBatch {
  id: string;
  key: string;
  window: string;
  customId: string;
  body: CreateBody;
  queries: number;
  expiresAt: string;
  /** 开始处理之后才建任务，所以参数和素材的错误也在那时才知道。 */
  started: { status: number; body: unknown } | null;
}
/** 批次走到哪一步。partial：还在处理，但我们这一行的结果已经能读了。 */
export type BatchStep =
  'pending' | 'running' | 'paused' | 'partial' | 'finished' | 'failed' | 'expired';
/** broken：查询时说密钥不对。poor：实时的建任务时说余额不足。 */
export type FakeStep = BatchStep | 'broken' | 'poor';
/** 批次停在这一步时，实时的停在哪个状态。 */
const WAITING: Partial<Record<string, string>> = { pending: 'queued', running: 'processing' };
type Endpoint =
  'upload' | 'create' | 'query' | 'balance' | 'download' | 'batch' | 'batchQuery' | 'batchResult';
type Reply = (status: number, body: unknown) => void;
/** 换掉一次回答。proceed 按平常的规则处理，返回它本来会回答的内容。 */
type Override = (call: {
  request: IncomingMessage;
  response: ServerResponse;
  reply: Reply;
  proceed: () => { status: number; body: unknown };
}) => unknown;

/** 官方格式的错误。message 故意带上请求内容，真实的供应商也可能这样。 */
export const sandAiError = (code: string, details: object = { note: 'secret-in-details' }) => ({
  code,
  message: `secret-in-message ${code}`,
  details,
});

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  wav: 'audio/wav',
  mp4: 'video/mp4',
};
/** 每个模型最多带几份素材。 */
const MODELS: Record<string, { image: number; video: number; audio: number; all: number }> = {
  'magi-2': { image: 10, video: 5, audio: 5, all: 20 },
  'magi-2-5': { image: 50, video: 10, audio: 10, all: 70 },
};
const RATIOS = ['16:9', '9:16'];
const SETTINGS = [
  'model',
  'parts',
  'duration',
  'aspectRatio',
  'resolution',
  'enhancePrompt',
  'generateAudio',
  'safetyIdentifier',
];

/**
 * 假的 Sand.ai 开放平台，按 docs/research/magi-2-api.md 里的官方文档写，只监听本机。
 * 和真的一样：编号是很大的整数，素材编号是数字、任务编号是字符串，不认识的参数会被拒绝。
 */
export async function startSandAi({
  key,
  port: wantedPort = 0,
  control = false,
}: {
  key: string;
  port?: number;
  /** 接受 POST /control/step，让别的进程里的测试决定批次走到哪一步。 */
  control?: boolean;
}) {
  const assets = new Map<string, FakeAsset>();
  const generations = new Map<string, FakeGeneration>();
  const batches = new Map<string, FakeBatch>();
  const requests: { endpoint: Endpoint; authorization: string | undefined; url: string }[] = [];
  const overrides = new Map<Endpoint, Override[]>();
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-sand-ai-'));
  const videos = new Map<number, Promise<Buffer>>();
  // 超过 2^53，用普通的数字读会变成别的编号。
  let last = 9_007_199_254_740_993n;
  const nextId = () => {
    last += 2n;
    return String(last);
  };
  const state = {
    key,
    /** 依次返回的状态，最后一个一直重复。 */
    progress: ['queued', 'processing', 'succeeded'] as string[],
    /** 失败时的错误码。 */
    failure: 'generation_failed',
    /** 批次依次走到哪一步，最后一个一直重复。 */
    batchProgress: ['pending', 'running', 'finished'] as BatchStep[],
    /** 结果清单里的链接什么时候过期。 */
    linkExpiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    /** 结果里写的时长。undefined 表示和请求的一样，null 表示没有给。 */
    outputDuration: undefined as number | null | undefined,
    /** 账户还没有开通的模型。 */
    closedModels: [] as string[],
    /** MAGI-2.5 的参考视频收不收费。 */
    chargesVideo: true,
  };

  const makeVideo = (duration: number) => {
    const made = videos.get(duration);
    if (made) return made;
    const path = join(directory, `${duration}.mp4`);
    const making = runFfmpeg(
      [
        ...['-f', 'lavfi', '-i', `color=c=teal:s=192x108:r=24:d=${duration}`],
        ...['-f', 'lavfi', '-i', `sine=frequency=300:sample_rate=48000:duration=${duration}`],
        ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'],
      ],
      path,
    ).then(() => readFile(path));
    videos.set(duration, making);
    return making;
  };

  /** 计费用量。只有按参考视频收费的模型才写它的秒数。 */
  const usageOf = ({ model, parts, duration }: CreateBody) => {
    const count = (type: string) => parts.filter((part) => part.type === type).length;
    const videos = count('reference_video');
    const isCharged = videos === 0 || (model === 'magi-2-5' && state.chargesVideo);
    return {
      details: {
        inputImageCount: count('reference_image'),
        inputVideoCount: videos,
        // 我们只发白模，和视频等长。
        inputVideoDuration: isCharged ? videos * duration : null,
        outputVideoDuration: duration,
      },
    };
  };

  function create(body: CreateBody): { status: number; body: unknown } {
    const invalid = (field: string) => ({
      status: 400,
      body: sandAiError('invalid_parameter', { [field]: 'secret-in-details' }),
    });
    const unknown = Object.keys(body).find((field) => !SETTINGS.includes(field));
    if (unknown) return invalid(unknown);
    const limits = MODELS[body.model];
    if (!limits) return { status: 400, body: sandAiError('model_not_supported') };
    if (state.closedModels.includes(body.model)) {
      return { status: 403, body: sandAiError('permission_denied') };
    }
    const countOf = (kind: string) =>
      body.parts.filter(({ type }) => type === `reference_${kind}`).length;
    const isTooMany = (['image', 'video', 'audio'] as const).some(
      (kind) => countOf(kind) > limits[kind],
    );
    if (isTooMany || body.parts.length - 1 > limits.all) return invalid('parts');
    if (!Number.isInteger(body.duration) || body.duration < 4 || body.duration > 30) {
      return invalid('duration');
    }
    if (!RATIOS.includes(body.aspectRatio)) return invalid('aspectRatio');
    if (body.resolution !== '1080p') return invalid('resolution');
    const { safetyIdentifier = null } = body;
    if (safetyIdentifier !== null && !/^[\x21-\x7e]{1,64}$/.test(safetyIdentifier)) {
      return invalid('safetyIdentifier');
    }
    const texts = body.parts.filter((part) => part.type === 'text');
    if (texts.length !== 1 || !texts[0]?.text) return invalid('parts');
    for (const [index, part] of body.parts.entries()) {
      if (part.type === 'text') continue;
      const kind = part.type.replace('reference_', '');
      const id = (part[kind] as { assetId?: string } | undefined)?.assetId;
      if (typeof id !== 'string') return invalid(`parts[${index}]`);
      const asset = assets.get(id);
      if (!asset) return { status: 404, body: sandAiError('asset_not_found') };
      if (!asset.type.startsWith(`${kind}/`)) return invalid(`parts[${index}]`);
    }
    const id = nextId();
    generations.set(id, { id, body, queries: 0, downloads: 0 });
    return { status: 202, body: { id } };
  }

  function query(id: string): { status: number; body: unknown } {
    const generation = generations.get(id);
    if (!generation) return { status: 404, body: sandAiError('generation_not_found') };
    const { duration } = generation.body;
    const progress = state.progress[Math.min(generation.queries, state.progress.length - 1)];
    const status = generation.inBatch
      ? 'succeeded'
      : (WAITING[scriptOf(generation.body) ?? ''] ?? progress);
    generation.queries += 1;
    return {
      status: 200,
      body: {
        id,
        status,
        // 不管什么状态都原样返回，没有传过时为 null。
        safetyIdentifier: generation.body.safetyIdentifier ?? null,
        ...(status === 'failed' ? { error: sandAiError(state.failure) } : {}),
        ...(status === 'succeeded'
          ? {
              output: {
                // 每次查询都给新的链接。
                videoUrl: `${baseUrl}/files/${id}-${generation.queries}.mp4?token=link-secret`,
                urlExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
                duration: state.outputDuration === undefined ? duration : state.outputDuration,
                width: 1920,
                height: 1080,
                mediaDuration: duration + 0.04,
              },
              usage: usageOf(generation.body),
            }
          : {}),
      },
    };
  }

  /** 提示词里有这几个字的批次，按另外的步骤走，实时的在等着的那两步也停住。端到端测试同时跑很多条，用它互不影响。 */
  const scripts = new Map<string, FakeStep>();
  const promptOf = (body: CreateBody) => body.parts.find((part) => part.text)?.text ?? '';
  const scriptOf = (body: CreateBody) =>
    [...scripts].find(([words]) => promptOf(body).includes(words))?.[1];
  const stepOf = ({ queries, body }: FakeBatch) => {
    const found = scriptOf(body);
    if (found && found !== 'broken' && found !== 'poor') return found;
    return state.batchProgress[Math.min(queries, state.batchProgress.length) - 1] ?? 'pending';
  };

  /** 先读完内容，返回的函数才真的建。没有调用它，就是没有收到。 */
  async function createBatch(
    request: IncomingMessage,
  ): Promise<() => { status: number; body: unknown }> {
    const headers = { 'content-type': request.headers['content-type'] ?? '' };
    const form = await new Response(request as never, { headers }).formData();
    const key = String(request.headers['idempotency-key'] ?? '');
    const invalid = () => ({ status: 400, body: sandAiError('invalid_request') });
    if (!/^[\w.-]{1,128}$/.test(key)) return invalid;
    const file = form.get('file');
    const window = String(form.get('completionWindow'));
    if (![...form.keys()].every((name) => ['file', 'completionWindow'].includes(name))) {
      return invalid;
    }
    if (!(file instanceof File) || !/^\d{1,3}h$/.test(window)) return invalid;
    const lines = (await file.text()).split('\n').filter(Boolean);
    const row = JSON.parse(lines[0] ?? '{}') as { custom_id: string; body: CreateBody };
    if (lines.length !== 1 || Object.keys(row).join() !== 'custom_id,body') return invalid;
    return () => {
      // 同一个键返回原来那一批，不管这次的内容是什么。
      const same = [...batches.values()].find((batch) => batch.key === key);
      const id = same?.id ?? nextId();
      const { custom_id: customId, body } = row;
      const expiresAt = new Date(Date.now() + Number.parseInt(window, 10) * 3_600_000);
      const batch = same ?? {
        ...{ id, key, window, customId, body, queries: 0, started: null },
        expiresAt: expiresAt.toISOString(),
      };
      batches.set(id, batch);
      return {
        status: 202,
        body: {
          id,
          status: 'running',
          totalCount: 1,
          completionWindow: batch.window,
          createdAt: new Date().toISOString(),
          expiresAt: batch.expiresAt,
        },
      };
    };
  }

  function queryBatch(id: string): { status: number; body: unknown } {
    const batch = batches.get(id);
    if (!batch) return { status: 404, body: sandAiError('batch_not_found') };
    batch.queries += 1;
    if (
      [...scripts].some(([words, to]) => to === 'broken' && promptOf(batch.body).includes(words))
    ) {
      return { status: 401, body: sandAiError('invalid_api_key') };
    }
    const step = stepOf(batch);
    if (!['pending', 'paused'].includes(step) && !batch.started) {
      batch.started = create(batch.body);
      const made = generations.get((batch.started.body as { id: string }).id);
      if (made) made.inBatch = true;
    }
    const isFinished = ['finished', 'failed', 'expired'].includes(step);
    const completed = isFinished || step === 'partial' ? 1 : 0;
    const running = step === 'running' ? 1 : 0;
    return {
      status: 200,
      body: {
        id,
        status: isFinished ? 'finished' : 'running',
        expiresAt: batch.expiresAt,
        pause:
          step === 'paused'
            ? { reason: 'insufficient_credits', pausedAt: new Date().toISOString() }
            : null,
        progress: { total: 1, completed, running, pending: 1 - completed - running },
      },
    };
  }

  /** 结果清单，一行一个 JSON。 */
  function batchResult(id: string): { status: number; body: unknown } {
    const batch = batches.get(id);
    if (!batch) return { status: 404, body: sandAiError('batch_not_found') };
    const step = stepOf(batch);
    if (!['partial', 'finished', 'failed', 'expired'].includes(step))
      return { status: 200, body: '' };
    const made = batch.started?.body as { id?: string; code?: string } | undefined;
    const code =
      step === 'failed' ? state.failure : step === 'expired' ? 'batch_expired' : made?.code;
    const row = {
      custom_id: batch.customId,
      task_id: made?.id ?? null,
      status: code ? 'failed' : 'succeeded',
      output: code
        ? null
        : {
            videoUrl: `${baseUrl}/files/${made?.id}-0.mp4?token=link-secret`,
            urlExpiresAt: state.linkExpiresAt,
            duration:
              state.outputDuration === undefined ? batch.body.duration : state.outputDuration,
          },
      ...(code ? {} : { usage: usageOf(batch.body) }),
      error: code ? sandAiError(code) : null,
    };
    return { status: 200, body: `${JSON.stringify(row)}\n` };
  }

  async function upload(request: IncomingMessage): Promise<{ status: number; body: unknown }> {
    const headers = { 'content-type': request.headers['content-type'] ?? '' };
    const form = await new Response(request as never, { headers }).formData();
    const file = form.get('file');
    if (!(file instanceof File)) return { status: 400, body: sandAiError('00201') };
    const type = MIME[file.name.split('.').at(-1) ?? ''];
    if (!type || type !== file.type) return { status: 400, body: sandAiError('00200') };
    const id = nextId();
    assets.set(id, { id, name: file.name, type, bytes: Buffer.from(await file.arrayBuffer()) });
    // 素材编号是数字，不能用 JSON.stringify 写，会丢掉末几位。
    return { status: 200, body: `{"id": ${id}}` };
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', baseUrl);
    if (control && url.pathname === '/control/step') {
      const { words, step } = JSON.parse(await new Response(request as never).text());
      scripts.set(words, step);
      response.writeHead(204).end();
      return;
    }
    const [, version, resource, id, part] = url.pathname.split('/');
    const endpoint = (
      {
        'POST /v1/assets': 'upload',
        'POST /v2/generations': 'create',
        'GET /v2/generations': 'query',
        'GET /v1/balance': 'balance',
        'POST /v2/batches': 'batch',
        'GET /v2/batches': part === 'result' ? 'batchResult' : 'batchQuery',
        'GET /files': 'download',
      } as Record<string, Endpoint>
    )[
      version === 'files' ? `${request.method} /files` : `${request.method} /${version}/${resource}`
    ];
    const reply: Reply = (status, body) => {
      if (response.destroyed) return;
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (!endpoint) return reply(404, sandAiError('invalid_request'));
    const { authorization } = request.headers;
    requests.push({ endpoint, authorization, url: url.pathname });
    // 下载链接不用密钥，也不该收到密钥。
    if (endpoint === 'download') {
      const generation = generations.get(resource?.split('-')[0] ?? '');
      if (!generation) return reply(404, {});
      generation.downloads += 1;
      const content = await makeVideo(generation.body.duration);
      const proceed = () => {
        response.writeHead(200, {
          'content-type': 'video/mp4',
          'content-length': content.byteLength,
        });
        response.end(content);
        return { status: 200, body: content };
      };
      const override = overrides.get(endpoint)?.shift();
      return override ? override({ request, response, reply, proceed }) : proceed();
    }
    if (authorization !== `Bearer ${state.key}`) return reply(401, sandAiError('invalid_api_key'));

    const text = endpoint === 'create' ? await new Response(request as never).text() : '';
    const uploaded = endpoint === 'upload' ? await upload(request) : null;
    const buildBatch = endpoint === 'batch' ? await createBatch(request) : null;
    const proceed = () => {
      if (uploaded) return uploaded;
      if (buildBatch) return buildBatch();
      if (endpoint === 'create') {
        const body = JSON.parse(text) as CreateBody;
        const isPoor = [...scripts].some(
          ([words, step]) => step === 'poor' && promptOf(body).includes(words),
        );
        if (isPoor) return { status: 400, body: sandAiError('insufficient_credits') };
        return create(body);
      }
      if (endpoint === 'query') return query(id ?? '');
      if (endpoint === 'batchQuery') return queryBatch(id ?? '');
      if (endpoint === 'batchResult') return batchResult(id ?? '');
      return { status: 200, body: { availableBalance: '110.50', currency: 'CNY' } };
    };
    const override = overrides.get(endpoint)?.shift();
    if (override) return override({ request, response, reply, proceed });
    const { status, body } = proceed();
    reply(status, body);
  }

  const server = createServer((request, response) => {
    Promise.resolve(handle(request, response)).catch(() => response.destroy());
  });
  server.listen(wantedPort, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    host: `127.0.0.1:${port}`,
    assets,
    generations,
    batches,
    scripts,
    requests,
    state,
    makeVideo,
    count: (endpoint: Endpoint) => requests.filter((one) => one.endpoint === endpoint).length,
    /** 接下来的几次按 override 回答，之后恢复平常的规则。 */
    next(endpoint: Endpoint, override: Override, times = 1) {
      const list = overrides.get(endpoint) ?? [];
      overrides.set(endpoint, [...list, ...Array.from({ length: times }, () => override)]);
    },
    /** 不再换掉回答，恢复平常的规则。 */
    recover: () => overrides.clear(),
    /** 接口服务和后台任务进程要用的环境变量。 */
    env: {
      SAND_AI_BASE_URL: baseUrl,
      SAND_AI_DOWNLOAD_DOMAINS: '127.0.0.1',
      SAND_AI_POLL_MS: '60',
      MODEL_ALLOWED_HOSTS: `127.0.0.1:${port}`,
    },
    reset() {
      assets.clear();
      generations.clear();
      batches.clear();
      scripts.clear();
      requests.length = 0;
      overrides.clear();
      Object.assign(state, {
        key,
        progress: ['queued', 'processing', 'succeeded'],
        failure: 'generation_failed',
        batchProgress: ['pending', 'running', 'finished'],
        outputDuration: undefined,
        closedModels: [],
        chargesVideo: true,
        linkExpiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      });
    },
    async stop() {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
      await rm(directory, { recursive: true, force: true });
    },
  };
}
export type SandAi = Awaited<ReturnType<typeof startSandAi>>;
