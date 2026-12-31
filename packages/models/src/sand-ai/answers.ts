import { NotConnectedError, RefusedError } from '../text/connection.ts';
import {
  type MaterialFile,
  NeedsTopUpError,
  type QueryContext,
  RateLimitedError,
  RejectedError,
  RetryLaterError,
  type VideoStatus,
  type VideoSubmission,
} from '../video.ts';
import type { Answer, SandAiRequest } from './request.ts';

/** 发一次请求。密钥和地址已经定好。 */
export type Ask = (request: SandAiRequest) => Promise<Answer>;

/** 供应商的编号：没有前导零的正整数，按文字保存。 */
export const ID = /^[1-9]\d{0,18}$/;

export const REFUSED = '供应商的接口地址不能访问，请检查服务器的网络和 SAND_AI_BASE_URL';

/** 没有连上时，确定没有发出去，可以再试。连上之后才断开的，不知道结果。 */
export function explainFailure(error: unknown): unknown {
  if (error instanceof NotConnectedError) return new RetryLaterError('连不上供应商');
  if (!(error instanceof RefusedError)) return error;
  if (error.refusal === 'web_page') return new Error('供应商返回的是网页，不是接口的回答');
  // 请求已经发到了对方的服务器，只是它要我们去别处。有没有执行说不准。
  if (error.refusal === 'redirect') return new RedirectedError('供应商要求跳转到别处，没有跟过去');
  return new RejectedError(REFUSED);
}
export class RedirectedError extends Error {}

/** 每个错误码给人看的说明。供应商的原文可能带着请求内容，不显示。 */
const HINTS: Record<string, string> = {
  invalid_api_key: '密钥无效或已经停用，请管理员重新填写',
  organization_banned: '这个 Sand.ai 账户已经停用，请到官方控制台查看',
  permission_denied: '这个账户还没有开通这个视频模型，请到 Sand.ai 开放平台的控制台开通',
  insufficient_credits: 'Sand.ai 账户余额不足，请充值后再提交',
  content_policy_violation: '内容审核不通过，请修改描述或参考图。认为误判可以到官方控制台申请复核',
  model_not_supported: '供应商说不支持这个模型',
  invalid_parameter: '供应商说参数不对',
  invalid_request: '供应商说请求格式不对',
  invalid_image: '供应商说图片不合要求，请换图后重新定稿',
  image_too_large: '供应商说图片太大，请换图后重新定稿',
  rate_limit_exceeded: '供应商限制了频率',
  internal_error: '供应商内部错误',
  service_unavailable: '供应商暂时不可用',
  generation_failed: '生成失败',
  generation_timeout: '供应商处理超时',
  invalid_reference_media: '供应商说参考素材不合要求',
  user_duration_unsupported: '供应商说提示词里的时长不支持',
  user_aspect_ratio_unsupported: '供应商说提示词里的画幅不支持',
  material_duration_unsupported: '供应商说参考素材的时长不支持',
  material_aspect_ratio_unsupported: '供应商说参考素材的宽高比不支持',
  asset_not_found: '素材在供应商那边已经清掉，重新提交时会自动重新上传',
  image_unavailable: '供应商读不到参考图，请重新提交一次',
  media_unavailable: '供应商读不到参考素材，请重新提交一次',
  payload_too_large: '供应商说请求太大',
  material_source_unresolved: '供应商说不清楚该从哪份参考素材取时长或宽高比',
  batch_expired: '到了最晚的时间也没有做完，急用时可以改用实时',
  // 上传接口的错误码是数字。
  '00001': '密钥无效或已经停用，请管理员重新填写',
  '00002': '这个 Sand.ai 账户已经停用，请到官方控制台查看',
  '00003': '供应商没有收下素材，可能是内容审核不通过',
  '00200': '供应商不支持这种素材格式',
  '00202': '供应商说素材的内容、尺寸或时长不合要求',
  '00204': '供应商说素材太大',
  '00006': '供应商暂时不可用',
  '00009': '供应商限制了上传频率',
};

export function describe({
  code,
  status,
  details,
}: Pick<Answer, 'code' | 'status' | 'details'>): string {
  // 错误码和字段名也是供应商写的，可能带着请求内容，所以只显示认识的，其余只写状态码。
  const hint = HINTS[code];
  const fields = [...Object.keys(details), details.field].flatMap(
    (field) => /^(parts\[\d{1,2}\]|duration|aspectRatio|resolution)/.exec(String(field))?.[1] ?? [],
  );
  const known = hint ? code : status >= 400 ? `HTTP ${status}` : '没有认识的原因';
  return `${hint ?? '供应商返回了错误'}（${[known, ...new Set(fields)].join('，')}）`;
}

