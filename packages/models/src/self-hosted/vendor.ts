import { openAsBlob } from 'node:fs';
import type { MediaStore } from '@green-fruit/media';
import { type AspectRatio, MACHINE_WAIT_MINUTES } from '@green-fruit/shared';
import { FormData } from 'undici';
import { type DownloadLimits, downloadFile } from '../sand-ai/download.ts';
import { type Answer, askServer, NoAnswerError, type SandAiRequest } from '../sand-ai/request.ts';
import type { ModelRuntime } from '../sand-ai/settings.ts';
import { SELF_HOSTED_MAGI_2 } from '../self-hosted-magi-2.ts';
import { NotConnectedError, RefusedError } from '../text/connection.ts';
import {
  MachineOffError,
  type MaterialFile,
  RejectedError,
  RetryLaterError,
  UnreachableError,
  type VideoStatus,
  type VideoSubmission,
  type VideoVendor,
} from '../video.ts';

const SIZES: Record<AspectRatio, string> = { '16:9': '1280x720', '9:16': '720x1280' };
const FRAME_RATE = 25;
const STEPS = 16;

/** 等得越久查得越少，最少半分钟查一次。 */
const SLOWEST_POLL_MS = 30_000;

export interface SelfHostedLimits extends DownloadLimits {
  /** 看看机器在不在。 */
  healthMs: number;
  /** 素材要经过隧道传过去，所以比较长。 */
  submitMs: number;
  queryMs: number;
}
const LIMITS: SelfHostedLimits = {
  healthMs: 10_000,
  submitMs: 5 * 60_000,
  queryMs: 20_000,
  downloadSilentMs: 60_000,
  downloadMs: 30 * 60_000,
};

/** 机器平时是关着的，用的时候才开，所以先说没有开。name 是主人给它起的名称。 */
const describeOff = (name: string) => `连不上，“${name}”没有开，或者隧道断了`;

export interface SelfHostedOptions {
  runtime: ModelRuntime;
  /** 主人给这台机器起的名称，说明原因时用。 */
  name: string;
  /** 主人填的地址，已经整理过，不带 /v1。 */
  baseUrl: string;
  /** 没有密钥时为 null。 */
  key: string | null;
  account: string;
  media: MediaStore;
  limits?: Partial<SelfHostedLimits>;
}

/**
 * 自己部署的 MAGI-2：直接连 vLLM-Omni，接口和 OpenAI 的 Videos 相近。
 * 依据见 docs/research/magi-2-self-hosted.md。
 */
export function createSelfHostedVendor(options: SelfHostedOptions): VideoVendor {
  const { runtime, media, name, baseUrl, key } = options;
  const limits = { ...LIMITS, ...options.limits };
  const ask = (request: SandAiRequest) =>
    askServer(runtime, { baseUrl, key, allowsLoopback: true }, request);
  const explain = (error: unknown) => explainFailure(error, name);
  const query = (request: Omit<SandAiRequest, 'timeoutMs'>) =>
    ask({ ...request, timeoutMs: limits.queryMs }).catch((error) => {
      throw explain(error);
    });

  return {
    model: SELF_HOSTED_MAGI_2.model,
    simulated: false,
    account: options.account,
    pollIntervalMs: runtime.selfHosted.pollIntervalMs,
    slowestPollMs: SLOWEST_POLL_MS,
    giveUpAfterMs: runtime.selfHosted.giveUpAfterMs,
    overdueAfterMs: MACHINE_WAIT_MINUTES.run * 60_000,
    cancelsRunning: true,
    lostReason:
      '机器说没有这个任务，多半是重新开过，任务跟着没了。没有另外花钱，请重新生成一次。想再确认一次，可以点“接着查”',

    async submit(submission) {
      const body = await toForm(media, submission);
      // 隧道的这一头可能还开着：能连上，但发过去没有回答，就分不清收到没有。所以先看看机器在不在。
      await checkMachine(runtime, options, limits.healthMs);
      await submission.onReady?.();
      const answer = await ask({
        method: 'POST',
        path: '/v1/videos',
        body,
        timeoutMs: limits.submitMs,
      }).catch((error) => {
        // 连上之后才断开的，不知道收到没有。
        if (error instanceof NoAnswerError) throw new Error('发给你的机器之后，没有收到回答');
        throw toRetry(explain(error));
      });
      if (answer.status === 429) throw new RetryLaterError(describe(answer));
      // 可能是建好任务之后才出错的，也可能是中间的一层替它回答的，所以分不清有没有收下。
      if (answer.status >= 500) throw new Error(`${describe(answer)}，不知道收下了没有`);
      if (!answer.ok) throw new RejectedError(describe(answer));
      const id = readId(answer.body.id);
      if (!id) throw new Error('机器收下了，但没有返回任务编号');
      return { providerJobId: id };
    },

    async query(providerJobId, signal): Promise<VideoStatus> {
      const answer = await query({ method: 'GET', path: pathOf(providerJobId), signal });
      if (answer.status === 404) return { status: 'not_found' };
      if (!answer.ok) throw new Error(describe(answer));
      return toStatus(answer.body, `${baseUrl}${pathOf(providerJobId)}/content`);
    },

    async cancel(providerJobId, signal) {
      const answer = await query({ method: 'DELETE', path: pathOf(providerJobId), signal });
      // 已经没有了，也就不会再做。
      if (!answer.ok && answer.status !== 404) throw new Error(describe(answer));
    },

    // 地址是我们自己拼的，和填的地址在同一个服务器上，所以要带密钥。
    download: (resultUrl, signal) =>
      downloadFile(
        runtime,
        {
          url: resultUrl,
          headers: key === null ? {} : { authorization: `Bearer ${key}` },
          allowsLoopback: true,
          mustBeVideo: true,
        },
        signal,
        limits,
      ),
  };
}

