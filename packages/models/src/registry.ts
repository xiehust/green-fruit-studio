import { randomInt } from 'node:crypto';
import type { KnownSettings, MinimaxSite, Scenario, SpokenDelivery } from '@green-fruit/shared';
import type { StoredTextRequest } from './breakdown-prompt.ts';
import { MAGI_2, MAGI_2_5 } from './magi-2.ts';
import { MINIMAX_H3 } from './minimax-h3.ts';
import { SELF_HOSTED_FASTH3, SELF_HOSTED_H3 } from './self-hosted-h3.ts';
import { SELF_HOSTED_MAGI_2 } from './self-hosted-magi-2.ts';
import { SIMULATED_FRAME_RATE } from './simulated/frame-rate.ts';
import type { SegmentSnapshot } from './snapshot.ts';
import type { VoiceInput } from './sound.ts';
import type { TextPrice } from './text-price.ts';
import type { VendorIdentity, VideoModel, VideoSubmission, VideoUsage } from './video.ts';

/** 模拟的一份：能力、提示词和单价用官方的，但不联网、不花钱，也不用密钥。 */
const simulated = (model: Omit<VideoModel, 'simulated'>): VideoModel => ({
  ...model,
  label: `模拟 ${model.label}`,
  simulated: true,
  protocol: null,
  // 模拟的画面都是同一个程序画的，和官方的不一样。
  frameRate: SIMULATED_FRAME_RATE,
  submitsPerMinute: null,
  consoleUrl: null,
});

/** 能选的全部视频模型。模拟和真实的花费分开算。 */
export const VIDEO_MODELS: readonly VideoModel[] = [
  simulated(MINIMAX_H3),
  simulated(MAGI_2),
  { ...MAGI_2, simulated: false },
  { ...MAGI_2_5, simulated: false },
  { ...SELF_HOSTED_MAGI_2, simulated: false },
  { ...SELF_HOSTED_FASTH3, simulated: false },
  { ...SELF_HOSTED_H3, simulated: false },
];

/** 存在作品和生成段里的编号。模拟的和真实的是两个不同的选择。 */
export const videoModelId = ({ model, simulated: isSimulated }: VendorIdentity) =>
  isSimulated ? `simulated:${model}` : model;

/** 主人还没有另选时，新作品用的视频模型，不花钱。 */
export const DEFAULT_VIDEO_MODEL_ID = videoModelId({ model: MINIMAX_H3.model, simulated: true });

export const findVideoModel = (id: string): VideoModel | undefined =>
  VIDEO_MODELS.find((model) => videoModelId(model) === id);

/** 任务是为哪个模型提交的。以后去掉了某个模型，它的旧任务仍然在，所以可能找不到。 */
export const videoModelOf = (identity: VendorIdentity) => findVideoModel(videoModelId(identity));

/** 视频任务提交时保存的全部内容。 */
export interface VideoInput {
  snapshot: SegmentSnapshot;
  request: Pick<VideoSubmission, 'prompt' | 'durationSeconds' | 'aspectRatio'> & {
    /** 参考图的原图，按提示词里的编号排列。实际发送的是处理后的，另存在 job_files。 */
    imageIds: string[];
    /** 带着哪一版白模，排在参考图后面。不带的不写。 */
    previzId?: string;
    /** 从哪张开场图开始拍，也是 imageIds 的第一张。不从开场图开始的不写。 */
    openingId?: string;
    /** 有没有整段配音。 */
    audio: boolean;
    /** 整段配音要原样留在视频里，不是当作参考音频。 */
    locked?: true;
    /** 没有录音，留在视频里的是一段静音，见 PromptSpec.locksSilence。 */
    silent?: true;
    /** 每个人一段声音样本，各由他的哪几句配音接成，排在参考图后面。只有这样参考音色的模型才有。 */
    voices?: string[][];
    /** 不用配音，照谁的标准音说，台词各在什么时候。照配音拍的没有。 */
    voice?: VoiceInput;
    /** 这一次用的随机种子，每个候选都不同。只有自己选种子的模型才有。 */
    seed?: number;
  };
  /** 在别处做好、导进来的才有。这时 snapshot 只用来知道每个镜头在哪一截，request 里没有提示词。 */
  imported?: ImportedFile;
  scenario: Scenario;
}

/** 在别处做好、导进来的视频，见 ADR 0038。也是一个视频候选，但没有请模型生成，不花钱。 */
export const IMPORTED_VIDEO = { model: 'imported', label: '导入的', simulated: false };
/** 导进来的文件是什么样。 */
export interface ImportedFile {
  /** 文件原来的名字。 */
  name: string;
  /** 存下来的每秒几帧。 */
  frameRate: number;
  /** 画面原样留下，没有重新编码。 */
  isOriginal: boolean;
}

/**
 * 导进来时记下的内容。只留镜头和台词：它不是照定稿和提示词做的，记着那些，定稿就撤不回来了，也会以为它会过期。
 */
export function importedInput(
  { aspectRatio, style, shots, span }: SegmentSnapshot,
  imported: ImportedFile,
  durationMs: number,
): VideoInput {
  const nothing = { approvedId: '', name: '', description: '', images: [] };
  return {
    snapshot: {
      ...{ aspectRatio, style, shots, time: '', blocking: '', location: nothing },
      ...{ characters: [], names: [] },
      ...(span ? { span } : {}),
    },
    request: {
      ...{ prompt: '', durationSeconds: durationMs / 1000, aspectRatio, imageIds: [] },
      audio: false,
    },
    imported,
    scenario: 'success',
  };
}

/** 照提交时写定的请求，该有多少用量。白模和视频等长。 */
export const requestedUsage = ({
  durationSeconds,
  imageIds,
  previzId,
}: Pick<VideoInput['request'], 'durationSeconds' | 'imageIds' | 'previzId'>): VideoUsage => ({
  seconds: durationSeconds,
  images: imageIds.length,
  videoSeconds: previzId ? durationSeconds : 0,
});

/**
 * 自己选种子的模型，提交时给每个候选换一个新的。同一个种子会画出同一个样子，参考图又是同一个种子画的时，画面还会
 * 过度锐化。不能在报价时就选：那样每次报价的指纹都不同。
 */
export const withSeed = <Input extends { request: object }>(
  identity: VendorIdentity,
  input: Input,
): Input =>
  videoModelOf(identity)?.picksSeed
    ? { ...input, request: { ...input.request, seed: randomInt(SEED_LIMIT) } }
    : input;
/** 种子是 32 位的正整数。 */
const SEED_LIMIT = 2 ** 31;

/** 人上传的录音也是一个配音候选，但没有请模型生成，不花钱。 */
export const RECORDING_MODEL = { model: 'recording', label: '自己上传', simulated: false };

export interface SpeechInput {
  text: string;
  /** 自己上传的录音没有音色，为空。 */
  voiceId: string;
  /** 自己上传的录音。 */
  uploaded?: true;
  /** 上传的录音几乎听不到声音，可能没有录上。只用来提醒。 */
  quiet?: true;
  /** 音色试听没有。 */
  characterId?: string;
  /** 真实的用了哪个站点。 */
  site?: MinimaxSite;
  /** 怎么念。全都自动、或者这个声音用不上时没有。 */
  delivery?: SpokenDelivery;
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
  /** 只拆这一集剧本里的这几段，换剧本时用。paragraphs 里也只有它们。拆整集时没有。 */
  only?: number[];
}

/** 外面的 agent 自己拆的那一份保存的内容。没有请模型，所以没有提示词和单价。 */
export type AgentBreakdownInput = Pick<BreakdownInput, 'title' | 'paragraphs' | 'known'>;
