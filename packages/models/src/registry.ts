import type { KnownSettings, Scenario } from '@green-fruit/shared';
import type { StoredTextRequest } from './breakdown-prompt.ts';
import { MINIMAX_H3 } from './minimax-h3.ts';
import type { SegmentSnapshot } from './snapshot.ts';
import { SPEECH_28_HD, type SpeechModel } from './speech.ts';
import type { TextPrice } from './text-price.ts';
import type { VideoModel, VideoSubmission } from './video.ts';

/**
 * 现在能用的模型。目前只有模拟的：能力和单价用官方数值，但不联网、不花钱。
 * 接入真实接口时在这里加上 simulated 为 false 的一份，两种花费分开算。
 */
export const VIDEO_MODEL: VideoModel = {
  ...MINIMAX_H3,
  label: `模拟 ${MINIMAX_H3.label}`,
  simulated: true,
};
export const SPEECH_MODEL: SpeechModel = {
  ...SPEECH_28_HD,
  label: `模拟 ${SPEECH_28_HD.model}`,
  simulated: true,
};

/** 视频任务提交时保存的全部内容。 */
export interface VideoInput {
  snapshot: SegmentSnapshot;
  request: Pick<VideoSubmission, 'prompt' | 'durationSeconds' | 'aspectRatio'> & {
    /** 参考图的原图，按提示词里的编号排列。实际发送的是处理后的，另存在 job_files。 */
    imageIds: string[];
    /** 有没有整段配音。 */
    audio: boolean;
  };
  scenario: Scenario;
}

export interface SpeechInput {
  text: string;
  voiceId: string;
  characterId: string;
  scenario: Scenario;
}

/** 拆剧本的任务提交时保存的全部内容。 */
export interface BreakdownInput {
  title: string;
  paragraphs: string[];
  /** 提交时作品里已有的角色和地点。 */
  known: KnownSettings;
  promptVersion: number;
  /** 实际发出的内容，包括提示词。 */
  request: StoredTextRequest;
  /** 没有填单价时为 null，只记用量。 */
  price: TextPrice | null;
}