/** 建任务的参数。实时和批量相同。 */
export const toBody = (
  model: string,
  { jobId, prompt, durationSeconds, aspectRatio, files, uploads = [] }: VideoSubmission,
) => {
  if (uploads.length !== files.length) throw new RejectedError('素材没有全部上传');
  return {
    model,
    parts: [
      { type: 'text', text: prompt },
      ...files.map(({ role }, index) => toPart(role, uploads[index] ?? '')),
    ],
    duration: durationSeconds,
    aspectRatio,
    resolution: '1080p',
    // 默认会扩写提示词，台词和镜头就可能被改写。
    enhancePrompt: false,
    generateAudio: true,
    // 原样保存，查询时原样返回。人填编号时，靠它核对是不是同一个任务。里面只有我们的任务编号。
    safetyIdentifier: jobId,
  };
};

const toPart = (role: MaterialFile['role'], assetId: string) => {
  if (role === 'reference_image') return { type: role, image: { assetId } };
  if (role === 'reference_audio') return { type: role, audio: { assetId } };
  if (role === 'reference_video') return { type: role, video: { assetId } };
  throw new RejectedError('Sand.ai 的这个接口不支持首帧和尾帧');
};

const TOP_UP =
  'Sand.ai 账户余额不足，先停在这里，没有交上去，也没有扣费。充值之后几分钟内会自动继续；停得太久，或者内容、价格变了，会先问你。不想等可以取消';

/** 建任务时的错误。4xx 都是在建任务之前拒绝的；5xx 时官方要求不要自动重发。 */
export function submitError(answer: Answer): Error {
  const { status } = answer;
  if (status === 429) return new RateLimitedError(describe(answer));
  if (answer.code === 'insufficient_credits') return new NeedsTopUpError(TOP_UP);
  if (status >= 400 && status < 500 && status !== 408) return new RejectedError(describe(answer));
  return new Error(describe(answer));
}

/** 上传时还没有建任务，所以除了内容本身有问题，都可以过一会儿再试。 */
export function uploadError(answer: Answer): Error {
  const { status } = answer;
  if (status === 429) return new RateLimitedError(describe(answer));
  const isTemporary = status === 408 || status >= 500;
  return isTemporary ? new RetryLaterError(describe(answer)) : new RejectedError(describe(answer));
}

/** 标识对不上的任务，每个只记一次日志，不然每次查询都会记。 */
const warned = new Set<string>();

/**
 * 人填的编号查到的是不是这个任务，不是时返回原因。不管成功、失败还是取消都要先核对：
 * 同一晚提交的几个视频很像，人看错一行就会填成别的，把别人的视频和费用记过来。
 *
 * 供应商自己给的编号不会错，所以总是通过。标识对不上，只能说明接口和文档写的不一样，
 * 不能因此丢掉已经付费的结果。
 */
export function notOurs(
  { safetyIdentifier }: Record<string, unknown>,
  { jobId, isClaimed }: QueryContext,
): string | null {
  if (safetyIdentifier === jobId) return null;
  const isWritten = typeof safetyIdentifier === 'string' && safetyIdentifier !== '';
  if (!isClaimed) {
    if (isWritten && !warned.has(jobId)) {
      warned.add(jobId);
      console.warn(`任务 ${jobId} 的标识和供应商返回的不一样，编号是供应商给的，照常使用`);
    }
    return null;
  }
  if (isWritten) return '这是另一个视频的编号';
  // 例如在官方网页上生成的视频，不会带着我们的标识。
  return '供应商那里没有写明这个编号属于哪个任务，证明不了是同一个视频，没有取回';
}

/** 查询失败，只是这一次没有查到。 */
export const queryError = (answer: Answer): Error =>
  answer.status === 429 ? new RateLimitedError(describe(answer)) : new Error(describe(answer));

export function toStatus(body: Record<string, unknown>): VideoStatus {
  switch (body.status) {
    case 'queued':
      return { status: 'queued' };
    case 'processing':
      return { status: 'running' };
    case 'canceled':
      return { status: 'cancelled' };
    case 'failed': {
      const error = (body.error ?? {}) as { code?: unknown };
      const code =
        typeof error.code === 'string' && /^\w{1,60}$/.test(error.code) ? error.code : '';
      if (code === 'generation_canceled') return { status: 'cancelled' };
      return {
        status: 'failed',
        reason: describe({ code, status: 200, details: {} }),
        // 旧的素材编号不能再用，下次要重新上传。
        ...(code === 'asset_not_found' ? { staleUploads: true } : {}),
      };
    }
    case 'succeeded': {
      const output = (body.output ?? {}) as { videoUrl?: unknown; duration?: unknown };
      const { details } = (body.usage ?? {}) as { details?: { inputVideoDuration?: unknown } };
      const videoSeconds = details?.inputVideoDuration;
      return {
        status: 'succeeded',
        resultUrl: typeof output.videoUrl === 'string' ? output.videoUrl : null,
        // 按生成的整数秒计费。没有给时不能当成 0，由后台按请求的时长结算。
        usage: {
          seconds: Number(output.duration ?? 0),
          images: 0,
          // null 是有参考视频、但没有按它收费。没有这一项时，由后台按请求的结算。
          ...(videoSeconds === null ? { videoSeconds: 0 } : {}),
          ...(typeof videoSeconds === 'number' ? { videoSeconds } : {}),
        },
      };
    }
    default:
      throw new Error('供应商返回了不认识的状态');
  }
}
