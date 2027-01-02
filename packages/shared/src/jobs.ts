import { z } from 'zod';
import type { SpokenDelivery } from './delivery.ts';
import type { ImageTarget } from './image-generation.ts';
import { VIDEO_NAME_MAX_LENGTH } from './media.ts';
import { isMusicJob } from './music.ts';
import type { PictureTarget } from './openings.ts';
import type { ReferenceKind } from './settings.ts';
import { textSchema } from './text.ts';
import { type VideoMode, videoModeSchema } from './video-models.ts';
import type { AspectRatio } from './works.ts';

/** 生成任务的种类。 */
export const JOB_KINDS = [
  'video',
  'speech',
  'image',
  'breakdown',
  'image_prompt',
  'voice_sample',
  'sound',
  'song',
  'score',
  'song_parts',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];
export const JOB_KIND_LABELS: Record<JobKind, string> = {
  video: '视频',
  speech: '配音',
  image: '图片',
  breakdown: '拆剧本',
  image_prompt: '图片提示词',
  voice_sample: '音色试听',
  sound: '现场声',
  song: '歌',
  score: '配乐',
  song_parts: '对歌词、分人声',
};

/**
 * 任务状态。
 *
 *   queued → submitting → submitted → downloading → succeeded
 *
 * - 配音和图片一次请求就有结果，从 submitting 直接到 downloading，也就是保存。
 * - 拆剧本和写图片提示词也是一次请求就有结果，从 submitting 直接到 succeeded。途中断开就是 failed，写明可能已经
 *   花了一点钱：一集只花一毛钱左右，不值得让人去查供应商。同样不会自动重交。
 * - submitting 途中断开，不知道供应商有没有收到，就是 unknown，由人决定。
 * - downloading 之前已经按实际用量结算，下载或保存失败不退费，只重试这一步。
 */
export const JOB_STATUSES = [
  'queued',
  'submitting',
  'submitted',
  'unknown',
  'downloading',
  'download_failed',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  queued: '排队中',
  submitting: '提交中',
  submitted: '供应商处理中',
  unknown: '状态不明',
  downloading: '下载中',
  download_failed: '下载失败',
  succeeded: '完成',
  failed: '失败',
  cancelled: '已取消',
};
/** 一次请求就有结果的，没有下载，只是保存。 */
export const isDelivered = (kind: JobKind) =>
  kind === 'speech' || kind === 'image' || kind === 'voice_sample' || isMusicJob(kind);
/** 音乐没有编号，交上去之后就一直等着它做好。 */
const MUSIC_SUBMITTING = { song: '正在唱', score: '正在做', song_parts: '正在听歌词' } as const;
export function jobStatusLabel({
  kind,
  status,
  waitingForPrompt = false,
  isBusy = false,
}: {
  kind: JobKind;
  status: JobStatus;
  waitingForPrompt?: boolean;
  isBusy?: boolean;
}): string {
  if (isBusy) return '供应商太忙';
  if (waitingForPrompt) return '等提示词写好';
  if (kind === 'breakdown' && status === 'submitting') return '拆分中';
  if (kind === 'image_prompt' && status === 'submitting') return '正在写';
  if (kind === 'image' && status === 'submitting') return '正在出图';
  if (isMusicJob(kind) && status === 'submitting') return MUSIC_SUBMITTING[kind];
  if (isDelivered(kind) && status === 'downloading') return '保存中';
  if (isDelivered(kind) && status === 'download_failed') return '保存失败';
  return JOB_STATUS_LABELS[status];
}
/** 后台还会继续处理，界面要接着刷新。 */
export const ACTIVE_STATUSES: readonly JobStatus[] = [
  'queued',
  'submitting',
  'submitted',
  'downloading',
];

/** 停着，要人充值、确认或者取消才会往下走，不能说成正在生成。 */
export const isPaused = ({ status, providerStatus }: Pick<Job, 'status' | 'providerStatus'>) =>
  ACTIVE_STATUSES.includes(status) && providerStatus === 'paused';

