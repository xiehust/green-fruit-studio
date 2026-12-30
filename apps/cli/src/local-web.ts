import { Agent, request } from 'node:http';
import { text } from 'node:stream/consumers';

/** 每次用新的连接。单独的 Agent 不看 http_proxy，见 readLocal。 */
const direct = new Agent({ keepAlive: false });

/**
 * 读这台机器上自己的网页。不用 fetch：设了 http_proxy 时（gfs 下载东西要用它），fetch 连本机的地址也交给代理，
 * 代理回答“连不上”会被当成网页自己的回答。打不开时抛出。
 */
export function readLocal(
  port: number,
  path: string,
  timeoutMs = 5000,
  /** 假装是用这个域名打开的。 */
  host?: string,
): Promise<{ status: number; text: string }> {
  const { promise, resolve, reject } = Promise.withResolvers<{ status: number; text: string }>();
  request(
    {
      host: '127.0.0.1',
      port,
      path,
      agent: direct,
      ...(host === undefined ? {} : { headers: { host } }),
      signal: AbortSignal.timeout(timeoutMs),
    },
    (response) => {
      text(response).then(
        (content) => resolve({ status: response.statusCode ?? 0, text: content }),
        reject,
      );
    },
  )
    .on('error', reject)
    .end();
  return promise;
}
