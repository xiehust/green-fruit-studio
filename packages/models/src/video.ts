import type { Readable } from 'node:stream';
import type { SegmentPreview, VideoMode, VideoProtocol, VideoRequest } from '@green-fruit/shared';
import type { SegmentSnapshot } from './snapshot.ts';

/** 一个视频模型能接受什么。写成数据，镜头和生成段的规则里不出现这些数字。 */
export interface VideoCapabilities {
  minSeconds: number;
  maxSeconds: number;
  maxPromptLength: number;
  maxImages: number;
  maxVideos: number;
  /** 全部参考视频加起来。 */
  maxVideoSeconds: number;
  maxAudios: number;
  /** 单段参考视频和音频的最短时长。 */
  minClipSeconds: number;
  /** 全部参考音频加起来。 */
  maxAudioSeconds: number;
  /** 全部参考文件，包括图片、视频和音频。 */
  maxFiles: number;
  /** 参考音频不能单独使用，要同时有图片或视频。 */
  audioNeedsPicture: boolean;
  /** 首帧、尾帧不能和参考图、参考视频、参考音频一起用。 */
  framesExcludeReferences: boolean;
  /** 边长、总像素或文件超过上限的由系统缩小，其余不合格的要换图。 */
  image: {
    minSide: number;
    maxSide: number;
    maxRatio: number;
    maxPixels: number | null;
    /** 要小于这么多字节。 */
    maxBytes: number;
  };
}

/** 一份素材在请求里的作用。seconds 只有视频和音频才有。 */
export interface Material {
  role: 'first_frame' | 'last_frame' | 'reference_image' | 'reference_video' | 'reference_audio';
  seconds?: number;
}

/** 素材的数量、时长和互斥。能提交时返回空数组。 */
export function checkMaterials(
  label: string,
  limits: VideoCapabilities,
  materials: readonly Material[],
): string[] {
  const of = (role: Material['role']) => materials.filter((material) => material.role === role);
  const images = of('reference_image');
  const videos = of('reference_video');
  const audios = of('reference_audio');
  const frames = [...of('first_frame'), ...of('last_frame')];
  const references = [...images, ...videos, ...audios];
  const total = (clips: Material[]) => clips.reduce((sum, clip) => sum + (clip.seconds ?? 0), 0);

  const checks: [boolean, string][] = [
    [
      limits.framesExcludeReferences && frames.length > 0 && references.length > 0,
      `${label} 的首帧、尾帧不能和参考素材一起用`,
    ],
    [of('first_frame').length > 1 || of('last_frame').length > 1, '首帧和尾帧各最多一张'],
    [images.length > limits.maxImages, `${label} 最多用 ${limits.maxImages} 张参考图`],
    [videos.length > limits.maxVideos, `${label} 最多用 ${limits.maxVideos} 段参考视频`],
    [audios.length > limits.maxAudios, `${label} 最多用 ${limits.maxAudios} 段参考音频`],
    [
      references.length > limits.maxFiles,
      `${label} 最多用 ${limits.maxFiles} 个参考文件，现在是 ${references.length} 个`,
    ],
    [
      total(videos) > limits.maxVideoSeconds,
      `${label} 的参考视频合计最多 ${limits.maxVideoSeconds} 秒`,
    ],
    [
      total(audios) > limits.maxAudioSeconds,
      `${label} 的参考音频合计最多 ${limits.maxAudioSeconds} 秒`,
    ],
    [
      [...videos, ...audios].some((clip) => (clip.seconds ?? 0) < limits.minClipSeconds),
      `${label} 的参考视频和音频每段至少 ${limits.minClipSeconds} 秒`,
    ],
    [
      limits.audioNeedsPicture && audios.length > 0 && images.length + videos.length === 0,
      `${label} 的参考音频要和图片或视频一起用`,
    ],
  ];
  return checks.filter(([broken]) => broken).map(([, problem]) => problem);
}

/** 实际用量。供应商只给用量，不给金额，按价格表换算。 */
export interface VideoUsage {
  seconds: number;
  images: number;
}

