import type { Readable } from 'node:stream';
import type {
  RequestMaterial,
  SegmentPreview,
  VideoMode,
  VideoProtocol,
  VideoRequest,
} from '@green-fruit/shared';
import type { SegmentSnapshot } from './snapshot.ts';
import type { SoundSpec } from './sound.ts';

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
  role:
    | 'first_frame'
    | 'last_frame'
    | 'reference_image'
    | 'reference_video'
    | 'reference_audio'
    /** 原样留在成片里的声音，模型只画画面。 */
    | 'source_audio'
    /** 开场图做成的静止视频，第一帧照它，后面由模型接着画。 */
    | 'source_video';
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
  /** 参考视频按多少秒收费，没有收的是 0。供应商没有说时不写。 */
  videoSeconds?: number;
}

/** 要发这些素材时，该有多少用量，报价用。参考视频只有白模，和视频等长。 */
export const usageOf = (
  seconds: number,
  materials: readonly Pick<RequestMaterial, 'kind'>[],
): VideoUsage => ({
  seconds,
  images: materials.filter(({ kind }) => kind === 'image').length,
  videoSeconds: materials.some(({ kind }) => kind === 'video') ? seconds : 0,
});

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
  /** 会真的生成，但不收钱，例如自部署的。价格都是 0，不用付费的确认，但同样要防止重复提交。 */
  free: boolean;
  /** 每次提交要换一个随机种子，见 withSeed。 */
  picksSeed?: true;
  /** 成片实际多少秒，和请求的差得多时才写，例如只能做某些帧数的。检查收到的文件时用。 */
  outputSeconds?(requested: number): number;
  /** 整段配音原样留在成片里的模型，录音怎么准备。 */
  lockedSound?: {
    /** 后面多补多长的静音。 */
    tailMs: number;
    /** 每秒多少个采样。大小有限制的，长的用低一些的。seconds 是连同补的静音一共多长。 */
    sampleRate(seconds: number): number;
  };
  /**
   * 配音只有模拟的提示音时怎么办。sent：照样发给它。spoken：不发，它照提示词自己念台词。silent：不发，做出来的没有
   * 声音，因为它自己念的时候会把画面的说明也念出来。
   */
  withoutVoice: 'sent' | 'spoken' | 'silent';
  /** 看英文的拍摄说明。不看的，写没写、改没改都不影响它。 */
  readsEnglish?: true;
  /**
   * 能从选好的开场图开始拍，见 ADR 0035。不能的没有，whyNoOpenings 写着为什么。
   */
  opensFrom?: true;
  whyNoOpenings?: string;
  /** 不用配音，照一段标准音把台词和画面一次拍出来，见 ADR 0032。不能的没有。 */
  speaks?: true;
  /** 能给拍好的视频补现场声，也能给地点做环境声。不能的没有。 */
  sound?: SoundSpec;
  prepare(segment: SegmentSnapshot, options?: PrepareOptions): PreparedVideo;
  /** 能用哪些生成方式，第一个是默认的。 */
  modes: readonly [VideoModeSpec, ...VideoModeSpec[]];
}
export interface PrepareOptions {
  /** 不把配音发给模型，例如只是模拟的提示音。见 VideoModel.withoutVoice。 */
  withoutSpeech?: boolean;
}
/** 一种生成方式的价格和等待情况。 */
export interface VideoModeSpec {
  mode: VideoMode;
  /** 怎么收费，给人看。 */
  priceNote: string;
  /** 要等多久，给人看。 */
  waitNote: string;
  /** 不确定供应商有没有收到时，人到哪里去找什么编号。没有地方能找时为空。 */
  whereToFindId: string;
  /** 以分为单位，不足一分按一分算。 */
  cents(usage: VideoUsage): number;
}
/** 模型没有这种方式时，用它默认的。 */
export const modeOf = ({ modes }: Pick<VideoModel, 'modes'>, mode: VideoMode | null) =>
  modes.find((one) => one.mode === mode) ?? modes[0];

