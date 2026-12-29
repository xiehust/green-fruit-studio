import { Readable } from 'node:stream';
import { openConnection } from '../text/connection.ts';
import { startWatch } from '../text/watch.ts';
import { type Download, LinkExpiredError, NeedsPersonError } from '../video.ts';
import type { ModelRuntime } from './settings.ts';

export interface DownloadLimits {
  /** 下载时这么久没有收到新内容，就算失败。 */
  downloadSilentMs: number;
  /** 一次下载最多这么久。 */
  downloadMs: number;
}

/** 从哪里下载。地址能不能用，由调用的地方先核对。 */
export interface DownloadSource {
  url: string;
  headers?: Record<string, string>;
  /** 写明是本机的地址不用放行，见 connection.ts。 */
  allowsLoopback?: boolean;
  /** 内容类型一定要是视频。官方的由存储服务给出，没有写明是什么类型，所以不查。 */
  mustBeVideo?: boolean;
}

/** 下载一个文件，不跟随跳转。连接要到内容读完才能关，所以不用 withConnection。 */
export async function downloadFile(
  runtime: Pick<ModelRuntime, 'allowedHosts' | 'resolve'>,
  { url, headers = {}, allowsLoopback, mustBeVideo = false }: DownloadSource,
  signal: AbortSignal,
  limits: DownloadLimits,
): Promise<Download> {
  const watch = startWatch(
    {
      silentMs: limits.downloadSilentMs,
      stalledMs: limits.downloadMs,
      // 大小由保存结果的地方限制。
      maxBytes: Number.MAX_SAFE_INTEGER,
    },
    signal,
  );
  const connection = openConnection({
    allowedHosts: runtime.allowedHosts,
    resolve: runtime.resolve,
    allowsLoopback,
    onBytes: watch.onBytes,
  });
  const finish = async () => {
    watch.end();
    await connection.close();
  };
  const explain = (error: unknown) => {
    if (signal.aborted) return error;
    if (watch.cause() === 'timeout') return new Error('下载太久没有收到新内容，已经停止');
    const refusal = connection.refusal();
    if (refusal === 'blocked_address') {
      return new NeedsPersonError('供应商给的下载地址指向本机或内网，已经拦下，没有下载');
    }
    if (refusal === 'insecure') return new NeedsPersonError('供应商给的下载地址没有加密，没有下载');
    if (refusal === 'redirect') return new Error('供应商的下载地址要跳转到别处，没有跟过去');
    if (refusal === 'web_page') return new Error('供应商的下载地址给的是网页，不是视频');
    return new Error('下载中途断开');
  };

  try {
    const response = await connection.fetch(url, {
      // 不压缩，这样收到的大小才能和对方说的核对。
      headers: { ...headers, 'accept-encoding': 'identity' },
      signal: watch.signal,
    });
    if ([401, 403, 404, 410].includes(response.status)) {
      throw new LinkExpiredError(`下载链接已经失效（HTTP ${response.status}），会重新要一个`);
    }
    if (response.status !== 200 || !response.body) {
      throw new LinkExpiredError(`下载失败（HTTP ${response.status}）`);
    }
    // 还没有做完、或者出错时，有的服务器给的是一段 JSON，不能当成视频存下来。
    const type = response.headers.get('content-type') ?? '';
    if (mustBeVideo && !/^video\//i.test(type)) {
      throw new LinkExpiredError('服务器给的不是视频，可能还没有准备好，会再试');
    }
    const length = Number(response.headers.get('content-length') ?? Number.NaN);
    const { body } = response;
    async function* read() {
      try {
        for await (const chunk of body) yield chunk as Uint8Array;
      } catch (error) {
        throw explain(error);
      } finally {
        await finish();
      }
    }
    return {
      content: Readable.from(read()),
      bytes: Number.isSafeInteger(length) ? length : null,
    };
  } catch (error) {
    await finish();
    throw error instanceof LinkExpiredError ? error : explain(error);
  }
}
