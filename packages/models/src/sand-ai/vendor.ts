import { openAsBlob } from 'node:fs';
import type { MediaStore } from '@green-fruit/media';
import type { VideoMode } from '@green-fruit/shared';
import { FormData } from 'undici';
import { NotConnectedError, RefusedError } from '../text/connection.ts';
import {
  type Download,
  type MaterialFile,
  NeedsPersonError,
  RejectedError,
  RetryLaterError,
  type VideoStatus,
  type VideoVendor,
} from '../video.ts';
import {
  type Ask,
  describe,
  explainFailure,
  ID,
  notOurs,
  queryError,
  REFUSED,
  RedirectedError,
  submitError,
  toBody,
  toStatus,
  uploadError,
} from './answers.ts';
import { createBatchCalls, REPEAT_MS } from './batch.ts';
import { type DownloadLimits, downloadFile } from './download.ts';
import { askSandAi } from './request.ts';
import { downloadProblem, type ModelRuntime, POLL_INTERVAL_MS } from './settings.ts';

/** 上传过的素材的编号。供应商随时可能清掉，所以只是缓存。 */
export interface AssetCache {
  find(mediaId: string): Promise<string | null>;
  save(mediaId: string, assetId: string): Promise<void>;
  forget(mediaIds: readonly string[]): Promise<void>;
}

export interface SandAiLimits extends DownloadLimits {
  submitMs: number;
  queryMs: number;
  uploadMs: number;
}
const LIMITS: SandAiLimits = {
  submitMs: 60_000,
  queryMs: 30_000,
  uploadMs: 3 * 60_000,
  downloadSilentMs: 60_000,
  downloadMs: 30 * 60_000,
};

export interface SandAiOptions {
  runtime: ModelRuntime;
  /** 官方的模型编号。几个模型的接口和密钥都一样。 */
  model: string;
  key: string;
  /** 密钥属于哪个账户。换了密钥就要变。 */
  account: string;
  mode: VideoMode;
  media: MediaStore;
  assets: AssetCache;
  limits?: Partial<SandAiLimits>;
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
  'video/mp4': 'mp4',
};

/** MAGI-2 和 MAGI-2.5 的官方接口。依据见 docs/research/magi-2-api.md。 */
export function createSandAiVendor(options: SandAiOptions): VideoVendor {
  const { runtime, model, key, media, assets } = options;
  const limits = { ...LIMITS, ...options.limits };
  const ask: Ask = (request) =>
    askSandAi(runtime, key, request).catch((error) => {
      throw explainFailure(error);
    });

  async function upload(file: MaterialFile, signal: AbortSignal): Promise<string> {
    const known = await assets.find(file.mediaId);
    if (known) return known;
    const form = new FormData();
    const blob = await openAsBlob(media.localPath(file.mediaId), { type: file.contentType });
    form.append('file', blob, `${file.mediaId}.${EXTENSIONS[file.contentType] ?? 'bin'}`);
    const answer = await ask({
      method: 'POST',
      path: '/v1/assets',
      body: form,
      timeoutMs: limits.uploadMs,
      signal,
    }).catch((error) => {
      // 还没有建任务，所以确定没有提交。再传一次也一样会跳转。
      throw error instanceof RedirectedError ? new RejectedError(error.message) : error;
    });
    if (!answer.ok) throw uploadError(answer);
    const id = String(answer.body.id ?? '');
    if (!ID.test(id)) throw new Error('供应商没有返回素材编号');
    // 马上记下，这样后面哪一份被限流了，重来时不用从头再传。
    await assets.save(file.mediaId, id);
    return id;
  }

  const isBatch = options.mode === 'batch';
  const { pollIntervalMs, batchHours } = runtime.sandAi;
  const calls = isBatch
    ? createBatchCalls(ask, { ...limits, model, hours: batchHours })
    : createRealtimeCalls(ask, model, assets, limits);
  return {
    model,
    simulated: false,
    account: options.account,
    ...(isBatch
      ? {
          // 官方建议 30 到 60 秒查一次。常常要等几个小时，等得越久查得越少。
          pollIntervalMs: pollIntervalMs * 3,
          slowestPollMs: pollIntervalMs * 30,
          repeatable: { forMs: REPEAT_MS },
        }
      : { pollIntervalMs }),
    // 官方对同一个账户的上限是每分钟 20 次。测试时查得更快，上限也按比例放大。
    queriesPerMinute: (20 * POLL_INTERVAL_MS) / runtime.sandAi.pollIntervalMs,

    async upload(files, signal) {
      const ids: string[] = [];
      for (const file of files) ids.push(await upload(file, signal));
      return ids;
    },

    async forgetUploads(mediaIds) {
      await assets.forget(mediaIds);
    },

    ...calls,

    async cancel() {
      throw new RejectedError('Sand.ai 没有取消接口，提交之后不能取消');
    },

    download: (resultUrl, signal) => download(resultUrl, signal, options.runtime, limits),
  };
}

