import { z } from 'zod';
import { type Budget, fingerprintSchema } from './jobs.ts';
import type { ShotLink } from './shots.ts';
import { isPaidModel, type VideoMode, videoModelSchema, videoModeSchema } from './video-models.ts';

/** 一次最多选这么多段。一集一般不超过 60 个镜头。 */
export const BATCH_SEGMENTS_MAX = 300;
/** 一次最多提交这么多个任务，配音和视频都算。 */
export const BATCH_JOBS_MAX = 1000;
/** 每段一次最多出几个候选。 */
export const BATCH_CANDIDATES_MAX = 3;

const segmentIds = z.array(z.uuid()).max(BATCH_SEGMENTS_MAX);

/** 给哪些镜头做：一集、一场，或者选中的几段。 */
export const batchScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('episode'), id: z.uuid() }),
  z.strictObject({ kind: z.literal('scene'), id: z.uuid() }),
  z.strictObject({ kind: z.literal('segments'), ids: segmentIds.min(1, '请至少选一段') }),
]);
export type BatchScope = z.infer<typeof batchScopeSchema>;

const batchFields = {
  scope: batchScopeSchema,
  /** 补齐配音：没有能用的配音的台词。用着录音的不动。 */
  speech: z.boolean().default(true),
  /** 补齐视频：还没有候选的段。 */
  video: z.boolean().default(true),
  /**
   * 只拍选好开场图的，从它开始（ADR 0035），没有选的不管。照别的图、照老办法拍过的也再拍一个，照现在这张拍过的不拍。
   */
  fromOpenings: z.boolean().default(false),
  /**
   * 这一次不用开场图：主人选过的镜头也照老办法拍，他选的那张和镜头上的“从开场图开始”都不动。网页上没有这一项，agent 平常都填。
   */
  withoutOpenings: z.boolean().default(false),
  /** 可能过期的也再做一个。不勾的话只列出来，不做。 */
  remakeExpired: z.boolean().default(false),
  /** 每段出几个候选。 */
  candidates: z.int().min(1).max(BATCH_CANDIDATES_MAX).default(1),
  /** 这一次统一用的视频模型。null 表示按每段现在的设置，不会改掉每段的设置。 */
  videoModel: videoModelSchema.nullable().default(null),
  /** 这一次统一用的生成方式。null 表示按作品默认的；模型没有这种方式时，用它自己的。 */
  mode: videoModeSchema.nullable().default(null),
  /** 勾掉的段，配音和视频都不做。 */
  exclude: segmentIds.default([]),
};
/** 要一份报价。只算，不提交。 */
export const batchQuoteSchema = z.strictObject(batchFields);
export type BatchOptions = z.input<typeof batchQuoteSchema>;
/** 在报价框里选的做法，每一项都有值。 */
export type BatchChoice = Omit<
  z.output<typeof batchQuoteSchema>,
  'scope' | 'exclude' | 'withoutOpenings'
>;
/** 提交一批。选项要和报价时的一样，再带上报价的指纹；内容、价格或已有的任务变了，就一个都不提交。 */
export const batchSubmissionSchema = z.strictObject({
  ...batchFields,
  requestId: z.uuid(),
  fingerprint: fingerprintSchema,
});
export type BatchSubmission = z.input<typeof batchSubmissionSchema>;

/**
 * 去哪里处理。id 是对应的造型、地点、角色或任务；held 是作品里余额不足停下的，id 是作品。为 null 时在镜头
 * 页上，或者“模型”页。
 */
export interface BatchPlace {
  kind:
    | 'shot'
    | 'english'
    | 'speech'
    | 'previz'
    | 'job'
    | 'held'
    | 'look'
    | 'location'
    | 'character'
    /** 角色的标准音，id 是作品的编号。 */
    | 'voice'
    | 'models';
  id: string | null;
}
export interface BatchReason {
  text: string;
  place: BatchPlace;
  /** 说的是哪个镜头。整段的问题写第一个。 */
  shotId: string;
}

interface BatchSegment {
  segmentId: string;
  sceneId: string;
  /** 例如“第 1 场 · 旧站台”。 */
  sceneLabel: string;
  /** 这一段的镜头，按先后。 */
  shots: ShotLink[];
}

export interface BatchVideo {
  model: string;
  modelLabel: string;
  simulated: boolean;
  /** 真的生成，但不收钱，例如用自己部署的模型。 */
  free: boolean;
  mode: VideoMode;
  modeLabel: string;
  seconds: number;
  /** 参考图几张。 */
  images: number;
  /** 照着第几版白模拍。不带的为 null。 */
  previz: number | null;
  /** 从第几张开场图开始拍，选了之后变了什么。不是这样拍的为 null。 */
  opening: { number: number; changes: string[] } | null;
  candidates: number;
  /** 一个候选的钱，等于 lengthCents、previzCents 和 imageCents 相加。 */
  cents: number;
  /** 按时长算的部分。 */
  lengthCents: number;
  /** 带着的白模另外收的部分。 */
  previzCents: number;
  /** 参考图另外收的部分。 */
  imageCents: number;
  priceNote: string;
  /** 已有的候选可能过期，这是再做一个。 */
  remake: boolean;
}

/** 一段要配的台词。各人的音色有真有假，所以一段里可能两种都有。 */
export interface BatchSpeech {
  lines: number;
  characters: number;
  cents: number;
  /** 里面会真的花钱的。voices 是用哪几个音色，换了要让主人看到。 */
  real: { lines: number; cents: number; voices: string[] };
}

