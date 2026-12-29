import type { Readable } from 'node:stream';
import type { SegmentPreview, VideoRequest } from '@green-fruit/shared';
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
  /** 边长超过 maxSide 的由系统缩小，其余不合格的要换图。 */
  image: { minSide: number; maxSide: number; maxRatio: number };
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
  capabilities: VideoCapabilities;
  prepare(segment: SegmentSnapshot): PreparedVideo;
  /** 以分为单位，不足一分按一分算。 */
  cents(usage: VideoUsage): number;
}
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
}

export type VideoStatus =
  | { status: 'queued' | 'running' | 'cancelled' | 'not_found' }
  | { status: 'succeeded'; resultUrl: string; usage: VideoUsage }
  | { status: 'failed'; reason: string };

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
 * - RejectedError：供应商明确拒绝，确定没有生成、没有扣费。
 * - 其他任何错误，包括超时和断线：不知道有没有收到。
 */
export interface VideoVendor extends VendorIdentity {
  /** 隔多久查询一次。 */
  pollIntervalMs: number;
  submit(submission: VideoSubmission): Promise<{ providerJobId: string }>;
  query(providerJobId: string, signal: AbortSignal): Promise<VideoStatus>;
  /** 只能取消还在排队的。不能取消时抛出 RejectedError。 */
  cancel(providerJobId: string, signal: AbortSignal): Promise<void>;
  /** 链接过期时抛出 LinkExpiredError，重新查询能拿到新的。 */
  download(resultUrl: string, signal: AbortSignal): Promise<Download>;
}

/** 供应商明确拒绝，确定没有执行。message 可以直接显示。 */
export class RejectedError extends Error {}
export class LinkExpiredError extends Error {}