/** 实时接口：马上排队。没有防重复，也查不到没有编号的任务。 */
function createRealtimeCalls(
  ask: Ask,
  model: string,
  assets: AssetCache,
  limits: SandAiLimits,
): Pick<VideoVendor, 'submit' | 'query'> {
  return {
    async submit(submission) {
      const answer = await ask({
        method: 'POST',
        path: '/v2/generations',
        body: toBody(model, submission),
        timeoutMs: limits.submitMs,
      });
      // 出错时也可能已经建好了任务，错误里带着编号，要接着查。
      const id = String((answer.ok ? answer.body.id : answer.details.generation_id) ?? '');
      if (ID.test(id)) return { providerJobId: id };
      if (answer.ok) throw new Error('供应商收下了，但没有返回任务编号');
      if (answer.code === 'asset_not_found') {
        await assets.forget(submission.files.map((file) => file.mediaId));
        throw new RetryLaterError('供应商那边的素材已经清掉，要重新上传');
      }
      throw submitError(answer);
    },

    async query(providerJobId, signal, context): Promise<VideoStatus> {
      // 编号可能是人填的，不合规的一定查不到，也不能拼进地址里。
      if (!ID.test(providerJobId)) return { status: 'not_found' };
      const answer = await ask({
        method: 'GET',
        path: `/v2/generations/${providerJobId}`,
        timeoutMs: limits.queryMs,
        signal,
      });
      if (answer.code === 'generation_not_found') return { status: 'not_found' };
      if (!answer.ok) throw queryError(answer);
      const reason = notOurs(answer.body, context);
      return reason ? { status: 'not_found', reason } : toStatus(answer.body);
    },
  };
}

/** 下载地址由供应商给出，不带密钥。 */
async function download(
  resultUrl: string,
  signal: AbortSignal,
  runtime: ModelRuntime,
  limits: SandAiLimits,
): Promise<Download> {
  const problem = downloadProblem(resultUrl, runtime);
  if (problem) throw new NeedsPersonError(problem);
  return downloadFile(runtime, { url: resultUrl }, signal, limits);
}

/** 查余额，用来测试密钥，不花钱。 */
export async function readSandAiBalance(
  runtime: ModelRuntime,
  key: string,
  signal?: AbortSignal,
): Promise<{ ok: true; cents: number | null } | { ok: false; message: string }> {
  try {
    const answer = await askSandAi(runtime, key, {
      method: 'GET',
      path: '/v1/balance',
      timeoutMs: LIMITS.queryMs,
      ...(signal ? { signal } : {}),
    });
    if (!answer.ok) return { ok: false, message: describe(answer) };
    const { availableBalance, currency } = answer.body;
    const isYuan = currency === 'CNY' && /^\d{1,12}(\.\d{1,8})?$/.test(String(availableBalance));
    return { ok: true, cents: isYuan ? Math.floor(Number(availableBalance) * 100 + 1e-6) : null };
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof NotConnectedError) return { ok: false, message: '连不上供应商' };
    if (error instanceof RefusedError) return { ok: false, message: REFUSED };
    return { ok: false, message: error instanceof Error ? error.message : '没有得到回答' };
  }
}
