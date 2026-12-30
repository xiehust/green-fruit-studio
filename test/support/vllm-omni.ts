import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFfmpeg } from '@green-fruit/media';

/** 收到的一次请求。文件按先后放，名字和类型都照收到的。 */
export interface OmniRequest {
  prompt: string;
  seconds: number;
  size: string;
  fps: string;
  steps: string;
  seed: string | null;
  extra: { first_frame?: number | false; reference_groups?: Record<string, number>[] };
  references: { name: string; type: string; bytes: Buffer }[];
  sourceAudio: Buffer | null;
  audioMask: unknown;
}
export type OmniStatus = 'queued' | 'in_progress' | 'completed' | 'failed';
export interface OmniJob {
  id: string;
  request: OmniRequest;
  status: OmniStatus;
}
type Endpoint = 'health' | 'models' | 'create' | 'query' | 'content' | 'delete';
type Reply = { status: number; body: unknown };
type Override = (tools: { response: ServerResponse; proceed: () => Reply }) => Reply | null;

const detail = (text: string) => ({ detail: `secret-in-message ${text}` });
const invalid = (text: string): Reply => ({ status: 400, body: detail(text) });
const kindOf = (type: string) => type.split('/')[0] as 'image' | 'audio' | 'video';

/** 中间的一层替机器回答的网页，例如登录页。 */
export const webPage =
  (status: number): Override =>
  ({ response }) => {
    response.writeHead(status, { 'content-type': 'text/html' });
    response.end('<html>secret-in-page</html>');
    return null;
  };

/**
 * 假的 vLLM-Omni，照它的文档和源码写，只监听本机。和真的一样：没有密钥，一次只做一条，别的排队；没有做完时下载是
 * 404 加 JSON；重新启动之后以前的编号都查不到；成片比请求的长两帧。
 */
