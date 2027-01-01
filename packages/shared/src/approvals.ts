import { z } from 'zod';
import type { AgentTarget } from './agent.ts';
import { type Allowance, allowanceInputSchema } from './allowances.ts';
import { batchQuoteSchema } from './batch.ts';
import { fingerprintSchema, type JobStatus } from './jobs.ts';
import {
  OPENINGS_AT_ONCE_MAX,
  PICTURE_NOTE_MAX_LENGTH,
  PICTURE_PEOPLE_MAX,
  PICTURES_AT_ONCE_MAX,
  PLATE_SIDES,
} from './openings.ts';
import type { Previz } from './previz.ts';
import { soundQuoteSchema } from './sounds.ts';
import { textSchema } from './text.ts';
import type { AspectRatio } from './works.ts';

/** 这么久没有批准就作废，和余额不足停下的一样。 */
export const APPROVAL_HOURS = 24;
export const APPROVAL_REASON_MAX_LENGTH = 300;
/** 一份里最多给几个造型和地点出图。 */
export const APPROVAL_IMAGES_MAX = 20;
/** 一份里最多再试或取消几个。 */
export const APPROVAL_JOBS_MAX = 200;

/** submit：提交新的；retry：供应商太忙停下的再试，只有以前的；resume：余额不足停下、又变了的接着交；cancel：取消。 */
export type ApprovalKind = 'submit' | 'retry' | 'resume' | 'cancel';
/** withdrawn：agent 撤回了；void：内容或价格变了、恢复了备份，不能再批准。 */
export type AgentApprovalStatus = 'pending' | 'approved' | 'declined' | 'withdrawn' | 'void';

const jobIds = z.array(z.uuid()).min(1).max(APPROVAL_JOBS_MAX);
/** agent 提出来的。只写做什么，多少钱、指纹都由服务器算。 */
export const proposalSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('submit'),
    /** 给镜头做的。videoModel 和 mode 只在这一份里有效，不改作品和每段的设置。 */
    shots: batchQuoteSchema.optional(),
    /** 补现场声，做地点的环境声。 */
    sounds: soundQuoteSchema.optional(),
    images: z
      .array(
        z.strictObject({
          kind: z.enum(['look', 'location']),
          id: z.uuid(),
          count: z.int().min(1).max(4),
        }),
      )
      .max(APPROVAL_IMAGES_MAX)
      .default([]),
    /** 给一场出空景，或者给里面的镜头出开场图。 */
    pictures: z
      .array(
        z.strictObject({
          sceneId: z.uuid(),
          items: z
            .array(
              z.discriminatedUnion('kind', [
                z.strictObject({ kind: z.literal('plate'), side: z.enum(PLATE_SIDES) }),
                z.strictObject({ kind: z.literal('opening'), shotId: z.uuid() }),
              ]),
            )
            .min(1)
            .max(OPENINGS_AT_ONCE_MAX),
          count: z.int().min(1).max(PICTURES_AT_ONCE_MAX),
          note: textSchema().max(PICTURE_NOTE_MAX_LENGTH).default(''),
          peopleCount: z.int().min(1).max(PICTURE_PEOPLE_MAX).nullable().default(null),
        }),
      )
      .max(APPROVAL_IMAGES_MAX)
      .default([]),
  }),
  z.strictObject({ kind: z.literal('resume'), workId: z.uuid() }),
  z.strictObject({ kind: z.literal('cancel'), jobIds }),
]);
export type Proposal = z.input<typeof proposalSchema>;

/**
 * fingerprint 是页面上看到的那一份。grant 是顺手给的额度：已经有一笔时，cents 加上去，期限和自己部署的要不要问照填的
 * 来，seen 是看到的那一笔。
 */
export const approveSchema = z.strictObject({
  fingerprint: fingerprintSchema,
  grant: allowanceInputSchema.nullable().default(null),
});
export type Approving = z.input<typeof approveSchema>;
export const declineSchema = z.strictObject({
  reason: textSchema().max(APPROVAL_REASON_MAX_LENGTH, '最多写 300 个字').default(''),
});
export const approvalsQuerySchema = z.strictObject({ workId: z.uuid().optional() });

