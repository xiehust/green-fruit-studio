import { z } from 'zod';
import type { SegmentLimits } from './breakdown.ts';
import type { KnownSettings } from './breakdown-check.ts';
import type { RecordsPlace } from './errors.ts';
import { type Budget, fingerprintSchema, type Job, type SpendingByMode } from './jobs.ts';
import type { OwnShots, RescriptPlan } from './rescript.ts';
import { SCRIPT_EPISODE_MAX_LENGTH } from './script.ts';
import type { TextModelQuote } from './script-views.ts';
import type { ShotContent } from './shots.ts';

/** 对照页读到和提交的数据。 */

/** 照着改（或者删掉）这一处之后的影响。 */
export interface ChangeEffect {
  /** 现在没有过期、会变成可能过期的配音和视频候选。 */
  takes: number;
  candidates: number;
  /** 其中选用了的。 */
  selected: number;
  /** 合成的一段要分开，原来的候选不能再选用，合回去才能再选。 */
  unusable: number;
  /** 正在生成的。做完之后也会是可能过期。 */
  active: number;
  /** 停着的，例如余额不足。等是等不到的，所以和正在生成的分开。 */
  held: number;
  /** 这几处各重做一次大约多少钱。只是估计，提交时另有报价。 */
  redo: ModeCents;
  /** 要删掉的镜头已经花了多少。 */
  spent: SpendingByMode | null;
}
/** 模拟的和真实的分开算。 */
export interface ModeCents {
  simulated: number;
  real: number;
  /** 有用自己部署的模型做的，不收钱，没有算在上面。以前的记录里没有。 */
  free?: boolean;
}

/** 要换剧本的那一集。 */
export interface RescriptEpisodeView {
  id: string;
  label: string;
  order: number;
  title: string;
}

/** 正式的一个镜头，对照时给人看的部分。 */
export interface RescriptShotView extends ShotContent {
  id: string;
  number: number;
  sceneId: string;
  /** 和它合成一段的别的镜头。 */
  mates: number[];
  /** 对应旧剧本的哪几段。手工加的没有，换剧本时不动它。 */
  paragraphs: number[];
}
export interface RescriptScriptView {
  /** script_episodes 的编号。 */
  id: string;
  name: string;
  /** 在那份剧本里是第几集。 */
  order: number;
  title: string;
  importedAt: string;
  paragraphs: string[];
}

/** 模型只拆新加的几段，得到的新镜头。 */
export interface SplitProposal {
  shots: OwnShots;
  /** 哪里没有把握，要人看一下。 */
  notes: string[];
}
export interface RescriptSplit {
  /** 最近一次只拆几段的任务。 */
  job: Job | null;
  /** 每一处新加的拆成了什么。没有拆过的不在里面。 */
  proposals: Record<string, SplitProposal>;
}

export interface Rescript {
  work: { id: string; name: string };
  episode: RescriptEpisodeView;
  old: RescriptScriptView;
  next: RescriptScriptView;
  plan: RescriptPlan;
  /** 预览时带回来，见 rescriptPreviewSchema。 */
  fingerprint: string;
  /** 按 plan.changes 的 key。没有影响的不在里面。 */
  effects: Record<string, ChangeEffect>;
  scenes: { id: string; label: string; location: string; time: string }[];
  /** 按先后。 */
  shots: RescriptShotView[];
  known: KnownSettings;
  limits: SegmentLimits;
  split: RescriptSplit;
  workerRunning: boolean;
}

