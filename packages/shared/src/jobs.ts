import { z } from 'zod';
import { textSchema } from './text.ts';
import type { AspectRatio } from './works.ts';

/** 生成任务的种类。 */
export const JOB_KINDS = ['video', 'speech'] as const;
export type JobKind = (typeof JOB_KINDS)[number];
export const JOB_KIND_LABELS: Record<JobKind, string> = { video: '视频', speech: '配音' };

/**
 * 任务状态。
 *
 *   queued → submitting → submitted → downloading → succeeded
 *
 * - 配音一次请求就有结果，从 submitting 直接到 downloading，也就是保存。
 * - submitting 途中断开，不知道厂商有没有收到，就是 unknown，由人决定。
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
  submitted: '厂商处理中',
  unknown: '状态不明',
  downloading: '下载中',
  download_failed: '下载失败',
  succeeded: '完成',
  failed: '失败',
  cancelled: '已取消',
};
/** 配音没有下载，结果已经收到，只是保存。 */
export function jobStatusLabel({ kind, status }: { kind: JobKind; status: JobStatus }): string {
  if (kind === 'speech' && status === 'downloading') return '保存中';
  if (kind === 'speech' && status === 'download_failed') return '保存失败';
  return JOB_STATUS_LABELS[status];
}
/** 后台还会继续处理，界面要接着刷新。 */
export const ACTIVE_STATUSES: readonly JobStatus[] = [
  'queued',
  'submitting',
  'submitted',
  'downloading',
];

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
/** 配音没有查询和下载，只有这几种。 */
export const SPEECH_SCENARIOS: readonly Scenario[] = [
  'success',
  'failed',
  'moderation',
  'submit_timeout',
  'check_fails',
];

const scenarioSchema = z.enum(SCENARIOS).default('success');
const fingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** 提交视频。带上看到的报价的指纹，内容或价格变了就不提交。 */
export const videoSubmissionSchema = z.strictObject({
  requestId: z.uuid(),
  fingerprint: fingerprintSchema,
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

export const PROVIDER_JOB_ID_MAX_LENGTH = 200;
/** 人对“状态不明”的任务做的决定。 */
export const resolutionSchema = z.discriminatedUnion('action', [
  /** 确认厂商没有收到，释放预算。 */
  z.strictObject({ action: z.literal('not_submitted') }),
  /** 在厂商那里找到了，按编号接着查。只有视频可以。 */
  z.strictObject({
    action: z.literal('provider_id'),
    providerJobId: textSchema()
      .min(1, '请填写厂商编号')
      .max(PROVIDER_JOB_ID_MAX_LENGTH)
      .regex(/^[\w.:-]+$/, '厂商编号只能包含字母、数字和 . _ : -'),
  }),
  /** 厂商已经扣费，但结果找不回来，按预计费用记账。 */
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

export interface JobEvent {
  at: string;
  status: JobStatus;
  message: string;
  /** 由谁操作。后台自动产生的为 null。 */
  by: string | null;
}

export interface JobResult {
  mediaId: string;
  contentType: string;
  durationMs: number;
}

export interface Job {
  id: string;
  kind: JobKind;
  /** 模拟的任务不花钱，也不占用真实预算。 */
  simulated: boolean;
  modelLabel: string;
  status: JobStatus;
  /** 失败原因，或者查询、下载暂时失败的说明。 */
  problem: string;
  /** 厂商那边是在排队还是在生成。 */
  providerStatus: 'queued' | 'running' | null;
  providerJobId: string | null;
  cancelRequested: boolean;
  /** 提交时的镜头编号。镜头删除后仍保留。 */
  shotNumber: number;
  shotId: string | null;
  /** 配音的台词原文。视频为空。 */
  text: string;
  lineId: string | null;
  estimatedCents: number;
  /** 现在计入预算的金额：占用时是预计费用，结算后是实际费用，释放后是 0。 */
  costCents: number;
  costState: CostState;
  createdAt: string;
  createdBy: string;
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

/** 一句台词的配音情况。 */
export interface LineSpeech {
  lineId: string;
  /** 和现在的原文、音色一致的最新一次配音。 */
  take: JobResult | null;
  /** 有配音正在生成，或状态不明还没有处理。 */
  pending: boolean;
  cents: number;
  /** 不能生成的原因。 */
  problem: string | null;
  fingerprint: string;
}

/** 一个镜头的配音、任务和花费。 */
export interface ShotJobs {
  lines: LineSpeech[];
  /** 新的在前。 */
  jobs: Job[];
  spending: SpendingByMode;
  budget: Budget;
  /** 有没有后台任务进程在工作。没有的话，排队的任务不会开始。 */
  workerRunning: boolean;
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
  workerRunning: boolean;
}

export const spentCents = ({ reservedCents, settledCents }: Spending) =>
  reservedCents + settledCents;

/** 厂商任务列表里的一条，帮人判断“状态不明”的任务是不是它。没有提示词，所以不自动认领。 */
export interface VendorClue {
  providerJobId: string;
  receivedAt: string;
  durationSeconds: number;
  aspectRatio: AspectRatio;
}