/** 停着、还没有交给供应商的：余额不足，或者之后又变了要确认。已经交出去、被供应商暂停的不算。 */
export const isHeld = (job: Pick<Job, 'status' | 'providerStatus'>) =>
  job.status === 'queued' && isPaused(job);

/**
 * busy：很快会有变化。waiting：只剩批量在供应商那里等，可能要几个小时，不用一直盯着。paused：都停着，等
 * 是等不到的，见 isPaused。off 和 stalled：自己部署的机器没有开，或者一直出错，查不到进展，见 Stall。
 */
export type Activity = 'busy' | 'waiting' | 'paused' | 'off' | 'stalled';
/**
 * 自己部署的机器为什么没有进展。off：连不上，多半是没有开。error：连得上，但一直出错，例如密钥不对。missing：说
 * 没有这个任务，还在再确认。都有时限，到时间自己停下。
 */
export type Stall = 'off' | 'error' | 'missing';
/** 有任务在进行时怎么写。批量可能要等几天，停着的等不到，机器没开的不会动，都不能写成正在生成。 */
export const ACTIVITY_LABELS: Record<Activity, string> = {
  busy: '正在生成',
  waiting: '批量在等',
  paused: '停着',
  off: '机器没开',
  stalled: '查不到进展',
};
/** 自己部署的机器为什么没有进展，记录、候选、首页和 agent 都用这个说法。 */
export const describeStall = (stall: Stall): string =>
  ACTIVITY_LABELS[stall === 'off' ? 'off' : 'stalled'];
/** 自己部署的机器没有进展，不能写成正在做。 */
export const isIdle = (activity: Activity | null): activity is 'off' | 'stalled' =>
  activity === 'off' || activity === 'stalled';
/** 几个任务合起来的情况。都已经结束时为 null。 */
export function activityOf(
  jobs: readonly Pick<Job, 'status' | 'mode' | 'providerStatus' | 'stall'>[],
): Activity | null {
  const unfinished = jobs.filter(({ status }) => ACTIVE_STATUSES.includes(status));
  if (unfinished.length === 0) return null;
  const active = unfinished.filter((job) => !isPaused(job));
  if (active.length === 0) return 'paused';
  if (active.every(({ stall }) => stall !== null)) {
    return active.every(({ stall }) => stall === 'off') ? 'off' : 'stalled';
  }
  const isWaiting = active.every((job) => job.mode === 'batch' && job.status === 'submitted');
  return isWaiting ? 'waiting' : 'busy';
}

/** 停下来等人处理。 */
export const ATTENTION_STATUSES: readonly JobStatus[] = ['unknown', 'download_failed'];

/** 要人处理，或者至少该让人知道：停下来的、余额不足暂停的，和一直查不到结果的。 */
export const needsPerson = (
  job: Pick<Job, 'status' | 'providerStatus' | 'canStopWaiting'>,
): boolean =>
  ATTENTION_STATUSES.includes(job.status) || job.providerStatus === 'paused' || job.canStopWaiting;

/** 费用的状态：占用预算、按实际用量结算、已经释放。 */
export const COST_STATES = ['reserved', 'settled', 'released'] as const;
export type CostState = (typeof COST_STATES)[number];