/** 编号要拼进地址里，所以只收这些字符。 */
const readId = (value: unknown): string | null =>
  typeof value === 'string' && /^[\w.~:-]{1,200}$/.test(value) ? value : null;
const pathOf = (id: string) => `/v1/videos/${encodeURIComponent(id)}`;

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * 建任务的表单。reference_groups 的先后就是提示词里 ref_1、ref_2 的先后，图片在前，声音在后。服务器从 0 开始、按种类
 * 各数各的。
 */
async function toForm(
  media: MediaStore,
  { prompt, durationSeconds, aspectRatio, files, seed }: VideoSubmission,
): Promise<FormData> {
  const of = (role: MaterialFile['role']) => files.filter((file) => file.role === role);
  const images = of('reference_image');
  const voices = of('reference_audio');
  const [source, ...rest] = of('source_audio');
  if (images.length + voices.length + (source ? 1 : 0) !== files.length || rest.length > 0) {
    throw new RejectedError('自部署的 MAGI-2 现在只用参考图和配音');
  }
  const form = new FormData();
  const append = async (field: string, name: string, { mediaId, contentType }: MaterialFile) =>
    form.append(field, await openAsBlob(media.localPath(mediaId), { type: contentType }), name);

  const fields: Record<string, string> = {
    prompt,
    seconds: String(durationSeconds),
    size: SIZES[aspectRatio],
    fps: String(FRAME_RATE),
    num_inference_steps: String(STEPS),
    ...(seed === undefined ? {} : { seed: String(seed) }),
    extra_params: JSON.stringify({
      // 只有一张图时，不写就会被当成开头的第一帧。
      first_frame: false,
      reference_groups: [
        ...images.map((_, image) => ({ image })),
        ...voices.map((_, audio) => ({ audio })),
      ],
    }),
  };
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  for (const [index, file] of images.entries()) {
    const extension = EXTENSIONS[file.contentType] ?? 'png';
    await append('input_references', `image-${index + 1}.${extension}`, file);
  }
  for (const [index, file] of voices.entries()) {
    await append('input_references', `voice-${index + 1}.wav`, file);
  }
  if (source) {
    await append('source_audio', 'dialogue.wav', source);
    // 0 是一个字也不改。
    form.append('audio_noise_mask', new Blob(['0'], { type: 'application/json' }), 'keep.json');
  }
  return form;
}

const REFUSED = {
  blocked_address:
    '这个地址指向内网或云主机的内部地址，已经拦下。如果就是要用它，请在服务器的环境变量 MODEL_ALLOWED_HOSTS 里放行',
  insecure: '这个地址没有加密，没有发出请求',
};

const WEB_PAGE = '服务器返回的是网页，不是接口的回答，请核对地址';
const REDIRECT = '服务器要求跳转到别处，没有跟过去，请核对地址';

/** 分清是被我们拒绝，还是连不上。经过隧道时，机器关了可能是连不上，也可能是连上之后没有回答，都算连不上。 */
function explainFailure(error: unknown, name: string): unknown {
  if (error instanceof NotConnectedError || error instanceof NoAnswerError) {
    return new UnreachableError(describeOff(name));
  }
  if (!(error instanceof RefusedError)) return error;
  const { refusal } = error;
  if (refusal === 'web_page') return new Error(WEB_PAGE);
  if (refusal === 'redirect') return new Error(REDIRECT);
  return new RejectedError(REFUSED[refusal]);
}

