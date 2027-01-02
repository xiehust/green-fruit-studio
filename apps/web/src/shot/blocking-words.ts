import type { StandingSource } from '@green-fruit/shared';

/*
 * “开场站位”旁边写的：拍的时候站位靠什么告诉模型。照接口真的拼出来的说，不在这里猜，见 packages/models 的 standing.ts。
 */

const SENT: Record<StandingSource, string> = {
  opening: '这个镜头从选好的开场图开始拍，站位照那张图，这里写的不发给模型。',
  previz: '这一段照白模拍，站位照白模，这里写的不发给模型。',
  text: '拍的时候，这句话会发给模型。',
  textAndEnglish: '拍的时候，这句话和英文的拍摄说明都会发给模型。',
  english: '站位照英文的拍摄说明，这句话这一次不发。要改站位，改英文里的。',
  englishOnly: '站位照英文的拍摄说明，那里没写的由模型自己定。这里空着就行，要改站位，改英文里的。',
  empty: '可以留空，谁站哪里由模型自己定。写了谁在左、谁在右、各朝哪边，才会告诉它。',
};
/** 写好了英文的都要提醒：英文是照着现在的中文写的。 */
const VOIDS_ENGLISH = '改了这里，英文的拍摄说明就和它对不上了，重新看过之前不会拿去拍。';

export interface BlockingState {
  /** 还没有读到时为 null。 */
  standing: StandingSource | null;
  /** 这个镜头是这一段的第一个，写好了英文的拍摄说明，不管现在的模型看不看。 */
  hasEnglish: boolean;
}
/** 站位现在照英文的拍摄说明。 */
const isInEnglish = (standing: StandingSource | null) =>
  standing === 'textAndEnglish' || standing === 'english' || standing === 'englishOnly';

export const describeBlocking = ({ standing, hasEnglish }: BlockingState): string =>
  `${standing ? SENT[standing] : ''}${hasEnglish || isInEnglish(standing) ? VOIDS_ENGLISH : ''}`;

/** 收起来的时候也看得到要不要填。 */
export const blockingTitle = ({ standing, hasEnglish }: BlockingState): string =>
  standing === 'englishOnly'
    ? '开场站位（空着就行，站位照英文的拍摄说明）'
    : hasEnglish || isInEnglish(standing)
      ? '开场站位（可以留空）'
      : '开场站位（可以留空，两人以上同场时建议填写）';
/** 两人以上同场、又没有英文的，不写的话谁在哪边由模型决定，所以自动展开。 */
export const suggestsBlocking = ({ standing, hasEnglish }: BlockingState, cast: number): boolean =>
  cast >= 2 && !hasEnglish && !isInEnglish(standing);