/** 模拟模型能演示的情况。真实模型没有这个选项。 */
export const SCENARIOS = [
  'success',
  'long_queue',
  'failed',
  'moderation',
  'submit_timeout',
  'query_errors',
  'link_expired',
  'slow_download',
  'download_broken',
  'download_truncated',
  'check_fails',
] as const;
export type Scenario = (typeof SCENARIOS)[number];
export const SCENARIO_LABELS: Record<Scenario, string> = {
  success: '成功',
  long_queue: '排队很久',
  failed: '生成失败',
  moderation: '审核不通过',
  submit_timeout: '提交超时，但其实已经收到',
  query_errors: '查询暂时失败几次',
  link_expired: '结果链接过期一次',
  slow_download: '下载很慢',
  download_broken: '第一次下载不下来，要手动重试',
  download_truncated: '第一次只下载到一半',
  check_fails: '内容完整，但通不过检查',
};
/** 配音和图片没有查询和下载，只有这几种。 */
export const SPEECH_SCENARIOS: readonly Scenario[] = [
  'success',
  'failed',
  'moderation',
  'submit_timeout',
  'check_fails',
];
export const IMAGE_SCENARIOS = SPEECH_SCENARIOS;

export const scenarioSchema = z.enum(SCENARIOS).default('success');
export const fingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** 提交视频。带上看到的报价的指纹，内容或价格变了就不提交。 */
export const videoSubmissionSchema = z.strictObject({
  requestId: z.uuid(),
  fingerprint: fingerprintSchema,
  /** 用哪种生成方式。不填就是默认的。指纹要是这种方式的。 */
  mode: videoModeSchema.optional(),
  scenario: scenarioSchema,
});
/** 为几句台词生成配音，每句是一个任务，一起成功或一起不提交。 */
export const speechSubmissionSchema = z.strictObject({
  requestId: z.uuid(),
  lines: z
    .array(z.strictObject({ lineId: z.uuid(), fingerprint: fingerprintSchema }))
    .min(1)
    .max(50)
    .refine((lines) => new Set(lines.map((line) => line.lineId)).size === lines.length),
  scenario: scenarioSchema,
});

/** 给一句台词上传录音。文件放在请求内容里。fingerprint 证明录的就是看到的那句。 */
export const recordingUploadQuerySchema = z.strictObject({
  requestId: z.uuid(),
  fingerprint: fingerprintSchema,
});

export const PROVIDER_JOB_ID_MAX_LENGTH = 200;
const providerJobIdSchema = textSchema()
  .min(1, '请填写供应商编号')
  .max(PROVIDER_JOB_ID_MAX_LENGTH)
  .regex(/^[\w.:-]+$/, '供应商编号只能包含字母、数字和 . _ : -');
/** 人对“状态不明”的任务做的决定。 */
export const resolutionSchema = z.discriminatedUnion('action', [
  /** 确认供应商没有收到，释放预算。 */
  z.strictObject({ action: z.literal('not_submitted') }),
  /** 在供应商那里找到了，按编号接着查。只有视频可以。 */
  z.strictObject({
    action: z.literal('provider_id'),
    providerJobId: providerJobIdSchema,
  }),
  /** 供应商已经扣费，但结果找不回来，按预计费用记账。 */
  z.strictObject({ action: z.literal('charged') }),
]);
export type Resolution = z.input<typeof resolutionSchema>;

/** 人看过或听过没有通过检查的结果后做的决定。花费都照记。 */
export const receivedDecisionSchema = z.discriminatedUnion('action', [
  /** 能用，照常完成。带上播放过的那个文件，之后又换了就不算。 */
  z.strictObject({ action: z.literal('accept'), mediaId: z.uuid() }),
  /** 不能用，或者取不回来，结束这个任务。 */
  z.strictObject({ action: z.literal('give_up') }),
]);
export type ReceivedDecision = z.input<typeof receivedDecisionSchema>;

/**
 * 供应商一直查不到结果时，人决定不再等。charged：按已经扣费记账。供应商还可能做完并扣费时，
 * 只能选它，见 Job.mayStillCharge。
 */
export const stopWaitingSchema = z.strictObject({
  charged: z.boolean('请选择供应商有没有扣费'),
});
export type StopWaiting = z.input<typeof stopWaitingSchema>;

/** 由人结束之后，再接着查。原来就有编号的不用填。 */
export const resumeSchema = z.strictObject({ providerJobId: providerJobIdSchema.optional() });
export type ResumeInput = z.input<typeof resumeSchema>;