/** 一个视频模型的静态资料：能力、价格和提示词写法。不联网，接口服务也能用。 */
export interface VideoModel {
  model: string;
  label: string;
  /** 模拟的模型不花钱，费用和真实的分开算。 */
  simulated: boolean;
  /** 用哪种供应商的接口，也就是要用谁的密钥。模拟的不用，为 null。 */
  protocol: VideoProtocol | null;
  capabilities: VideoCapabilities;
  /** 生成出来的清晰度，给人看。 */
  resolution: string;
  /** 选用之后还要不要再生成更清晰的一版。直接出成片清晰度的为 null。 */
  upscale: string | null;
  /** 每秒几帧。逐帧看的时候用。 */
  frameRate: number;
  /** 提交之后还能不能取消。 */
  canCancel: boolean;
  /** 每分钟最多提交几次，上传素材也各按这个数算。没有这个限制时为 null。 */
  submitsPerMinute: number | null;
  /** 供应商的控制台：充值、看用量和生成记录。模拟的没有。 */
  consoleUrl: string | null;
  prepare(segment: SegmentSnapshot): PreparedVideo;
  /** 能用哪些生成方式，第一个是默认的。 */
  modes: readonly [VideoModeSpec, ...VideoModeSpec[]];
}
/** 一种生成方式的价格和等待情况。 */
export interface VideoModeSpec {
  mode: VideoMode;
  /** 怎么收费，给人看。 */
  priceNote: string;
  /** 要等多久，给人看。 */
  waitNote: string;
  /** 不确定供应商有没有收到时，人到哪里去找什么编号。 */
  whereToFindId: string;
  /** 以分为单位，不足一分按一分算。 */
  cents(usage: VideoUsage): number;
}
/** 模型没有这种方式时，用它默认的。 */
export const modeOf = ({ modes }: Pick<VideoModel, 'modes'>, mode: VideoMode | null) =>
  modes.find((one) => one.mode === mode) ?? modes[0];

export type PreparedVideo = Pick<SegmentPreview, 'problems' | 'notes' | 'replacements'> & {
  request: VideoRequest;
};

/** 已经处理好、要发给供应商的一份文件。 */
export interface MaterialFile {
  role: Material['role'];
  mediaId: string;
  contentType: string;
  seconds?: number;
}

export interface VideoSubmission {
  jobId: string;
  prompt: string;
  durationSeconds: number;
  aspectRatio: SegmentSnapshot['aspectRatio'];
  /** 按提示词里的编号排列。 */
  files: MaterialFile[];
  scenario: string;
  /** upload 返回的引用，和 files 一一对应。供应商不用先上传时没有。 */
  uploads?: string[];
}

export type VideoStatus =
  | { status: 'cancelled' }
  /** expiresAt：最晚到什么时候。没有期限时不填。 */
  | { status: 'queued' | 'running'; expiresAt?: Date }
  /** reason：查得到，但不是这个任务的，或者证明不了。 */
  | { status: 'not_found'; reason?: string }
  /** resultUrl 为 null 表示已经生成、也扣了费，但供应商现在不给下载地址。 */
  | { status: 'succeeded'; resultUrl: string | null; usage: VideoUsage }
  /** 供应商暂停了，等人处理，例如充值，之后会自动继续。还没有扣费。 */
  | { status: 'paused'; reason: string; expiresAt?: Date }
  /** 供应商那边已经结束，但拿不到视频，也不知道有没有扣费，要人去核对。 */
  | { status: 'unavailable'; reason: string }
  /** staleUploads：上传过的素材在供应商那边已经没有了，下次要重新上传。 */
  | { status: 'failed'; reason: string; staleUploads?: boolean };

export interface QueryContext {
  /** 我们的任务编号。 */
  jobId: string;
  /** 编号是人填的，不是供应商回答的。要能证明是同一个任务才能用，因为可能填错。 */
  isClaimed: boolean;
  /** 上一个下载链接不能用，要一个新的。 */
  freshLink: boolean;
}

/** 是哪个模型、是不是模拟的。只处理为它提交的任务，免得模拟的任务发给真实的供应商。 */
export interface VendorIdentity {
  model: string;
  simulated: boolean;
}

