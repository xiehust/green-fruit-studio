import { z } from 'zod';
import { fingerprintSchema, type JobStatus } from './jobs.ts';

export const VOICE_GROUPS = ['woman', 'man', 'elder', 'child', 'special', 'cantonese'] as const;
export type VoiceGroup = (typeof VOICE_GROUPS)[number];
export const VOICE_GROUP_LABELS: Record<VoiceGroup, string> = {
  woman: '女声',
  man: '男声',
  elder: '年长',
  child: '童声',
  special: '特别的',
  cantonese: '粤语',
};

export interface Voice {
  id: string;
  name: string;
  description: string;
  group: VoiceGroup;
  /** 模拟的音色，没有对应的真实声音。 */
  simulated: boolean;
  /** 真的花钱时怎么算的，例如“3.5 元一万字符”。模拟的为空。 */
  priceNote: string;
  /** 选了它，现在能不能生成。不能时写明原因。 */
  problem: string | null;
  /** 试听。模拟的没有。 */
  sample: VoiceSample | null;
}

/** 一个真实音色的试听：同一句话，做过一次之后全部作品共用，再听不花钱。 */
export interface VoiceSample {
  /** 做好了的。还没有做过时为 null。 */
  result: { mediaId: string; durationMs: number; requestId: string } | null;
  /** 还没有结果的那一次，或者等人处理的。 */
  pending: { jobId: string; workId: string; status: JobStatus; requestId: string } | null;
  /** 最近一次没有做成的原因。之后又做成、或者正在做的，为空。 */
  problem: string;
  /** 做一次多少分。 */
  cents: number;
  /** 提交时带上，价格变了就不提交。现在不能做时为 null。 */
  fingerprint: string | null;
}

/** 做一次试听。算在这部作品的预算里。 */
export const voiceSampleSubmissionSchema = z.strictObject({
  requestId: z.uuid(),
  voiceId: z.string().min(1).max(200),
  fingerprint: fingerprintSchema,
});
export type VoiceSampleSubmission = z.input<typeof voiceSampleSubmissionSchema>;