export interface JobEvent {
  at: string;
  status: JobStatus;
  message: string;
  /** 由谁操作。后台自动产生的为 null。 */
  by: string | null;
}

/** 文字模型的用量，单位是 token。cachedInputTokens 是 inputTokens 里命中缓存的部分。 */
export interface TextTokens {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

export interface JobResult {
  mediaId: string;
  contentType: string;
  durationMs: number;
}

/** agent 提的任务，因为主人的哪句话，主人在哪里批准的。 */
export interface JobOrigin {
  /** 是哪一家，例如“Claude Code”。 */
  agent: string;
  quote: string;
  /** 主人批准的那一份。模拟的不用批准，为 null。 */
  approvalId: string | null;
  /** 从主人给的额度里花的，没有一份一份地问。 */
  fromAllowance: boolean;
}

export interface Job {
  id: string;
  workId: string;
  /** 是哪一次提交的。没收到回答时，用它认出上一次其实成功了。 */
  requestId: string;
  kind: JobKind;
  /** 模拟的任务不花钱，也不占用真实预算。 */
  simulated: boolean;
  /** 真的生成，但不收钱，例如用自己部署的模型。 */
  free: boolean;
  /** 自己部署的机器现在查不到进展，或者还没有交出去，见 Stall。正常时为 null。 */
  stall: Stall | null;
  /** 自己上传的录音，没有请模型生成，也没有花费。 */
  uploaded: boolean;
  modelLabel: string;
  /** 视频的生成方式。配音为 null。 */
  mode: VideoMode | null;
  /** 批量最晚到什么时候，过期不收费。还没有提交，或者没有期限时为 null。 */
  expiresAt: string | null;
  status: JobStatus;
  /** 失败原因，或者查询、下载暂时失败的说明。 */
  problem: string;
  /** 供应商那边是在排队、在生成，还是暂停了等人处理，例如余额不足。暂停的原因在 problem 里。 */
  providerStatus: 'queued' | 'running' | 'paused' | null;
  providerJobId: string | null;
  cancelRequested: boolean;
  /** 现在能不能取消。有的模型提交之后就不能取消。 */
  canCancel: boolean;
  /** 连续很多次查不到结果，例如密钥失效。人可以决定不再等，见 stopWaitingSchema。 */
  canStopWaiting: boolean;
  /** 不收钱的，没有进展时人马上就能结束，不用核对扣费。也用 stopWaitingSchema，charged 填 false。 */
  canEnd: boolean;
  /**
   * 供应商可能还在做，做完就会扣费。没有取消接口，所以这时不能按“没有扣费”结束，
   * 只能按“已经扣费”；以后有了结果，接着查时会按实际用量重新结算。
   */
  mayStillCharge: boolean;
  /** 余额不足停下之后又变了，要人确认才接着交。不用确认时为空。 */
  confirmReasons: ConfirmReason[];
  /** 供应商太忙，试了几次都没有收，停下等人决定再不再试。不确定有没有扣费。 */
  isBusy: boolean;
  /** 停着的，充值就会接着做。供应商因为别的原因暂停的是 false，充值没有用。 */
  resumesOnTopUp: boolean;
  /** 由人结束的，不是供应商给了结论。 */
  stopped: boolean;
  /** 编号是人填的，可能填错。 */
  claimed: boolean;
  /**
   * 由人结束的任务，之后又可能有结果，可以接着查，见 resumeSchema。
   * 编号是人填的，还在等的时候也能改填。
   */
  canResume: boolean;
  /** 已经付费、没有保存下来的，可以重新下载，不会再花钱。视频由人结束之后也可以。 */
  canDownloadAgain: boolean;
  /** 没有供应商编号时，人到哪里去找。配音为空。 */
  whereToFindId: string;
  /** 供应商的控制台，在那里充值、核对扣费。模拟的和配音没有。 */
  consoleUrl: string | null;
  /** 提交时的镜头编号。镜头删除后仍保留。拆剧本不属于任何镜头，为 null。 */
  shotNumber: number | null;
  /** 提交时这一段的全部镜头。只有视频可能有几个。 */
  shotNumbers: number[];
  shotId: string | null;
  /** 配音的台词原文，拆的是哪一集，或者画的是什么。视频为空。 */
  text: string;
  /** 图片和图片提示词是为哪个造型或地点做的。它被删除后，以及别的任务，为 null。 */
  reference: { kind: ReferenceKind; id: string } | null;
  /** 画的是什么。只有图片才有。 */
  imageTarget: ImageTarget | PictureTarget | null;
  /** 图片要等同一次提交的提示词整理好才开始。 */
  waitingForPrompt: boolean;
  /** 拆的是哪一集剧本。 */
  scriptEpisodeId: string | null;
  /** 换剧本时只拆这几段。拆整集、以及别的任务为 null。 */
  paragraphs: number[] | null;
  /** 文字模型的用量。供应商没有给时为 null。 */
  usage: TextTokens | null;
  /** 文字模型正在回答时，已经收到多少字。 */
  receivedChars: number;
  lineId: string | null;
  estimatedCents: number;
  /** 现在计入预算的金额：占用时是预计费用，结算后是实际费用，释放后是 0。 */
  costCents: number;
  costState: CostState;
  createdAt: string;
  createdBy: string;
  /** 是 agent 提的。主人自己提交的为 null。 */
  origin: JobOrigin | null;
  result: JobResult | null;
  /** 收到了、能播放，但没有通过检查的文件，等人决定能不能用。从 receivedUrl 读取。 */
  received: JobResult | null;
  events: JobEvent[];
}
export const receivedUrl = (jobId: string, mediaId: string) =>
  `/api/jobs/${jobId}/received/${mediaId}`;

/** 一类任务的花费。模拟和真实分开计算。 */
export interface Spending {
  /** 正在占用、还没有结算的。 */
  reservedCents: number;
  settledCents: number;
}
export interface SpendingByMode {
  simulated: Spending;
  real: Spending;
}

/** 候选生成之后的一处改动。 */
export interface ContentChange {
  /** 例如“台词改了”“阿栀的造型“校服”重新定稿到第 3 版”。 */
  what: string;
  before: string;
  after: string;
  /** 换掉的和换上的参考图。 */
  beforeImages?: string[];
  afterImages?: string[];
}

/** 是谁在什么时候做的。 */
export interface Decision {
  by: string;
  at: string;
}

/** 生成之后内容有没有再改动。 */
export interface Freshness {
  /** 会影响结果的全部改动。为空就是没有过期。 */
  changes: ContentChange[];
  /** 确认“继续用”时带上，证明看到的就是这些改动。 */
  changesFingerprint: string;
  /** 有人看过现在的这些改动，确认不影响。 */
  accepted: Decision | null;
  /** 以前确认过不影响，之后又改了：上次是谁确认的，确认之后又改了什么。没有确认过时为 null。 */
  since: (Decision & { changes: ContentChange[] }) | null;
  /** 有改动，还没有人确认。界面显示“可能过期”。 */
  expired: boolean;
}

/** 现在选用的是哪个候选，由谁选的。 */
export interface Selection extends Decision {
  jobId: string;
}

/** 一句字幕。 */
export interface Caption {
  text: string;
  startMs: number;
  endMs: number;
}
export interface CandidateShot {
  id: string;
  number: number;
  startMs: number;
  endMs: number;
}

/** 视频候选：一次成功的视频任务。 */
export interface Candidate extends Freshness {
  jobId: string;
  /** 在别处做好、导进来的：没有提示词，不花钱，也不会过期。 */
  imported: { name: string; isOriginal: boolean } | null;
  modelLabel: string;
  mode: VideoMode;
  /** 选用之后还要再生成更清晰的一版时，写明是什么。直接就是成片清晰度时为 null。 */
  upscale: string | null;
  result: JobResult;
  aspectRatio: AspectRatio;
  /** 每秒几帧。 */
  frameRate: number;
  /** 生成时的台词，各在什么时候说，从视频开头算起。用来显示字幕。 */
  captions: Caption[];
  /** 视频里的声音有什么要先知道的，例如有一句没有说完。不拦着选用。还没有核对时是空的。 */
  soundNotes: string[];
  /** 视频里的各个镜头，各占哪一段时间。只有一个镜头时就是整段。 */
  shots: CandidateShot[];
  simulated: boolean;
  /** 用自己部署的模型做的，不收钱。 */
  free: boolean;
  costCents: number;
  createdAt: string;
  /** 用的是哪几版定稿，例如“阿栀·校服 第 2 版”。 */
  approvals: string[];
  /** 生成时的镜头内容。 */
  content: { label: string; value: string }[];
  prompt: string;
}

/**
 * 合成一段或拆开之前的候选。它拍的镜头和现在的段不一样，所以不能选用，但一直留着；拆回或合回原来的
 * 样子之后，又能选了。
 */
export interface RetiredCandidate {
  jobId: string;
  result: JobResult;
  aspectRatio: AspectRatio;
  modelLabel: string;
  /** 在别处做好、导进来的。 */
  isImported: boolean;
  simulated: boolean;
  /** 用自己部署的模型做的，不收钱。 */
  free: boolean;
  costCents: number;
  createdAt: string;
  /** 它拍的是哪几个镜头，按先后。后来删掉的也在里面。 */
  shots: { number: number; deleted: boolean }[];
  /** 那时选用的就是它。 */
  selected: boolean;
}

/** 配音候选：一句台词的一次成功的配音。 */
export interface Take extends Freshness {
  jobId: string;
  result: JobResult;
  simulated: boolean;
  /** 自己上传的录音。 */
  uploaded: boolean;
  /** 上传的录音几乎听不到声音，可能没有录上。 */
  quiet: boolean;
  costCents: number;
  createdAt: string;
  text: string;
  /** 音色的名字。自己上传的写明是录音。 */
  voice: string;
  /** 当时怎么念的。全都自动、或者用不上时是空的。 */
  delivery: SpokenDelivery;
}

/** 一句台词的配音情况。 */
export interface LineSpeech {
  lineId: string;
  /** 成片里写着是唱的：声音在歌里，不用配音，见 ADR 0038。 */
  sung: boolean;
  /** 全部候选，新的在前。 */
  takes: Take[];
  selection: Selection | null;
  /** 现在用的候选：选用的那个；没有选用时，自动用没有过期的，先用录音，再用最新的。 */
  currentId: string | null;
  /** 现在能用来生成视频的配音。过期又没有确认时为 null。 */
  take: JobResult | null;
  /** 有配音正在生成，或状态不明还没有处理。 */
  pending: boolean;
  cents: number;
  /** 按现在的音色再生成，是模拟的还是真的花钱。 */
  simulated: boolean;
  /** 现在的音色。还没有选，或者已经不在列表里时为 null。 */
  voice: { id: string; name: string } | null;
  /** 真的花钱时怎么算的，例如“3.5 元一万字符”。模拟的为空。 */
  priceNote: string;
  /** 不能生成的原因。 */
  problem: string | null;
  fingerprint: string;
}

/** 一个镜头的配音、候选、任务和花费。 */
export interface ShotJobs {
  lines: LineSpeech[];
  /** 视频候选，新的在前。 */
  candidates: Candidate[];
  selection: Selection | null;
  /** 合成一段或拆开之前的候选，新的在前。 */
  retired: RetiredCandidate[];
  /** 新的在前。 */
  jobs: Job[];
  spending: SpendingByMode;
  budget: Budget;
  /** 有没有后台任务进程在工作。没有的话，排队的任务不会开始。 */
  workerRunning: boolean;
}

/** 选用一个候选，或者取消。replaces 是看到的当前选用，对不上说明刚被别处改过。 */
export const selectionInputSchema = z.strictObject({
  jobId: z.uuid().nullable(),
  replaces: z.uuid().nullable(),
});
/** 一次最多选用这么多段，和批量生成一样。 */
const SELECTIONS_MAX = 300;
/** 一起选用几段各自唯一的候选。jobId 是看到的那一个，对不上时一个都不选用。 */
export const selectOnlySchema = z.strictObject({
  choices: z
    .array(z.strictObject({ segmentId: z.uuid(), jobId: z.uuid() }))
    .min(1, '没有要选用的')
    .max(SELECTIONS_MAX, `一次最多选用 ${SELECTIONS_MAX} 段`)
    .refine(
      (choices) => new Set(choices.map(({ segmentId }) => segmentId)).size === choices.length,
      '同一段写了两次',
    ),
});
export type SelectOnly = z.infer<typeof selectOnlySchema>;
export const acceptanceInputSchema = z.strictObject({ fingerprint: fingerprintSchema });

/** 镜头做到哪一步。 */
export const SHOT_STAGES = [
  'incomplete',
  'no_speech',
  'not_generated',
  'to_select',
  'selected',
  'expired',
] as const;
export type ShotStage = (typeof SHOT_STAGES)[number];
export const SHOT_STAGE_LABELS: Record<ShotStage, string> = {
  incomplete: '还不能生成',
  no_speech: '没配音',
  not_generated: '没生成',
  to_select: '待选用',
  selected: '已选用',
  expired: '可能过期',
};

export interface ShotProgress {
  shotId: string;
  stage: ShotStage;
  /** 具体的原因，例如还缺什么、哪里改了。 */
  reasons: string[];
  /** 有几个视频候选。 */
  candidates: number;
  /** 有没有选用一个。选用的也可能过期，所以和 stage 分开。 */
  hasSelection: boolean;
  /**
   * 唯一的候选，可以和别的镜头的一起选用。不止一个、可能过期、已经选用，或者选用过又取消的，都是 null：
   * 这些要由人单独看。
   */
  onlyCandidate: string | null;
  /** 这个镜头有几句台词，其中几句有能用的配音。isSpoken 是不用配音、照标准音说的，都算好了。 */
  speech: { lines: number; ready: number; isSpoken?: true };
  /** 列表里显示的画面：选用的候选，还没有选用时是最新的。没有视频时为 null。 */
  videoId: string | null;
  /** 这个镜头在上面那个视频里从哪里开始。几个镜头合成一段时，后面的不是 0。 */
  videoAtMs: number;
  /** 有任务正在进行。 */
  active: Activity | null;
  /** 等人处理的任务：状态不明、下载失败，或者停着。没有时为 null。 */
  attentionJobId: string | null;
  /** 上面那个是余额不足停下、还没有交给供应商的，见 isHeld。它们在“生成记录”里一起处理。 */
  attentionHeld: boolean;
  /** 最近一次没有结果，之后没有再试过，内容也没有改。没有时为 null。 */
  failure: ShotFailure | null;
}

export interface ShotFailure {
  jobId: string;
  kind: 'video' | 'speech';
  problem: string;
  /** 一直查不到结果，由人决定不再等的。供应商那边仍可能有结果，也可能扣费，可以接着查。 */
  stopped: boolean;
}

export interface EpisodeProgress {
  shots: ShotProgress[];
  /** 这一集现有镜头的花费。 */
  spending: SpendingByMode;
}

export interface Budget {
  limitCents: number | null;
  spending: SpendingByMode;
}

/** 一部作品的全部生成记录。 */
export interface WorkJobs {
  work: { id: string; name: string };
  budget: Budget;
  jobs: Job[];
  /** 余额不足停下的。没有时为 null。 */
  held: HeldJobs | null;
  workerRunning: boolean;
}

export const spentCents = ({ reservedCents, settledCents }: Spending) =>
  reservedCents + settledCents;

/** 余额不足停下的任务，为什么不能自动接着交：停太久，内容或价格和提交时不一样。 */
export const CONFIRM_REASONS = ['waited', 'content', 'price'] as const;
export type ConfirmReason = (typeof CONFIRM_REASONS)[number];
export const CONFIRM_REASON_LABELS: Record<ConfirmReason, string> = {
  waited: '停了超过 24 小时',
  content: '内容和提交时不一样了',
  price: '价格和提交时不一样了',
};
/** 停了这么久之后，充值了也不自动交。 */
export const HELD_HOURS_MAX = 24;

/** 因为余额不足，停在队里、还没有交给供应商的一个视频。 */
export interface HeldJob {
  id: string;
  shotId: string | null;
  shotNumbers: number[];
  modelLabel: string;
  mode: VideoMode | null;
  pausedAt: string;
  /** 现在占用的，也就是主人确认过的。 */
  reservedCents: number;
  /** 按现在的单价要多少。 */
  cents: number;
  /** 为空时，充值之后会自动接着交。 */
  reasons: ConfirmReason[];
  /** 里面已经删掉的镜头。有的话做出来也没有镜头能选用，只能取消。 */
  deletedNumbers: number[];
}
/** 一部作品里停下的任务，按先后。 */
export interface HeldJobs {
  jobs: HeldJob[];
  /**
   * 同一个供应商那里，已经交上去、因为余额不足由它暂停的。充值后它会接着做，我们拦不住。账户是共用的，所以
   * 别的作品的也算，elsewhere 是其中有几个。
   */
  atVendor: { jobs: number; cents: number; elsewhere: number };
  /** 要人确认的一共多少钱。只能取消的不算。 */
  confirmCents: number;
  /** 确认时带上，证明看到的就是这些。没有要确认的时为 null。 */
  fingerprint: string | null;
}
export const heldConfirmationSchema = z.strictObject({ fingerprint: fingerprintSchema });
/** 取消停下的几个。只取消还没有交的。 */
export const heldCancellationSchema = z.strictObject({
  jobIds: z.array(z.uuid()).min(1).max(1000),
});

/** 取消停下的几个之后，各有几个怎么样了。看到的时候还停着，点的时候可能已经交上去了。 */
export interface HeldCancellation {
  cancelled: number;
  /** 正好在提交，已经记下要取消：没有交成就取消，交成了照常生成，弄不清的由人决定。 */
  submitting: number;
  /** 已经交给供应商，或者已经做好，取消不了。 */
  submitted: number;
  /** submitted 的一共多少钱。 */
  submittedCents: number;
  /** 状态不明，要人决定。 */
  unknown: number;
  /** 之前已经取消，或者没有做成。 */
  ended: number;
  held: HeldJobs;
}

/** 供应商任务列表里的一条，帮人判断“状态不明”的任务是不是它。没有提示词，所以不自动认领。 */
export interface VendorClue {
  providerJobId: string;
  receivedAt: string;
  durationSeconds: number;
  aspectRatio: AspectRatio;
}

/** 导入一个视频，成为镜头的候选，文件放在请求内容里，见 ADR 0038。 */
export const videoImportQuerySchema = z.strictObject({
  requestId: z.uuid(),
  /** 文件原来的名字，只用来显示。 */
  name: textSchema().min(1, '文件没有名字').max(VIDEO_NAME_MAX_LENGTH),
});
/** 导进来之后是什么样。 */
export interface ImportedVideo {
  jobId: string;
  mediaId: string;
  durationMs: number;
  width: number;
  height: number;
  frameRate: number;
  /** 画面原样留下，没有重新编码。 */
  isOriginal: boolean;
}