export type PreparedVideo = Pick<SegmentPreview, 'problems' | 'notes' | 'replacements'> & {
  request: VideoRequest;
  /**
   * 整段没有台词，又只有写了英文才拍得出声音的模型：isHeard 是会不会有动作和环境的声音，missing 是没有时还缺什么。别的
   * 情况为 null。
   */
  ownSound: { isHeard: boolean; missing: string[] } | null;
  /** 哪几个镜头真的用了英文的拍摄说明。写了但是对不上、不能用的不在里面。 */
  inEnglish: string[];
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
  /** 随机种子。只有自己选种子的模型才有，见 withSeed。 */
  seed?: number;
  /** upload 返回的引用，和 files 一一对应。供应商不用先上传时没有。 */
  uploads?: string[];
  /**
   * 不拍新的，给这个视频重做声音：画面全部保留，声音只重做 kept 以外的地方。files 里是视频里的一帧。voice 是照着谁的
   * 声音说，有它时整条都重做。
   */
  redo?: {
    video: MaterialFile;
    frames: number;
    kept: { startMs: number; endMs: number }[];
    voice?: MaterialFile;
  };
  /** 自己部署的机器确实开着，马上要把素材传过去。只用来更新界面，不能抛出错误。 */
  onReady?: () => Promise<void>;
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
  /**
   * 查不到就是没有了，不用人去核对有没有扣费：不收钱，而且重新启动就会清空记录。写的是给人看的原因。连续几次都
   * 查不到才算，免得把一时的差错当成没有了。没有这一项的，查不到时标为状态不明，由人决定。
   */
  lostReason?: string;
  /**
   * 一直没有进展时，等多久就不再等。submit：还没有交出去的。query：交出去之后一直查不到的，不管是连不上还是一直
   * 出错。不填就一直等，由人决定。只有不收钱、随时可能关掉的才填，例如自部署的：再等也没有结果，结束了也不会再扣费。
   */
  giveUpAfterMs?: { submit: number; query: number };
  /** 开始生成之后，这么久还没有结果就不正常了，让人决定还等不等。不填就按最晚时间算。 */
  overdueAfterMs?: number;
  /** 给拍好的视频重做声音，现在交不交得上去。不能时抛出原因。不能重做声音的没有。 */
  checkRedo?(): Promise<void>;
  /** expiresAt：最晚到什么时候，过期不收费。没有期限时不填。 */
  submit(submission: VideoSubmission): Promise<{ providerJobId: string; expiresAt?: Date }>;
  query(providerJobId: string, signal: AbortSignal, context: QueryContext): Promise<VideoStatus>;
  /** 已经开始生成的也能取消。不填就只能取消还在排队的。 */
  cancelsRunning?: boolean;
  /** 不能取消时抛出 RejectedError。 */
  cancel(providerJobId: string, signal: AbortSignal): Promise<void>;
  /** 链接过期时抛出 LinkExpiredError，重新查询能拿到新的。 */
  download(resultUrl: string, signal: AbortSignal): Promise<Download>;
}

/** 查询时连不上，也就取消不了。message 可以直接显示。 */
export class UnreachableError extends Error {}
/** 供应商明确拒绝，确定没有执行。message 可以直接显示。 */
export class RejectedError extends Error {}
/** 这一次确定没有执行，过一会儿自动再试。message 可以直接显示。 */
export class RetryLaterError extends Error {}
/** 自己部署的机器没有开，或者还在启动，确定没有交出去。 */
export class MachineOffError extends RetryLaterError {}
/** 账户余额不足，确定没有执行。充值之前再交多少次都一样，所以同一个供应商其余的也先停下来。 */
export class NeedsTopUpError extends RetryLaterError {}
/** 太频繁。是我们问得太多，不能说明任务有问题。 */
export class RateLimitedError extends RetryLaterError {}
/** 要人先处理，自动重试没有用，例如下载地址不在允许的域名里。message 写明怎么办。 */
export class NeedsPersonError extends Error {}
export class LinkExpiredError extends Error {}
