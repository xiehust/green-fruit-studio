import { InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { type ImageRequest, type ImageVendor, NoImageError } from '../image.ts';
import { type BedrockOptions, withBedrock } from '../text/bedrock-client.ts';
import { NotConnectedError } from '../text/connection.ts';
import { explainReported, explainUnreachable, ReportedError } from '../text/failures.ts';
import type { TextErrorCode } from '../text.ts';
import { BusyError, RateLimitedError, RejectedError, RetryLaterError } from '../video.ts';

/** 最多等这么久。要比 compose.yaml 里停止时等的 3 分钟短，停止时才等得到结果。 */
const TIMEOUT_MS = 170_000;

const WORDING = {
  awsDenied:
    '服务器的 AWS 身份没有权限用这个图片模型。请在 AWS 的 IAM 控制台给它加上 bedrock:InvokeModel 权限，范围要包括这个模型和它的推理配置',
  modelNotFound:
    '没有这个图片模型，或者账号还不能用它。请到 Bedrock 控制台核对有没有开通，或者换一个图片模型',
  check: '请改一改提示词再试',
};
/** 供应商已经把模型列为要停用的，又有一段时间没有用过，就不再让这个账号用。 */
const LEGACY = /marked by provider as Legacy/i;
const LEGACY_HINT =
  '这个图片模型已经被供应商停用，或者太久没有用过，被收回了。没有出图，也没有扣费。请在“模型”页换一个图片模型';

/** 确定没有执行的错误。太忙的另外处理，过一会儿自动再试。 */
const NOT_RUN: ReadonlySet<TextErrorCode> = new Set([
  'unreachable',
  'unauthorized',
  'model_not_found',
  'rejected',
  'refused',
]);

/** Bedrock 上的 Stability 图片服务：InvokeModel，一次请求返回一张图。 */
export function createStabilityVendor(
  model: string,
  options: BedrockOptions & { timeoutMs?: number },
): ImageVendor {
  const { timeoutMs = TIMEOUT_MS, ...connection } = options;
  return {
    model,
    simulated: false,
    async generate(request) {
      const timeout = AbortSignal.timeout(timeoutMs);
      let body: Uint8Array;
      try {
        body = await withBedrock(connection, async (client) => {
          const response = await client.send(
            new InvokeModelCommand({
              modelId: model,
              contentType: 'application/json',
              accept: 'application/json',
              body: JSON.stringify(bodyOf(request)),
            }),
            { abortSignal: timeout },
          );
          return response.body;
        });
      } catch (error) {
        throw explain(error, connection.key === null, timeout.aborted);
      }
      return { image: readImage(body) };
    },
  };
}

/** 见 https://docs.aws.amazon.com/bedrock/latest/userguide/stable-image-services.html */
function bodyOf(request: ImageRequest): Record<string, unknown> {
  const { operation, prompt, avoid, seed, strength, stylePreset, aspectRatio, search } = request;
  return {
    image: Buffer.from(request.images[0] ?? []).toString('base64'),
    prompt,
    ...(avoid ? { negative_prompt: avoid } : {}),
    seed,
    output_format: 'png',
    ...(stylePreset ? { style_preset: stylePreset } : {}),
    ...(operation === 'sheet' ? { control_strength: strength } : {}),
    ...(operation === 'place' ? { fidelity: strength, aspect_ratio: aspectRatio } : {}),
    ...(operation === 'recolor' ? { select_prompt: search } : {}),
  };
}

/** 换成 ImageVendor 约定的几种错误。原文可能带着请求头，不能放进去。 */
function explain(error: unknown, awsIdentity: boolean, isTimeout: boolean): Error {
  if (error instanceof NotConnectedError) {
    return new RetryLaterError(explainUnreachable(error.cause).hint);
  }
  if (error instanceof ReportedError) {
    if (LEGACY.test(error.text)) return new RejectedError(LEGACY_HINT);
    const context = { started: false, awsIdentity, isBedrock: true, wording: WORDING };
    const { code, hint } = explainReported(error, context);
    if (code === 'rate_limited') {
      // 429 是账号的额度，请求被拒绝，没有执行。503 是供应商自己忙，官方只写“暂时处理不了”，没有写收不收费。
      const isLimited = error.status === 429 || error.codes.includes('ThrottlingException');
      return isLimited
        ? new RateLimitedError('供应商限流：这个账号用得太快，或者额度不够（错误码 429）')
        : new BusyError('供应商太忙，没有收这次请求（错误码 503）');
    }
    return NOT_RUN.has(code) ? new RejectedError(hint) : new Error(hint);
  }
  return new Error(isTimeout ? '等了很久没有收到供应商的回答' : '连接中途断开，没有收到图片');
}

const FILTERED: [RegExp, string][] = [
  [/filter.*prompt/i, '供应商的内容审核没有通过提示词'],
  [/filter.*output/i, '供应商的内容审核没有通过画出来的图'],
  [/filter.*input/i, '供应商的内容审核没有通过参考图'],
];

/** 收到回答就是执行过了，所以读不出图时，都当作可能已经扣费。 */
function readImage(body: Uint8Array): Uint8Array {
  let answer: { finish_reasons?: unknown; images?: unknown };
  try {
    answer = JSON.parse(Buffer.from(body).toString('utf8'));
  } catch {
    throw new NoImageError('供应商的回答读不出来');
  }
  const [reason] = Array.isArray(answer?.finish_reasons) ? answer.finish_reasons : [];
  if (reason) {
    const known = FILTERED.find(([pattern]) => pattern.test(String(reason)))?.[1];
    throw new NoImageError(known ? `${known}，请改一改再出` : '供应商没有画成，可以再试一次');
  }
  const [image] = Array.isArray(answer?.images) ? answer.images : [];
  if (typeof image !== 'string' || image === '') throw new NoImageError('供应商的回答里没有图');
  return Buffer.from(image, 'base64');
}
