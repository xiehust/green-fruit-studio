import type { MediaStore } from '@green-fruit/media';
import { MACHINE_WAIT_MINUTES } from '@green-fruit/shared';
import type { FormData } from 'undici';
import { type DownloadLimits, downloadFile } from '../sand-ai/download.ts';
import { NoAnswerError, type SandAiRequest } from '../sand-ai/request.ts';
import type { ModelRuntime } from '../sand-ai/settings.ts';
import {
  RejectedError,
  RetryLaterError,
  type VideoStatus,
  type VideoSubmission,
  type VideoVendor,
} from '../video.ts';
import {
  askMachine,
  checkReady,
  describe,
  explainFailure,
  HEALTH_MS,
  type Machine,
  QUERY_MS,
  toRetry,
} from './server.ts';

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
  healthMs: HEALTH_MS,
  submitMs: 5 * 60_000,
  queryMs: QUERY_MS,
  downloadSilentMs: 60_000,
  downloadMs: 30 * 60_000,
};

/** 各个模型不一样的部分：表单怎么填，回答怎么读，机器上是不是它。 */
export interface VideoKit {
  model: string;
  toForm(media: MediaStore, submission: VideoSubmission): Promise<FormData | Blob>;
  /** 做好的有多少秒。没有说时为 NaN。 */
  readSeconds(body: Record<string, unknown>): number;
  /** 测试连接时，看机器上的模型是不是它。 */
  judge(names: readonly string[]): { ok: boolean; message: string };
  /**
   * 交出去之前再核对一次机器上的模型，返回对不上的说明；对得上、或者认不出来时为 null。同一个接口后面可能是不同
   * 模型的才写。
   */
  mismatch?(names: readonly string[]): string | null;
  /** 给拍好的视频重做声音时，机器上的模型不能这样用的说明。换成能用的就行，所以先等着。 */
  redoMismatch?(names: readonly string[]): string | null;
}

export interface SelfHostedOptions extends Machine {
  runtime: ModelRuntime;
  account: string;
  media: MediaStore;
  limits?: Partial<SelfHostedLimits>;
}

/** 自己部署的视频模型：直接连 vLLM-Omni，接口和 OpenAI 的 Videos 相近。 */
export function createSelfHostedVendor(kit: VideoKit, options: SelfHostedOptions): VideoVendor {
  const { runtime, media, name, baseUrl, key } = options;
  const limits = { ...LIMITS, ...options.limits };
  const ask = (request: SandAiRequest) => askMachine(runtime, options, request);
  const explain = (error: unknown) => explainFailure(error, name);
  const query = (request: Omit<SandAiRequest, 'timeoutMs'>) =>
    ask({ ...request, timeoutMs: limits.queryMs }).catch((error) => {
      throw explain(error);
    });

  return {
    ...(kit.redoMismatch
      ? { checkRedo: () => checkReady(runtime, options, redoOf(kit), limits.healthMs) }
      : {}),
    model: kit.model,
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
      const body = await kit.toForm(media, submission);
      // 隧道的这一头可能还开着：能连上，但发过去没有回答，就分不清收到没有。所以先看看机器在不在。
      await checkReady(runtime, options, submission.redo ? redoOf(kit) : kit, limits.healthMs);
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
      return toStatus(kit, answer.body, `${baseUrl}${pathOf(providerJobId)}/content`);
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

const redoOf = ({ redoMismatch }: VideoKit) => ({
  waits: true,
  ...(redoMismatch ? { mismatch: redoMismatch } : {}),
});

/** 编号要拼进地址里，所以只收这些字符。 */
const readId = (value: unknown): string | null =>
  typeof value === 'string' && /^[\w.~:-]{1,200}$/.test(value) ? value : null;
const pathOf = (id: string) => `/v1/videos/${encodeURIComponent(id)}`;

function toStatus(
  { readSeconds }: VideoKit,
  body: Record<string, unknown>,
  resultUrl: string,
): VideoStatus {
  switch (body.status) {
    case 'queued':
      return { status: 'queued' };
    case 'in_progress':
      return { status: 'running' };
    case 'completed':
      return { status: 'succeeded', resultUrl, usage: { seconds: readSeconds(body), images: 0 } };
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