/** 一次换剧本改了什么。确认之前先算给人看，确认之后留作记录。 */
export interface RescriptSummary {
  /** 照新的改了几处，自己写了几处，保持原样几处。 */
  followed: number;
  written: number;
  kept: number;
  title: { before: string; after: string } | null;
  scenes: { label: string; what: string[] }[];
  /** 有改动的镜头，按改完之后的先后，删掉的在最后。 */
  shots: RescriptShotSummary[];
  newCharacters: string[];
  newLocations: string[];
  /** 会变成可能过期的。 */
  expiring: {
    takes: number;
    candidates: number;
    selected: number;
    active: number;
    /** 停着的。以前的记录里没有，都算在 active 里。 */
    held?: number;
  };
  /** 合成的一段分开之后，不能再选用的候选。合回去才能再选。 */
  unusable: { candidates: number; selected: number };
  /** 合成的一段分开之后，换回以前的模型，从不花钱变成真的花钱的。以前的记录里没有。 */
  turnsReal?: string[];
  /** 过期的和不能再选用的各重做一次，大约多少钱。 */
  redo: ModeCents;
  /** 新镜头各做一次，大约多少钱。 */
  create: ModeCents;
  /** 删掉的镜头已经花了多少。 */
  removed: SpendingByMode;
}
export interface RescriptShotSummary {
  /** 已经删掉的镜头也留着原来的编号，但是没有页面可以打开。 */
  shotId: string | null;
  number: number;
  what: ShotEdit[];
}
export const SHOT_EDITS = [
  'added',
  'removed',
  'lines',
  'action',
  'cast',
  'moved',
  'separated',
] as const;
export type ShotEdit = (typeof SHOT_EDITS)[number];
export const SHOT_EDIT_LABELS: Record<ShotEdit, string> = {
  added: '新加',
  removed: '删掉',
  lines: '改了台词',
  action: '改了动作',
  cast: '改了出场角色',
  moved: '挪了先后',
  separated: '从合成的一段里分开',
};

export interface RescriptPreview {
  summary: RescriptSummary;
  /** 动作有几处决定、合成了一份的镜头，确认之前给人看合起来的样子。 */
  actions: { shotId: string; number: number; before: string; after: string }[];
  /** 确认时带回来，对不上就一处都不改。 */
  fingerprint: string;
}

/** 换过的一次。 */
export interface RescriptRecord {
  id: string;
  /** 是哪一次提交的。没收到回答时，用它认出其实已经改好了。 */
  requestId: string;
  from: string;
  to: string;
  /** 换之前用的那一集剧本。 */
  fromScriptEpisodeId: string;
  toScriptEpisodeId: string;
  at: string;
  by: string;
  summary: RescriptSummary;
  undone: { at: string; by: string } | null;
  /** 现在能不能撤销，不能时说明原因。已经撤销过的为 null。 */
  undo: {
    can: boolean;
    why: string;
    place: RecordsPlace | null;
    /** 撤销之后换回以前的模型，从不花钱变成真的花钱的。 */
    turnsReal: string[];
  } | null;
}
export interface EpisodeRescripts {
  episode: RescriptEpisodeView;
  /** 新的在前。 */
  records: RescriptRecord[];
}

// ---- 只拆几段 ----

const partSchema = z.int().positive().max(SCRIPT_EPISODE_MAX_LENGTH);
const partsSchema = z
  .array(partSchema)
  .min(1, '请选择要拆的段落')
  .max(1000)
  .refine((all) => all.every((one, index) => index === 0 || one > (all[index - 1] ?? 0)), {
    message: '段落要按先后排列',
  });
export const partialQuoteSchema = z.strictObject({ paragraphs: partsSchema });
export const partialSplitSchema = z.strictObject({
  requestId: z.uuid(),
  fingerprint: fingerprintSchema,
  /** 看到的最近一次只拆几段的任务。在别处又拆过一次的不提交。 */
  lastJobId: z.uuid().nullable(),
  paragraphs: partsSchema,
});
export interface PartialQuote {
  model: TextModelQuote;
  /** 没有填单价时为 null。 */
  estimatedCents: number | null;
  maxCents: number | null;
  /** 段落、模型和价格有一样变了就对不上。 */
  fingerprint: string;
  lastJobId: string | null;
  budget: Budget;
}