export async function startOmni({ port: wanted = 0 }: { port?: number } = {}) {
  const jobs = new Map<string, OmniJob>();
  const requests: { endpoint: Endpoint; authorization: string | undefined }[] = [];
  const overrides = new Map<Endpoint, Override[]>();
  const broken = new Map<Endpoint, Override>();
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-omni-'));
  const state = {
    models: ['/models/MAGI-2'],
    /** 做一条要多久。null 表示一直做不完。 */
    runMs: 50 as number | null,
    /** 做到的时候怎么样。 */
    outcome: 'completed' as 'completed' | 'failed',
    failure: 'secret-in-message: MAGI-2 failed at /models/secret-path',
    /** 隧道的这一头还开着，但机器已经没了：能连上，没有回答。 */
    isGone: false,
    /** 锁住的录音在成片里整体推迟多久。真的也会这样。 */
    delayMs: 0,
    /** 不用收到的录音，成片里放这一段 WAV，例如模型自己重新念的。 */
    replaceSound: null as Buffer | null,
  };
  let running: OmniJob | null = null;
  let last = 0;

  /** 正在做的做完了，就轮到最早排队的那一条。 */
  function runNext() {
    if (running) return;
    const next = [...jobs.values()].find((job) => job.status === 'queued');
    if (!next) return;
    running = next;
    next.status = 'in_progress';
    if (state.runMs === null) return;
    setTimeout(() => finish(next), state.runMs).unref();
  }
  function finish(job: OmniJob) {
    if (running !== job) return;
    job.status = state.outcome;
    running = null;
    runNext();
  }

  async function parse(request: IncomingMessage): Promise<OmniRequest | Reply> {
    const headers = { 'content-type': request.headers['content-type'] ?? '' };
    const form = await new Response(request as never, { headers }).formData();
    const known = [
      ...['prompt', 'seconds', 'size', 'fps', 'seed', 'num_inference_steps', 'extra_params'],
      ...['input_references', 'source_audio', 'audio_noise_mask', 'model'],
    ];
    const unknown = [...form.keys()].find((name) => !known.includes(name));
    if (unknown) return invalid(unknown);
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === 'string' ? value : null;
    };
    const file = (name: string) => {
      const value = form.get(name);
      return value instanceof File ? value : null;
    };
    const prompt = text('prompt');
    const seconds = text('seconds') ?? '4';
    if (!prompt) return invalid('prompt');
    if (!/^[1-9]\d*$/.test(seconds)) return { status: 422, body: detail('seconds') };
    if (!['1280x720', '720x1280'].includes(text('size') ?? '')) return invalid('size');
    if (!['25', '12.5'].includes(text('fps') ?? '')) return invalid('fps');

    const references = await Promise.all(
      form.getAll('input_references').map(async (value) => {
        const own = value as File;
        return { name: own.name, type: own.type, bytes: Buffer.from(await own.arrayBuffer()) };
      }),
    );
    if (references.length > 12) return invalid('files');
    const extra = JSON.parse(text('extra_params') ?? '{}') as OmniRequest['extra'];
    // 每一份素材都要刚好用一次，编号按种类各数各的。
    const used = (extra.reference_groups ?? []).map((group) => JSON.stringify(group)).sort();
    const counts = { image: 0, audio: 0, video: 0 };
    const uploaded = references.map(({ type }) => {
      const kind = kindOf(type);
      counts[kind] += 1;
      return JSON.stringify({ [kind]: counts[kind] - 1 });
    });
    if (used.join() !== uploaded.sort().join()) return invalid('reference_groups');
    const source = file('source_audio');
    const mask = file('audio_noise_mask');
    if ((source === null) !== (mask === null)) return invalid('audio_noise_mask');
    return {
      ...{ prompt, seconds: Number(seconds), size: text('size') ?? '', fps: text('fps') ?? '' },
      steps: text('num_inference_steps') ?? '',
      seed: text('seed'),
      extra,
      references,
      sourceAudio: source && Buffer.from(await source.arrayBuffer()),
      audioMask: mask && JSON.parse(await mask.text()),
    };
  }

  /** 锁住的录音原样留在成片里。成片比请求的长两帧。 */
  async function makeVideo({ id, request }: OmniJob): Promise<Buffer> {
    // 同一个可能下载几次，各写各的。
    const output = join(directory, `${id}-${crypto.randomUUID()}.mp4`);
    const length = String(request.seconds + 0.08);
    const small = request.size === '720x1280' ? '180x320' : '320x180';
    const sound = join(directory, `${id}.wav`);
    const spoken = state.replaceSound ?? request.sourceAudio;
    if (spoken) await writeFile(sound, spoken);
    await runFfmpeg(
      [
        // 画面只有真的四分之一大，不用等它编码。
        ...['-f', 'lavfi', '-i', `color=c=teal:s=${small}:r=25:d=${length}`],
        ...(spoken
          ? ['-i', sound, '-af', `adelay=${state.delayMs}:all=1`]
          : ['-f', 'lavfi', '-i', `sine=frequency=300:duration=${length}`]),
        ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
        ...['-c:a', 'aac', '-ar', '44100', '-ac', '2', '-t', length],
      ],
      output,
    );
    return readFile(output);
  }

  const describe = ({ id, request, status }: OmniJob) => ({
    ...{ id, object: 'video', model: state.models[0], prompt: request.prompt, status },
    ...{ progress: 0, seconds: String(request.seconds), size: request.size },
    error: status === 'failed' ? { code: 'internal_error', message: state.failure } : null,
  });
  const MISSING: Reply = { status: 404, body: { detail: 'Video not found' } };

  const server = createServer((request, response) => {
    // 对方中途断开，是测试安排的。
    response.on('error', () => {});
    void answer(request, response).catch(() => response.destroy());
  });
  async function answer(request: IncomingMessage, response: ServerResponse) {
    if (state.isGone) return void request.socket.destroy();
    const { pathname } = new URL(request.url ?? '', 'http://omni');
    const [, id, content] = /^\/v1\/videos\/([^/]+)(\/content)?$/.exec(pathname) ?? [];
    const job = id ? jobs.get(decodeURIComponent(id)) : undefined;
    const route = `${request.method} ${pathname}`;
    const endpoint: Endpoint | null =
      route === 'GET /health'
        ? 'health'
        : route === 'GET /v1/models'
          ? 'models'
          : route === 'POST /v1/videos'
            ? 'create'
            : id && request.method === 'GET'
              ? content
                ? 'content'
                : 'query'
              : id && request.method === 'DELETE'
                ? 'delete'
                : null;
    const send = ({ status, body }: Reply) => {
      const isVideo = Buffer.isBuffer(body);
      response.writeHead(status, { 'content-type': isVideo ? 'video/mp4' : 'application/json' });
      response.end(isVideo ? body : JSON.stringify(body));
    };
    if (!endpoint) return send({ status: 404, body: { detail: 'Not Found' } });
    requests.push({ endpoint, authorization: request.headers.authorization });

    let proceed: () => Reply;
    if (endpoint === 'health') proceed = () => ({ status: 200, body: {} });
    else if (endpoint === 'models') {
      proceed = () => ({ status: 200, body: { data: state.models.map((one) => ({ id: one })) } });
    } else if (endpoint === 'create') {
      const parsed = await parse(request);
      proceed = () => {
        if ('status' in parsed) return parsed;
        last += 1;
        const made: OmniJob = { id: `video_gen_${last}`, request: parsed, status: 'queued' };
        jobs.set(made.id, made);
        // 回答时总是排队，接着才轮到它。
        const reply = { status: 200, body: describe(made) };
        runNext();
        return reply;
      };
    } else if (!job) proceed = () => MISSING;
    else if (endpoint === 'query') proceed = () => ({ status: 200, body: describe(job) });
    else if (endpoint === 'delete') {
      proceed = () => {
        jobs.delete(job.id);
        if (running === job) running = null;
        runNext();
        return { status: 200, body: { id: job.id, deleted: true } };
      };
    } else if (job.status === 'completed') {
      const video = await makeVideo(job);
      proceed = () => ({ status: 200, body: video });
    } else proceed = () => ({ status: 404, body: { detail: 'Generation is still in-progress' } });

    const [once] = overrides.get(endpoint)?.splice(0, 1) ?? [];
    const override = once ?? broken.get(endpoint);
    const reply = override ? override({ response, proceed }) : proceed();
    if (reply) send(reply);
  }

  const listen = async (port: number) => {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  };
  await listen(wanted);
  const { port } = server.address() as AddressInfo;
  const close = async () => {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  };
  const forget = () => {
    jobs.clear();
    running = null;
  };

  return {
    url: `http://127.0.0.1:${port}`,
    jobs,
    requests,
    state,
    count: (endpoint: Endpoint) => requests.filter((one) => one.endpoint === endpoint).length,
    /** 接下来几次改用别的回答。返回 null 表示自己处理，例如断开。 */
    next: (endpoint: Endpoint, override: Override, times = 1) =>
      overrides.set(endpoint, [
        ...(overrides.get(endpoint) ?? []),
        ...Array.from({ length: times }, () => override),
      ]),
    /** 从现在起一直这样回答，直到 repair。 */
    break: (endpoint: Endpoint, override: Override) => broken.set(endpoint, override),
    repair: () => broken.clear(),
    /** 现在正在做的做完。 */
    finishRunning: () => running && finish(running),
    /** 机器关了：端口没有人听。 */
    turnOff: close,
    /** 机器重新开过：以前的任务都没了。 */
    turnOnAgain: async () => {
      forget();
      await listen(port);
    },
    /** 只是隧道断过，任务都还在。 */
    reconnect: () => listen(port),
    forget,
    stop: async () => {
      if (server.listening) await close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
export type Omni = Awaited<ReturnType<typeof startOmni>>;