/** 还没有交出去就连不上的，过一会儿再试。 */
const toRetry = (reason: unknown) =>
  reason instanceof UnreachableError ? new MachineOffError(reason.message) : reason;

/** 服务器的原文可能带着请求内容，不显示，也不存。 */
function describe({ status }: Answer): string {
  const hints: Record<number, string> = {
    400: '服务器说请求不合要求',
    401: '密钥不对，请管理员重新填写',
    403: '服务器不让用这个密钥',
    404: '服务器上没有这个接口，请核对地址',
    413: '服务器说素材太大',
    422: '服务器说请求不合要求',
    429: '服务器说太频繁',
  };
  return `${hints[status] ?? (status >= 500 ? '服务器出错' : '服务器返回了错误')}（HTTP ${status}）`;
}

function toStatus(body: Record<string, unknown>, resultUrl: string): VideoStatus {
  switch (body.status) {
    case 'queued':
      return { status: 'queued' };
    case 'in_progress':
      return { status: 'running' };
    case 'completed':
      // 时长是请求时写的那个，不是文件实际的，所以能和请求的对上。
      return {
        status: 'succeeded',
        resultUrl,
        usage: { seconds: Number(body.seconds), images: 0 },
      };
    case 'failed':
      return { status: 'failed', reason: explainFailed(body.error) };
    default:
      throw new Error('服务器返回了不认识的状态');
  }
}

/** 只认几种能说清怎么办的，原文不显示。 */
function explainFailed(error: unknown): string {
  const { message } = (error ?? {}) as { message?: unknown };
  return typeof message === 'string' && /out of memory/i.test(message)
    ? '机器的显存不够，没有生成。可以缩短时长或减少参考图再试'
    : '机器说生成失败。可以再试一次，还不行就看看机器上的日志';
}

type Machine = Pick<SelfHostedOptions, 'name' | 'baseUrl' | 'key'>;

/**
 * 看看机器现在能不能用，不生成。没有开或者还在启动时抛出 MachineOffError，等一会儿就好；地址或密钥不对时抛出
 * RejectedError，等多久都一样，要人先改好。
 */
export async function checkMachine(
  runtime: ModelRuntime,
  { name, baseUrl, key }: Machine,
  timeoutMs = LIMITS.healthMs,
  signal?: AbortSignal,
): Promise<void> {
  const answer = await askServer(
    runtime,
    { baseUrl, key, allowsLoopback: true },
    { method: 'GET', path: '/health', timeoutMs, ...(signal ? { signal } : {}) },
  ).catch((error) => {
    if (signal?.aborted) throw error;
    const reason = explainFailure(error, name);
    if (reason instanceof UnreachableError) throw new MachineOffError(reason.message);
    throw reason instanceof RejectedError ? reason : new RejectedError(messageOf(reason));
  });
  if (answer.ok) return;
  if (answer.status >= 500 || answer.status === 429) {
    throw new MachineOffError(`“${name}”还没有准备好（HTTP ${answer.status}），可能正在启动`);
  }
  throw new RejectedError(describe(answer));
}

const messageOf = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

/** 测试连接：连不连得上，准备好了没有，服务器上是不是 MAGI-2。不生成。 */
export async function findSelfHostedModel(
  runtime: ModelRuntime,
  machine: Machine,
  signal?: AbortSignal,
): Promise<{ ok: boolean; message: string }> {
  try {
    await checkMachine(runtime, machine, LIMITS.healthMs, signal);
    const { baseUrl, key } = machine;
    const answer = await askServer(
      runtime,
      { baseUrl, key, allowsLoopback: true },
      {
        method: 'GET',
        path: '/v1/models',
        timeoutMs: LIMITS.queryMs,
        ...(signal ? { signal } : {}),
      },
    );
    if (!answer.ok) return { ok: false, message: describe(answer) };
    const { data } = answer.body;
    const isFound =
      Array.isArray(data) &&
      data.some((one: { id?: unknown } | null) => /magi-?2\b/i.test(String(one?.id)));
    return isFound
      ? { ok: true, message: '能连上，机器上有 MAGI-2' }
      : { ok: false, message: '能连上，但机器上的模型不是 MAGI-2，请核对地址' };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, message: messageOf(explainFailure(error, machine.name)) };
  }
}
