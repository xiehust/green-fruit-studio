import type { MinimaxSite } from '@green-fruit/shared';
import { type Answer, askServer, type SandAiRequest as ServerRequest } from '../sand-ai/request.ts';
import type { ModelRuntime } from '../sand-ai/settings.ts';
import { NotConnectedError, RefusedError } from '../text/connection.ts';
import { NeedsTopUpError, RateLimitedError, RejectedError, RetryLaterError } from '../video.ts';

/**
 * MiniMax 的错误码。出错时 HTTP 状态码常常仍然是 200，错误写在 base_resp.status_code 里；两个站点的错误码一样。
 * 官方的 status_msg 可能带着请求内容，不显示也不保存。
 */
type Kind = 'limited' | 'poor' | 'rejected';
const CODES: Record<number, [Kind, string]> = {
  1002: ['limited', '供应商限制了频率'],
  1039: ['limited', '供应商限制了频率'],
  1041: ['limited', '供应商限制了同时的连接数'],
  1045: ['limited', '供应商限制了同时进行的任务数'],
  2045: ['limited', '供应商说请求增加得太快'],
  2046: ['limited', '供应商说用量增加得太快'],
  2047: ['limited', '供应商说连接增加得太快'],
  1008: ['poor', 'MiniMax 账户余额不足'],
  2053: ['poor', 'MiniMax 账户的积分不足'],
  1004: ['rejected', '密钥无效，或者选错了站点：国内站和国际站的密钥不能混用。请管理员重新填写'],
  2049: ['rejected', '密钥无效，或者选错了站点：国内站和国际站的密钥不能混用。请管理员重新填写'],
  2056: ['rejected', '这是订阅套餐的密钥，这段时间的额度用完了。请换成按量付费的密钥'],
  2057: ['rejected', '供应商说这个接口要用订阅套餐的密钥，现在填的不是'],
  2061: ['rejected', '你的 MiniMax 套餐不能用这个模型。请换成按量付费的密钥'],
  2062: ['rejected', '超出了 MiniMax 订阅套餐的速率限制。请换成按量付费的密钥'],
  2067: ['rejected', '你的 MiniMax 套餐额度用完了。请换成按量付费的密钥'],
  2068: ['rejected', '你的 MiniMax 套餐不能用这个模型。请换成按量付费的密钥'],
  1026: ['rejected', '内容审核不通过，请修改写的内容'],
  1042: ['rejected', '台词里看不见的字符太多，请重新输入'],
  2013: ['rejected', '供应商说参数不对'],
  20132: ['rejected', '供应商说没有这个音色，请给角色换一个'],
  2014: ['rejected', '供应商说台词是空的'],
  2022: ['rejected', '供应商说没有这个模型，或者账号没有开通'],
  2042: ['rejected', '这个账号不能用这个音色，请给角色换一个'],
  2043: ['rejected', '这个模型不支持这个音色，请给角色换一个'],
  2054: ['rejected', '供应商说没有这个音色，请给角色换一个'],
  2069: ['rejected', '供应商已经下线了这个模型'],
};
/** 做出来的声音或图没有通过审核，所以没有给。图片写明不收费，声音没有写。 */
export const OUTPUT_BLOCKED = 1027;

/** 发一次请求。返回时，请求是成功的，或者错误码是 passes 里的。别的都抛出，分法和 VideoVendor.submit 一样。 */
export async function askMinimax(
  { minimax, ...runtime }: Pick<ModelRuntime, 'minimax' | 'allowedHosts' | 'resolve'>,
  { site, key }: { site: MinimaxSite; key: string },
  request: ServerRequest,
  {
    passes = [],
    hasCode = true,
  }: {
    passes?: readonly number[];
    /** 成功时也写着错误码 0。出图的接口照 OpenAI 的写法，成功时没有。 */
    hasCode?: boolean;
  } = {},
): Promise<{ body: Record<string, unknown>; code: number }> {
  const answer = await askServer(runtime, { baseUrl: minimax.baseUrls[site], key }, request).catch(
    (error) => {
      if (error instanceof NotConnectedError) throw new RetryLaterError('连不上 MiniMax');
      if (!(error instanceof RefusedError)) throw error;
      // 这两种，请求已经送到对方那里了，有没有执行说不准。
      if (error.refusal === 'web_page') throw new Error('回答是一个网页，不是接口的回答');
      if (error.refusal === 'redirect') throw new Error('对方要转到别的地址，没有跟过去');
      throw new RejectedError('MiniMax 的接口地址不能访问，请检查这台电脑的网络');
    },
  );
  const code = codeOf(answer) ?? (answer.ok && !hasCode ? 0 : null);
  if (code !== null && (code === 0 ? answer.ok : passes.includes(code))) {
    return { body: answer.body, code };
  }
  throw explain(answer, code);
}

function codeOf({ body }: Answer): number | null {
  const { status_code: code } = (body.base_resp ?? {}) as { status_code?: unknown };
  if (Number.isSafeInteger(code)) return code as number;
  // 出图的接口写在说明的最后，例如“insufficient balance (1008)”。只取这几个数字。
  const { message } = (body.error ?? {}) as { message?: unknown };
  const written = typeof message === 'string' && /\((\d{3,6})\)\s*$/.exec(message)?.[1];
  return written ? Number(written) : null;
}

function explain({ status, body }: Answer, code: number | null): Error {
  const known = code === null ? undefined : CODES[code];
  if (known) {
    const [kind, hint] = known;
    const message = `${hint}（${code}）`;
    if (kind === 'limited') return new RateLimitedError(message);
    return kind === 'poor' ? new NeedsTopUpError(message) : new RejectedError(message);
  }
  const { generated_images: made } = (body.usage ?? {}) as { generated_images?: unknown };
  // 出图的接口写明一张都没有画成，官方说只对成功的收费。
  if (code && made === 0) return new RejectedError(`供应商没有画成，没有扣费（${code}）`);
  if (code) return new Error(`供应商出错了（${code}）`);
  // 在到达模型之前就被挡下的，没有执行。
  if (status === 401 || status === 403) {
    return new RejectedError(`密钥无效，或者选错了站点。请管理员重新填写（HTTP ${status}）`);
  }
  if (status === 429) return new RateLimitedError('供应商限制了频率（HTTP 429）');
  return new Error(`供应商的回答读不出来（HTTP ${status}）`);
}