/** 这一次能做的一段。 */
export interface BatchItem extends BatchSegment {
  /** 没有被勾掉。 */
  included: boolean;
  /** 不用配时为 null。 */
  speech: BatchSpeech | null;
  video: BatchVideo | null;
  /** 还缺配音，这一次只做配音。配音好了之后要再来报一次价，不会自动接着做。 */
  videoLater: boolean;
  /** 这一段一共多少钱，几个候选都算上。 */
  cents: number;
  /** 提交之前要知道的事，例如配音只是模拟的提示音。 */
  warnings: BatchWarning[];
}

/** speechShotId：去哪个镜头的配音那里能改好。没有要改的为 null。 */
export interface BatchWarning {
  text: string;
  speechShotId: string | null;
}

/** 不能做的一段。同一段可能一部分台词能配，一部分不能，那时两边都有它。 */
export interface BatchBlocked extends BatchSegment {
  reasons: BatchReason[];
}

/**
 * 这一范围里的一段，写的都和报价的选项无关：换了选项它不变，变了就是别处改过。界面靠它分清新的价格是主人自己
 * 选出来的，还是别处改出来的。
 */
export interface BatchBasis {
  segmentId: string;
  shots: ShotLink[];
  /** 这一段自己用的视频模型，没有另选时是作品默认的。 */
  modelLabel: string;
  /** 作品默认的生成方式。 */
  mode: VideoMode;
  /** 除了上面两样，会影响能不能做、要多少钱的全部内容的指纹。 */
  fingerprint: string;
  /** 画面、台词和定稿的指纹，不管影不影响价格。用来提醒内容刚在别处改过。时长和配音不在里面。 */
  contentFingerprint: string;
}

/** 一类花费的合计。模拟和真实分开。 */
export interface BatchTotal {
  jobs: number;
  speechCents: number;
  videoCents: number;
  /** 视频里参考图另外收的部分，已经算在 videoCents 里。 */
  imageCents: number;
  cents: number;
  /** 提交之后预算还剩多少。没有设置上限时为 null，小于 0 就是不够。 */
  leftCents: number | null;
}

export interface BatchQuote {
  workId: string;
  /** 能做的，按先后，包括勾掉的。 */
  items: BatchItem[];
  blocked: BatchBlocked[];
  /** 选过开场图、本来会从它开始拍，因为 withoutOpenings 没有用的镜头。包括这一次做不了的。 */
  skippedOpenings: ShotLink[];
  /** 范围里的每一段，不管这一次做不做。 */
  basis: BatchBasis[];
  /** 已经有了、不用做的有几段。 */
  done: number;
  /** 已经有候选、但可能过期的段有几个。没有勾“也再做一个”时用来提醒。 */
  expired: number;
  /** 只算没有勾掉的。 */
  simulated: BatchTotal;
  real: BatchTotal;
  budget: Budget;
  /** 真实的视频要多少分钟才能全部交给供应商，按它每分钟的上限估计。不限制时为 null。 */
  submitMinutes: number | null;
  /** 提交时带上。没有能做的时为 null。 */
  fingerprint: string | null;
  /** 这几段最近的提交，用来认出没收到回答的那次其实成功了。 */
  recent: { requestId: string }[];
  /** 还有任务在排队的提交，可以取消。 */
  queued: BatchProgress[];
}

/** 没有勾掉的里面，有没有收费的。自己的机器和模拟的不算。有一个，整份就要有预算上限，agent 提的还要主人批准。 */
export const isPaidBatch = ({ items }: Pick<BatchQuote, 'items'>): boolean =>
  items.some((item) => item.included && paidPartsOf(item).length > 0);

/** 收费的是哪几个，例如“镜头 2、5 的视频（MAGI-2）”。没有时为空。 */
export function describePaidItems({ items }: Pick<BatchQuote, 'items'>): string {
  const parts = items.flatMap((item) =>
    item.included
      ? paidPartsOf(item).map((what) => ({ what, numbers: item.shots.map(({ number }) => number) }))
      : [],
  );
  return [...Map.groupBy(parts, ({ what }) => what)]
    .map(([what, own]) => {
      const numbers = own.flatMap((part) => part.numbers);
      const more = numbers.length > PAID_SHOWN ? `等 ${numbers.length} 个镜头` : '';
      return `镜头 ${numbers.slice(0, PAID_SHOWN).join('、')}${more} 的${what}`;
    })
    .join('，');
}
const PAID_SHOWN = 10;
const paidPartsOf = ({ speech, video }: BatchItem): string[] => [
  ...(speech && speech.real.lines > 0 ? ['配音'] : []),
  ...(video && isPaidModel(video) ? [`视频（${video.modelLabel}）`] : []),
];

/** 一次提交做到哪里了。 */
export interface BatchProgress {
  requestId: string;
  workId: string;
  createdAt: string;
  jobs: number;
  speech: number;
  video: number;
  /** 现场声和环境声。 */
  sound: number;
  simulated: boolean;
  /** 真的生成的，全部是用自己部署的模型做的，不收钱。 */
  free: boolean;
  /** 还在排队，可以取消。 */
  queued: number;
  /** 正在提交，或者已经交给供应商，还没有结果。 */
  submitted: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  /** 状态不明、下载失败，等人处理。 */
  attention: number;
  /** 排队的任务为什么停着，例如余额不足。 */
  problem: string;
  /** 现在计入预算的金额。 */
  costCents: number;
}

/** 取消一批里还在排队的。 */
export interface BatchCancellation {
  cancelled: number;
  /** 正好在提交的，还不知道供应商收到没有：没有交成就会取消。 */
  submitting: number;
  /** 已经提交、不能在这里取消的。 */
  submitted: number;
  progress: BatchProgress;
}