/** 里面的一项：一段视频、一个镜头的配音、一个造型的图，或者要再试、要取消的一个任务。 */
export interface ApprovalItem {
  /** 例如“镜头 4、5”“阿栀 · 校服 · 三视图”。 */
  name: string;
  /** 在哪一场，或者现在是什么情况。 */
  note: string;
  modelLabel: string;
  simulated: boolean;
  /** 真的生成，但不收钱。 */
  free: boolean;
  /** 例如“批量 · 5 秒 · 参考图 3 张”。 */
  how: string;
  /** 供应商的控制台，在那里核对有没有花过钱。模拟的、自己部署的没有。 */
  consoleUrl: string | null;
  /** 做几个什么。job 是再试、接着交或取消的一个任务。 */
  makes: { kind: 'video' | 'speech' | 'image' | 'sound' | 'job'; count: number };
  /** 这一项一共多少分。 */
  cents: number;
  /** 有一部分的单价没有填，cents 里没有算上。 */
  isPriceUnknown: boolean;
  /** 提交之前要知道的事。 */
  warnings: string[];
  /** 去那里看。 */
  target: AgentTarget | null;
  /** 能点开看提示词、定稿和台词。 */
  hasDetails: boolean;
}

/** 点开一项看到的：买的到底是什么。提出来时就定下了，和提交的一样。 */
/** 发出去的是哪一版白模，批准页上放得出来。 */
export type ApprovalPreviz = Pick<
  Previz,
  'id' | 'number' | 'trackId' | 'durationMs' | 'beats' | 'people'
> & { aspectRatio: AspectRatio };
export interface ApprovalDetails {
  /** 参考的定稿图，按发出去的先后。 */
  references: { mediaId: string; label: string }[];
  lines: { speaker: string; text: string }[];
  /** 会照着拍的白模。没有的不写，有白模之前提的也没有这一项。 */
  previz?: ApprovalPreviz;
  /** 发给模型的提示词。要先请语言模型整理的图，这时还没有，为空。 */
  prompt: string;
  /** 用来写提示词的中文，或者别的说明。 */
  notes: string[];
}

/** 列表里的一份。 */
export interface ApprovalSummary {
  id: string;
  work: { id: string; name: string };
  /** 作品归档了，取回来才能批准。 */
  isArchived: boolean;
  /** 是哪一家提的，例如“Claude Code”。 */
  agent: string;
  /** 因为主人的哪句话。没有填就是空的。 */
  quote: string;
  kind: ApprovalKind;
  /** 要做什么，例如“做 2 个视频”。 */
  what: string;
  /** 真实的一共多少分。 */
  cents: number;
  /** 全部都不收钱：用自己部署的模型，或者只是取消。 */
  free: boolean;
  status: AgentApprovalStatus;
  /** 过了时间，不能再批准。status 还是 pending。 */
  isExpired: boolean;
  /** 主人为什么不批准，或者为什么作废。 */
  reason: string;
  /** 从额度里花的，不是主人一份一份点的。decidedBy 是给额度的人。 */
  fromAllowance: boolean;
  /** 因为恢复备份作废的：备份之后可能已经批准过，不确定做没做过、有没有花过钱。不能说没有花钱。 */
  maybeDone: boolean;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface Approval extends ApprovalSummary {
  items: ApprovalItem[];
  fingerprint: string;
  /** 提出来之后变了什么。不为空就不能批准，点了会作废。只有还等着的才算。 */
  changes: string[];
  /**
   * 恢复备份之前提过、里面有一样的，不确定做没做过，见 maybeDone。批准之前要先核对，不然可能花两次。主人之后又批准
   * 过的不再提。只有还等着的才算。
   */
  mayRepeat: { id: string; what: string; createdAt: string }[];
  /** 作品的预算上限，和批准之后还能花多少。没有上限时都为 null，还能花的小于 0 就是不够。 */
  limitCents: number | null;
  leftCents: number | null;
  /** 给镜头做的那一批的提交编号，没有就是 null。 */
  batchId: string | null;
  /** 批准之后建的任务，按提交的先后。 */
  jobs: { id: string; status: JobStatus; simulated: boolean; costCents: number }[];
}
/** agent 提的时候得到的。 */
export interface Proposed {
  approval: Approval;
  /** 主人在哪里批准。 */
  url: string;
  /** 和这一份有重复，所以作废了的，例如“做 2 个视频”。 */
  replaced: string[];
  /** 这部作品现在的额度，从里面花了的已经算上。没有给过，或者收回了、过期了为 null。 */
  allowance: Allowance | null;
  /** 有额度、却还要批准的原因。不用说明时为 null。 */
  why: string | null;
}

export interface ApprovalList {
  /** 等着批准的，先提的在前。 */
  pending: ApprovalSummary[];
  /** 已经有结果的，和过了时间的，新的在前。 */
  recent: ApprovalSummary[];
}
