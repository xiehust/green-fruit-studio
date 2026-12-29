import { z } from 'zod';
import type { BreakdownContent, SegmentLimits } from './breakdown.ts';
import type { BreakdownIssue, KnownSettings } from './breakdown-check.ts';
import { type Budget, fingerprintSchema, type Job } from './jobs.ts';
import { SCRIPT_EPISODES_MAX, type ScriptFormat } from './script.ts';
import type { Episode } from './shots.ts';

/** 剧本页读到和提交的数据。 */

/**
 * 拆分几集，每集一个任务。带上看到的报价的指纹，模型或单价变了就不提交；lastJobId 是看到的这一集最近一次
 * 拆分，没有拆过为 null：在别处又拆过一次的也不提交，免得没有刷新的页面不知不觉再花一次。
 */
export const breakdownSubmissionSchema = z.strictObject({
  requestId: z.uuid(),
  fingerprint: fingerprintSchema,
  scriptEpisodes: z
    .array(z.strictObject({ id: z.uuid(), lastJobId: z.uuid().nullable() }))
    .min(1, '请选择要拆的集')
    .max(SCRIPT_EPISODES_MAX)
    .refine((all) => new Set(all.map(({ id }) => id)).size === all.length, '同一集选了两次'),
});

/** 现在用哪个文字模型来拆。 */
export interface TextModelQuote {
  modelLabel: string;
  /** 只按格式拆，不花钱。 */
  simulated: boolean;
  /** 有没有填单价。没有时只记用量，不显示金额。 */
  priced: boolean;
  /** 选好的模型现在用不了的原因，例如已经停用、密钥解不开。能用时为 null。 */
  problem: string | null;
  fingerprint: string;
}

export interface BreakdownSummary {
  id: string;
  /** 拆出它的任务，用量和花费记在上面。 */
  jobId: string;
  createdAt: string;
  modelLabel: string;
  simulated: boolean;
  version: number;
  scenes: number;
  shots: number;
  /** 还剩几个必须处理的问题，处理完才能确认。确认过的为 0。 */
  blocking: number;
  /** 确认之后建好的集。还没有确认，或者那一集已经删除时为 null。 */
  episodeId: string | null;
}

export interface ScriptEpisodeSummary {
  id: string;
  /** 剧本里的第几集。 */
  order: number;
  title: string;
  /** 字数，不算空白。 */
  characters: number;
  /** 拆这一集大约要多少分，按一次就合格算，提交时占用这么多。没有填单价时为 null。 */
  estimatedCents: number | null;
  /**
   * 最多可能要多少分：第一次不合格时会带着错误再问一次，而且两次都写到输出上限。
   * 界面要和 estimatedCents 一起写明，因为实际花费可能超过占用的金额。没有填单价时为 null。
   */
  maxCents: number | null;
  /** 最近一次拆分任务。 */
  job: Job | null;
  /** 全部拆分稿，新的在前。 */
  breakdowns: BreakdownSummary[];
  /** 现在用着它的那一集：由它确认的，或者后来换成了它。换成别的剧本之后为 null。 */
  usedBy: string | null;
}

export interface Script {
  id: string;
  name: string;
  format: ScriptFormat;
  /** 文件里没有导入的内容，例如“图片”“脚注和尾注”。 */
  notes: string[];
  createdAt: string;
  createdBy: string;
  episodes: ScriptEpisodeSummary[];
}

export interface WorkScripts {
  work: { id: string; name: string };
  /** 新的在前。 */
  scripts: Script[];
  model: TextModelQuote;
  budget: Budget;
  workerRunning: boolean;
}

/** 一集的原文，还没有拆的时候也能看。 */
export interface ScriptEpisode extends ScriptEpisodeSummary {
  work: { id: string; name: string };
  script: { id: string; name: string; format: ScriptFormat; notes: string[] };
  /** 第 n 段是 paragraphs[n - 1]。 */
  paragraphs: string[];
  /** 全部拆分任务，新的在前。 */
  jobs: Job[];
  model: TextModelQuote;
  workerRunning: boolean;
}

export interface BreakdownVersion {
  version: number;
  /** 没收到回答时，靠它查清楚那一次到底存了没有，不管后面又改过几次。 */
  saveId: string;
  label: string;
  at: string;
  by: string;
}

/** 按现在的拆分稿，做完这一集大约要多少钱。 */
export interface EpisodeEstimate {
  cents: number;
  parts: { label: string; cents: number }[];
}

/** 确认剧本时，除了新的一集还加了什么。已有角色的是加进去的造型和别名。 */
export interface ConfirmAdded {
  characters: string[];
  looks: string[];
  locations: string[];
  aliases: { characterId: string; names: string[]; saveId: string; beforeSaveId: string }[];
}
export interface ConfirmedEpisode extends Episode {
  added: ConfirmAdded;
}

export interface Breakdown {
  id: string;
  jobId: string;
  work: { id: string; name: string };
  scriptEpisode: { id: string; order: number; title: string; scriptName: string };
  modelLabel: string;
  simulated: boolean;
  createdAt: string;
  paragraphs: string[];
  content: BreakdownContent;
  version: number;
  saveId: string;
  /** 由 checkBreakdown 得出。界面编辑时用同一个函数马上重新算，不用等保存。 */
  issues: BreakdownIssue[];
  /** checkBreakdown 和 groupSegments 要用的。 */
  known: KnownSettings;
  limits: SegmentLimits;
  /** 模型回答里没有做好的地方，拆好之后不再变。 */
  problems: string[];
  estimate: EpisodeEstimate;
  /** 确认之后不能再改。那一集删除之后，可以重新确认。 */
  confirmed: { episodeId: string; at: string; by: string } | null;
  /** 同一集剧本的另一份拆分稿已经确认成了哪一集。再确认会多出一集。 */
  otherEpisodeId: string | null;
  /** 每一版，新的在前。 */
  history: BreakdownVersion[];
}
