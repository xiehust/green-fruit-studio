import { z } from 'zod';
import { type BatchPlace, batchScopeSchema } from './batch.ts';
import { ACTIVITY_LABELS, fingerprintSchema } from './jobs.ts';
import type { ShotLink } from './shots.ts';

/*
 * 给一集补声音，见 ADR 0030：现场声一段一条，环境声一个地点一条。做好了自动用上，不用选。
 */

const soundFields = {
  scope: batchScopeSchema,
  /** 给有台词的段补现场声。 */
  fields: z.boolean().default(true),
  /** 给用到的地点做环境声。 */
  beds: z.boolean().default(true),
  /** 照角色的标准音把台词重说一遍，见 ADR 0031。和上面两样分开做。 */
  voices: z.boolean().default(false),
  /** 已经有的也重做。平常只做没有的和不能用的。 */
  remake: z.boolean().default(false),
  /** 不做的段和地点。 */
  exclude: z.array(z.uuid()).max(600).default([]),
};
const isApart = ({ voices, fields, beds }: { voices: boolean; fields: boolean; beds: boolean }) =>
  !voices || (!fields && !beds);
const APART = '重说台词和补声音要分开做，请把 fields 和 beds 写成 false';
export const soundQuoteSchema = z.strictObject(soundFields).refine(isApart, APART);
export type SoundOptions = z.input<typeof soundQuoteSchema>;
/** 提交。选项要和看到的一样，再带上指纹：内容变了、别处又做过，就一个都不提交。 */
export const soundSubmissionSchema = z
  .strictObject({
    ...soundFields,
    requestId: z.uuid(),
    fingerprint: fingerprintSchema,
  })
  .refine(isApart, APART);
export type SoundSubmission = z.input<typeof soundSubmissionSchema>;

/**
 * 一段或者一个地点的声音现在怎么样。
 *
 * none：还没有做。blocked：做不了，problem 写明原因。busy：正在做。off、stalled：交了，但是机器没开，或者查不到进展，
 * 见 Stall。waiting：还没有交成，会自己再试，例如机器上不是原版的权重，原因在 problem 里。attention：状态不明之类，要主人处理，处理之前不能再做。checking：做好了，后台还在处理。done：正在用。
 * stale：正在用，但是写的声音后来改过。fallback：重做过，新的没有做成或者不能用，用的还是以前那一条。talking、silent：做
 * 好了，但是里面有人说话，或者没有声音，没有用。covered：重说的台词里已经有现场声，不用另外补。doubtful、unchecked：台词
 * 重说好了，但是核对没有过，或者没有核对，主人听过说对才用。replaced：重说好了，主人选了放配音或者
 * 视频自己的声音。failed：上一次没有做成。
 */
export type SoundState =
  | 'none'
  | 'blocked'
  | 'busy'
  | 'off'
  | 'stalled'
  | 'waiting'
  | 'attention'
  | 'checking'
  | 'done'
  | 'stale'
  | 'fallback'
  | 'talking'
  | 'silent'
  | 'covered'
  | 'doubtful'
  | 'unchecked'
  | 'replaced'
  | 'failed';
export const SOUND_STATE_LABELS: Record<SoundState, string> = {
  none: '还没有做',
  blocked: '做不了',
  busy: '正在做',
  off: `${ACTIVITY_LABELS.off}，等着`,
  stalled: ACTIVITY_LABELS.stalled,
  waiting: '等着，还没有交给机器',
  attention: '要你处理',
  checking: '做好了，正在处理',
  done: '用着',
  stale: '用着，写的声音后来改过',
  fallback: '用着以前的，重做的没有用上',
  talking: '里面像是有人在说话，没有用',
  silent: '做出来没有声音，没有用',
  covered: '重说的台词里已经有',
  doubtful: '核对没有过，还没有用，请听一遍',
  unchecked: '没有核对，还没有用，请听一遍',
  replaced: '做好了，你选的是放别的声音',
  failed: '上一次没有做成',
};
/** 现在怎么样。重说的台词，过期的多半是换过标准音。 */
export function soundStateLabel({
  kind,
  state,
  isPlaying,
  isPartial,
}: Pick<SoundItem, 'kind' | 'state' | 'isPlaying' | 'isPartial'>): string {
  if (kind === 'voice' && state === 'stale') return '用着，标准音、语气或者写的声音后来换过';
  if (isPartial && state === 'none') return '还有人没有照标准音说';
  // 没有别的声音能放。
  if (isPlaying && state === 'doubtful') return '核对没有过，先放着，请听一遍';
  if (isPlaying && state === 'unchecked') return '没有核对，先放着，请听一遍';
  return SOUND_STATE_LABELS[state];
}
/** 交上去了，还没有结果。 */
export const isSoundPending = (state: SoundState) =>
  state === 'busy' ||
  state === 'off' ||
  state === 'stalled' ||
  state === 'waiting' ||
  state === 'attention';

export interface SoundItem {
  kind: 'field' | 'bed' | 'voice';
  /** 段或者地点的编号。 */
  id: string;
  /** 地点的名称。现场声是空的，用镜头编号说。 */
  name: string;
  /** 用到它的镜头，按先后。 */
  shots: ShotLink[];
  /** 要有的声音，英文，每个镜头一段；环境声只有一段。 */
  sounds: string[];
  state: SoundState;
  /** 做不了的原因，上一次为什么没有做成，或者在等什么。没有时是空的。 */
  problem: string;
  /** 核对出来的细节，里面有台词的内容。没有时不写。 */
  details?: string[];
  /** 去哪里处理。 */
  place: BatchPlace | null;
  /** 最近的一次任务。 */
  jobId: string | null;
  /** 用着的声音文件。 */
  mediaId: string | null;
  /** 重说的台词：成片里正在放它。没有别的声音能放时，核对没有过的也先放着。 */
  isPlaying?: true;
  /** 不是重说的，拍的时候就照标准音说，放的是视频自己的声音。 */
  isNative?: true;
  /** 拍的时候照了标准音，里面还有人没有照自己的标准音说过。 */
  isPartial?: true;
  /** 这一次会做。 */
  included: boolean;
}

export interface SoundQuote {
  workId: string;
  items: SoundItem[];
  modelLabel: string;
  /** 用主人自己的机器，不收钱。 */
  free: boolean;
  /** 要多久，费用怎么算。 */
  waitNote: string;
  priceNote: string;
  /** 一条都不能做的原因，例如没有设置机器。能做时为 null。 */
  problem: string | null;
  /** 提交时带上。没有要做的为 null。 */
  fingerprint: string | null;
}

/** 给人看的名称，例如“镜头 3、4 的现场声”。 */
export const soundName = ({ kind, name, shots }: Pick<SoundItem, 'kind' | 'name' | 'shots'>) =>
  kind === 'bed'
    ? `${name}的环境声`
    : `镜头 ${shots.map(({ number }) => number).join('、')} ${kind === 'field' ? '的现场声' : '照角色的声音重说'}`;
