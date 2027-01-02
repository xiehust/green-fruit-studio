import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectAudioVideo, probeFrames, runFfmpeg } from '@green-fruit/media';

/** 收到的一次请求。文件按先后放，名字和类型都照收到的。 */
export interface OmniRequest {
  prompt: string;
  seconds: number;
  size: string;
  fps: string;
  steps: string;
  seed: string | null;
  flowShift: string | null;
  extra: {
    first_frame?: number | false;
    reference_groups?: Record<string, number>[];
    task?: string;
    duration?: number;
    audio_flow_shift?: number;
    audio_mode?: string;
  };
  references: { name: string; type: string; bytes: Buffer }[];
  sourceAudio: Buffer | null;
  audioMask: unknown;
  /** H3 重做声音时交来的视频，和一共几帧。拍新的没有。 */
  redo?: { video: Buffer; frames: number; videoMask: unknown };
  /** H3 锁住第一帧：交来的静止视频、一共几帧，和哪里保留。别的没有。 */
  start?: { video: Buffer; frames: number; mask: number[][][] };
  /** 整条声音都重做、或者照标准音拍时，照着说的那一段标准音。 */
  voice?: Buffer;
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

async function measure<T>(bytes: Buffer, look: (path: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-reference-'));
  try {
    const path = join(directory, 'reference.mp4');
    await writeFile(path, bytes);
    return await look(path);
  } finally {
    await rm(directory, { recursive: true });
  }
}
const secondsOfVideo = (bytes: Buffer) =>
  measure(bytes, async (path) => (await inspectAudioVideo(path)).durationMs / 1000);

/** H3 两种权重平常的名称。 */
export const FASTH3 = 'FastVideo/FastVideo-FastH3-Omni-8-Step-V1';
export const FULL_H3 = 'MiniMaxAI/MiniMax-H3';
/** H3 只能做 17 的倍数加 5 帧，往上取整。 */
const h3Frames = (seconds: number) => {
  let frames = Math.ceil(seconds * 24);
  while (frames % 17 !== 5) frames += 1;
  return frames;
};
const REDO_FILES = ['source_video', 'video_noise_mask', 'audio_noise_mask'];
/** 真的服务器用 Starlette 读表单，一个文字字段最多这么大。 */
const TEXT_FIELD_MAX = 1024 * 1024;

/**
 * 假的 vLLM-Omni，照它的文档和源码写，只监听本机。和真的一样：没有密钥，一次只做一条，别的排队；没有做完时下载是
 * 404 加 JSON；重新启动之后以前的编号都查不到；成片比请求的长两帧。
 */
export async function startOmni({
  port: wanted = 0,
  serves = 'magi',
}: {
  port?: number;
  /** 上面是哪个模型。h3 的表单和回答都不一样，两种权重看 state.models。 */
  serves?: 'magi' | 'h3';
} = {}) {
  const jobs = new Map<string, OmniJob>();
  const requests: { endpoint: Endpoint; authorization: string | undefined }[] = [];
  const overrides = new Map<Endpoint, Override[]>();
  const broken = new Map<Endpoint, Override>();
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-omni-'));
  const state = {
    models: serves === 'h3' ? [FASTH3] : ['/models/MAGI-2'],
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
    /** 画面不照要的比例，做成这么大，例如 420x240。 */
    replaceSize: null as string | null,
    /** 换掉纯色的画面：照请求给一张图的位置，做成慢慢推近的视频，和请求的一样大。给 README 截图用。 */
    still: null as ((request: OmniRequest) => string) | null,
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
      ...['input_references', 'model'],
      ...(serves === 'h3'
        ? ['flow_shift', 'audio_reference', 'num_frames', ...REDO_FILES]
        : ['source_audio', 'audio_noise_mask']),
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
    // 重做声音的有两份遮罩，锁第一帧的只有画面的那一份。
    if (serves === 'h3') {
      return file('audio_noise_mask') ? parseRedo(form, text) : parseH3(form, text);
    }
    const seconds = text('seconds') ?? '4';
    if (!prompt) return invalid('prompt');
    if (!/^[1-9]\d*$/.test(seconds)) return { status: 422, body: detail('seconds') };
    if (!['1280x720', '720x1280'].includes(text('size') ?? '')) return invalid('size');
    if (!['25', '12.5'].includes(text('fps') ?? '')) return invalid('fps');

    const references = await readReferences(form);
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
      flowShift: null,
      seed: text('seed'),
      extra,
      references,
      sourceAudio: source && Buffer.from(await source.arrayBuffer()),
      audioMask: mask && JSON.parse(await mask.text()),
    };
  }

  const readReferences = (form: Awaited<ReturnType<Response['formData']>>) =>
    Promise.all(
      form.getAll('input_references').map(async (value) => {
        const own = value as File;
        return { name: own.name, type: own.type, bytes: Buffer.from(await own.arrayBuffer()) };
      }),
    );

  /**
   * H3 给拍好的视频重做声音：画面全部保留，audio_noise_mask 里 0 保留、1 重做，每秒 40 格。两份遮罩都要是文件，
   * 不能和锁录音一起用。遮罩只写一个 1 是整条都重做，这时可以带一段标准音照着说。
   */
  async function parseRedo(
    form: Awaited<ReturnType<Response['formData']>>,
    text: (name: string) => string | null,
  ): Promise<OmniRequest | Reply> {
    const [source, videoMask, audioMask] = REDO_FILES.map((name) => form.get(name));
    if (!(source instanceof File && videoMask instanceof File && audioMask instanceof File)) {
      return invalid('noise_mask');
    }
    const prompt = text('prompt');
    const extra = JSON.parse(text('extra_params') ?? '{}') as OmniRequest['extra'];
    const isFull = !state.models.some((name) => /fasth3/i.test(name));
    if (!prompt || !isFull || extra.task !== 'ref2va') return invalid('task');
    if (extra.audio_mode !== undefined) return invalid('audio_mode');
    for (const name of form.keys()) {
      if ((text(name)?.length ?? 0) > TEXT_FIELD_MAX) return invalid('Part exceeded maximum size');
    }
    if (!['1344x768', '768x1344'].includes(text('size') ?? '')) return invalid('size');
    const video = Buffer.from(await source.arrayBuffer());
    const frames = Number(text('num_frames'));
    if ((await measure(video, probeFrames)) !== frames) return invalid('num_frames');
    const steps = Math.round((frames * 40) / 24);
    const given = JSON.parse(await audioMask.text()) as unknown;
    const isWhole = given === 1;
    const url = JSON.parse(text('audio_reference') ?? '{}').audio_url as string | undefined;
    const [, encoded] = /^data:audio\/wav;base64,(.+)$/.exec(url ?? '') ?? [];
    // 只重做一部分的，不能带标准音。
    if (form.has('audio_reference') && !(encoded && isWhole)) return invalid('audio_reference');
    const mask = isWhole ? Array(steps).fill(1) : (given as unknown[]);
    const isMask = mask.length === steps && mask.every((x) => x === 0 || x === 1);
    if (!isMask) return invalid('audio_noise_mask');
    const references = await readReferences(form);
    if (references.length !== 1 || kindOf(references[0]?.type ?? '') !== 'image') {
      return invalid('references');
    }
    return {
      ...{ prompt, seconds: frames / 24, size: text('size') ?? '', fps: text('fps') ?? '' },
      ...{ steps: text('num_inference_steps') ?? '', flowShift: text('flow_shift') },
      ...{ seed: text('seed'), extra, references, sourceAudio: null, audioMask: mask },
      redo: { video, frames, videoMask: JSON.parse(await videoMask.text()) },
      ...(encoded ? { voice: Buffer.from(encoded, 'base64') } : {}),
    };
  }

  /** H3 的 Ref2VA。时长写在 extra_params 里，录音是一个文字字段。 */
  async function parseH3(
    form: Awaited<ReturnType<Response['formData']>>,
    text: (name: string) => string | null,
  ): Promise<OmniRequest | Reply> {
    const prompt = text('prompt');
    if (!prompt) return invalid('prompt');
    for (const name of form.keys()) {
      if ((text(name)?.length ?? 0) > TEXT_FIELD_MAX) return invalid('Part exceeded maximum size');
    }
    const extra = JSON.parse(text('extra_params') ?? '{}') as OmniRequest['extra'];
    const { task, audio_mode: mode, audio_flow_shift: shift } = extra;
    if (task !== 'ref2va') return invalid('task');
    const start = form.has('source_video') ? await readStart(form, text) : undefined;
    if (start && 'status' in start) return start;
    // 交了视频的写帧数，和视频一样多；没有的写秒数。
    if (start && extra.duration !== undefined) return invalid('duration');
    const duration = start ? start.frames / 24 : (extra.duration ?? 0);
    if (!(duration >= 4 && duration <= 15)) return invalid('duration');
    if (!['1344x768', '768x1344'].includes(text('size') ?? '')) return invalid('size');
    if (text('fps') !== '24') return invalid('fps');
    const steps = text('num_inference_steps') ?? '';
    const flowShift = text('flow_shift');
    // 蒸馏过的只收它自己的步数，也不能改 flow_shift。
    const isFast = state.models.some((name) => /fasth3/i.test(name));
    if (isFast && (steps !== '8' || flowShift !== null || shift !== 3)) return invalid('steps');
    const references = await readReferences(form);
    // 文档写的：最多 9 张图、3 段视频，一共不超过 12 份；视频每段和合计都是 2～15 秒。
    const count = (kind: string) => references.filter(({ type }) => kindOf(type) === kind).length;
    const [images, videos] = [count('image'), count('video')];
    if (images < 1 || images > 9 || videos > 3) return invalid('references');
    if (images + videos !== references.length) return invalid('image');
    for (const { type, bytes } of references) {
      if (kindOf(type) !== 'video') continue;
      const length = await secondsOfVideo(bytes);
      if (length < 2 || length > 15) return invalid('video');
    }
    const sound = text('audio_reference');
    // 不写 audio_mode 的，是只照着音色说的一段标准音，只有原版试过。
    if (mode !== undefined && (mode !== 'lock_source' || sound === null))
      return invalid('audio_mode');
    if (sound && mode === undefined && isFast) return invalid('audio_reference');
    if (start && mode !== undefined) return invalid('audio_mode');
    const url = sound && (JSON.parse(sound) as { audio_url?: string }).audio_url;
    const [, encoded] = /^data:audio\/wav;base64,(.+)$/.exec(url || '') ?? [];
    if (sound && !encoded) return invalid('audio_reference');
    return {
      ...{ prompt, seconds: duration, size: text('size') ?? '', fps: '24', steps, flowShift },
      ...{ seed: text('seed'), extra, references, audioMask: null },
      sourceAudio: encoded && mode ? Buffer.from(encoded, 'base64') : null,
      ...(encoded && !mode ? { voice: Buffer.from(encoded, 'base64') } : {}),
      ...(start ? { start } : {}),
    };
  }

  /**
   * 锁住第一帧：视频的帧数要和请求的一样，是 17 的倍数加 5；遮罩是两片，第一片全是 0，第二片全是 1，每片是画面的几行几格，
   * 一格 64 个像素。只有原版试过，也不和锁录音一起用。
   */
  async function readStart(
    form: Awaited<ReturnType<Response['formData']>>,
    text: (name: string) => string | null,
  ): Promise<NonNullable<OmniRequest['start']> | Reply> {
    const [source, held] = REDO_FILES.map((name) => form.get(name));
    if (!(source instanceof File && held instanceof File)) return invalid('video_noise_mask');
    if (state.models.some((name) => /fasth3/i.test(name))) return invalid('source_video');
    const video = Buffer.from(await source.arrayBuffer());
    const frames = Number(text('num_frames'));
    if (frames % 17 !== 5 || (await measure(video, probeFrames)) !== frames) {
      return invalid('num_frames');
    }
    const [width = 0, height = 0] = (text('size') ?? '').split('x').map(Number);
    const mask = JSON.parse(await held.text()) as number[][][];
    const isRight =
      mask.length === 2 &&
      mask.every(
        (slice, index) =>
          slice.length === height / 64 &&
          slice.every((row) => row.length === width / 64 && row.every((one) => one === index)),
      );
    return isRight ? { video, frames, mask } : invalid('video_noise_mask');
  }

  /** 锁住的录音原样留在成片里。成片比请求的长两帧，H3 的按它的帧数。 */
  async function makeVideo({ id, request }: OmniJob): Promise<Buffer> {
    // 同一个可能下载几次，各写各的。
    const output = join(directory, `${id}-${crypto.randomUUID()}.mp4`);
    if (request.redo) return remake(request, output);
    const isH3 = serves === 'h3';
    const length = String(isH3 ? h3Frames(request.seconds) / 24 : request.seconds + 0.08);
    const isTall = ['720x1280', '768x1344'].includes(request.size);
    const small = isH3 ? (isTall ? '240x420' : '420x240') : isTall ? '180x320' : '320x180';
    const still = state.still?.(request);
    const rate = isH3 ? 24 : 25;
    const size = state.replaceSize ?? (still ? request.size : small);
    const sound = join(directory, `${id}.wav`);
    const spoken = state.replaceSound ?? request.sourceAudio;
    if (spoken) await writeFile(sound, spoken);
    await runFfmpeg(
      [
        // 画面只有真的三分之一大，不用等它编码。
        ...(still
          ? ['-loop', '1', '-framerate', String(rate), '-i', still]
          : ['-f', 'lavfi', '-i', `color=c=teal:s=${size}:r=${rate}:d=${length}`]),
        ...(spoken
          ? ['-i', sound, '-af', `adelay=${state.delayMs}:all=1${isH3 ? ',apad' : ''}`]
          : ['-f', 'lavfi', '-i', `sine=frequency=300:duration=${length}`]),
        ...(still ? ['-vf', `zoompan=z='1+0.0004*on':d=1:s=${size}:fps=${rate}`] : []),
        ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
        ...['-c:a', 'aac', '-ar', isH3 ? '32000' : '44100', '-ac', '2', '-t', length],
      ],
      output,
    );
    return readFile(output);
  }

  /** 画面不变，要重做的地方换成一片沙沙声，或者 state.replaceSound；照标准音说的和说话一样响。保留的地方还是原来的声音。 */
  async function remake({ redo, audioMask, voice }: OmniRequest, output: string): Promise<Buffer> {
    if (!redo) throw new Error('不是重做声音的');
    const [source, sound] = [`${output}.source.mp4`, `${output}.wav`];
    await writeFile(source, redo.video);
    const mask = audioMask as number[];
    // 挨着的合成一段，不然算式太长。
    const gaps: [number, number][] = [];
    for (const [at, one] of mask.entries()) {
      if (one === 0) continue;
      const last = gaps.at(-1);
      if (last && last[1] === at) last[1] = at + 1;
      else gaps.push([at, at + 1]);
    }
    const isGap = gaps.map(([from, to]) => `between(t,${from / 40},${to / 40})`).join('+') || '0';
    if (state.replaceSound) await writeFile(sound, state.replaceSound);
    const length = String(redo.frames / 24);
    await runFfmpeg(
      [
        ...['-i', source],
        ...(state.replaceSound
          ? ['-i', sound]
          : [
              '-f',
              'lavfi',
              '-i',
              `anoisesrc=amplitude=${voice ? 0.3 : 0.05}:duration=${length}:sample_rate=32000`,
            ]),
        '-filter_complex',
        `[0:a]volume='if(${isGap},0,1)':eval=frame[kept];[1:a]apad,volume='if(${isGap},1,0)':eval=frame[made];[kept][made]amix=2:duration=first:normalize=0[all]`,
        ...['-map', '0:v:0', '-map', '[all]', '-c:v', 'copy', '-c:a', 'aac', '-ar', '32000'],
        ...['-ac', '2', '-t', length],
      ],
      output,
    );
    return readFile(output);
  }

  const describe = ({ id, request, status }: OmniJob) => ({
    ...{ id, object: 'video', model: state.models[0], prompt: request.prompt, status },
    ...{ progress: 0, size: request.size },
    // H3 的时长不写在 seconds 里，那里总是默认的 4。
    ...(serves === 'h3'
      ? {
          seconds: '4',
          duration_s:
            status === 'completed'
              ? (request.redo?.frames ?? h3Frames(request.seconds)) / 24
              : null,
        }
      : { seconds: String(request.seconds) }),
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