/** 下载到的内容。 */
export interface Download {
  content: Readable;
  /** 供应商说的文件大小，例如 Content-Length。没有说时为 null。 */
  bytes: number | null;
}

/**
 * 和供应商通信，只有后台任务进程使用。每个方法自己规定最多等多久，到时间就抛出错误。
 * submit 不能从外面中断，因为中断了也不知道供应商有没有收到。submit 的错误要分清：
 * - RejectedError：供应商明确拒绝，确定没有生成、没有扣费，再交一次也一样。
 * - RetryLaterError：这一次确定没有执行，过一会儿再交就可能成功，例如太频繁。
 * - 其他任何错误，包括超时和断线：不知道有没有收到。
 */
/**
 * received：收到过，这是它的编号。not_received：没有收到，以后也不会再建。unclear：供应商回答了，但说明不了，
 * 再问也一样。
 */
export type Receipt =
  | { state: 'received'; providerJobId: string; expiresAt?: Date }
  | { state: 'not_received' }
  | { state: 'unclear' };

export interface VideoVendor extends VendorIdentity {
  /** 隔多久查询一次。 */
  pollIntervalMs: number;
  /** 全部任务加起来，每分钟最多查询多少次。没有这个限制时不填。 */
  queriesPerMinute?: number;
  /** 等得越久查得越少，最少多久查一次。不填就一直按 pollIntervalMs。 */
  slowestPollMs?: number;
  /** 现在的密钥属于哪个账户。别的账户查不到这个账户的任务。 */
  account?: string;
  /**
   * 供应商书面保证，同一个任务重复提交只算一次。有它时，不确定有没有收到，可以在 forMs 之内
   * 自动再交，见 ADR 0006。只在同一个账户里有效，所以换了账户就不能这样做。
   */
  repeatable?: { forMs: number };
  /**
   * 建任务之前先上传素材，返回引用。这时还没有建任务，所以任何错误都表示确定没有提交。
   * 可以重复执行。
   */
  upload?(files: readonly MaterialFile[], signal: AbortSignal): Promise<string[]>;
  /** 上传过的素材不能再用了，忘掉它们。 */
  forgetUploads?(mediaIds: readonly string[]): Promise<void>;
  /** expiresAt：最晚到什么时候，过期不收费。没有期限时不填。 */
  submit(submission: VideoSubmission): Promise<{ providerJobId: string; expiresAt?: Date }>;
  query(providerJobId: string, signal: AbortSignal, context: QueryContext): Promise<VideoStatus>;
  /**
   * 问供应商有没有收到过这个任务。人取消过、又没有收到提交的回答时用，所以绝不能因此建一个会花钱的任务。
   * 问不出来的供应商不填。抛出错误表示这一次没有问到，可以再问。
   */
  askReceived?(jobId: string, signal: AbortSignal): Promise<Receipt>;
  /** 只能取消还在排队的。不能取消时抛出 RejectedError。 */
  cancel(providerJobId: string, signal: AbortSignal): Promise<void>;
  /** 链接过期时抛出 LinkExpiredError，重新查询能拿到新的。 */
  download(resultUrl: string, signal: AbortSignal): Promise<Download>;
}

/** 供应商明确拒绝，确定没有执行。message 可以直接显示。 */
export class RejectedError extends Error {}
/** 这一次确定没有执行，过一会儿自动再试。message 可以直接显示。 */
export class RetryLaterError extends Error {}
/** 账户余额不足，确定没有执行。充值之前再交多少次都一样，所以同一个供应商其余的也先停下来。 */
export class NeedsTopUpError extends RetryLaterError {}
/** 太频繁。是我们问得太多，不能说明任务有问题。 */
export class RateLimitedError extends RetryLaterError {}
/**
 * 供应商太忙，没有收下请求，但是没有写明收不收费。所以只再试有限的几次，还不行就由人决定，也不能当成一定没有扣费。
 */
export class BusyError extends Error {}
/** 要人先处理，自动重试没有用，例如下载地址不在允许的域名里。message 写明怎么办。 */
export class NeedsPersonError extends Error {}
export class LinkExpiredError extends Error {}
