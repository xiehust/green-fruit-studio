import { hideNames } from './names.ts';
import type { SegmentSnapshot, ShotSnapshot } from './snapshot.ts';

/*
 * 哪些镜头的英文拍摄说明能用。提示词里只要还有中文，有的模型就会把它念出来，所以英文里不能剩下别的文字；角色的称呼
 * 除外，它们会换成编号。
 */

/** 不是拉丁字母的文字，例如中文、日文。 */
const FOREIGN = /[^\P{L}\p{Script=Latin}]+/gu;
/** 文字里连着的几截别的文字，不重复。 */
export const findForeign = (text: string): string[] => [...new Set(text.match(FOREIGN))];

const withEnglish = (
  segment: SegmentSnapshot,
  keeps: (shot: ShotSnapshot) => boolean,
): SegmentSnapshot => ({
  ...segment,
  shots: segment.shots.map((shot) => {
    const { english, ...rest } = shot;
    return !english || keeps(shot) ? shot : rest;
  }),
});

/** 不看英文的模型用这一份，这样英文改了，报价和过期都不会变。 */
export const withoutEnglish = (segment: SegmentSnapshot): SegmentSnapshot =>
  segment.shots.some(({ english }) => english) ? withEnglish(segment, () => false) : segment;

export interface UsableEnglish {
  /** 只留下能用的英文。 */
  segment: SegmentSnapshot;
  /** 写了但不能用的，和为什么。 */
  rejected: string[];
  /** 要拍出声音还缺什么。空的就是每个镜头都齐了。 */
  missing: string[];
}

export function pickEnglish(segment: SegmentSnapshot): UsableEnglish {
  const fresh = withEnglish(segment, ({ english }) => !english?.stale);
  const hidden = hideNames(fresh).segment;
  const foreignIn = new Map(
    hidden.shots.map(({ id, english }) => [
      id,
      findForeign(`${english?.text ?? ''}\n${english?.sound ?? ''}`.replace(/人物\d+/g, ' ')),
    ]),
  );
  const isClean = ({ id }: ShotSnapshot) => foreignIn.get(id)?.length === 0;
  const { shots } = segment;
  const mixed = shots.filter((shot) => !isClean(shot));
  const stale = shots.filter(({ english }) => english?.stale);
  const rejected = [
    ...stale.map(
      ({ number, english }) =>
        `镜头 ${number} 的${english?.stale?.join('、')}改过，英文的拍摄说明对不上了，要重新写`,
    ),
    ...mixed.map(
      ({ id, number }) =>
        `镜头 ${number} 的英文拍摄说明里还有别的文字“${foreignIn.get(id)?.slice(0, 3).join('”“')}”，要换成英文；角色的称呼要先加进出场角色`,
    ),
  ];
  const numbers = (list: readonly ShotSnapshot[]) => list.map(({ number }) => number).join('、');
  const unwritten = shots.filter(({ english }) => !english);
  const soundless = shots.filter(({ english }) => english && !english.sound.trim());
  return {
    segment: withEnglish(fresh, isClean),
    rejected,
    missing: [
      ...(unwritten.length > 0 ? [`镜头 ${numbers(unwritten)} 还没有英文的拍摄说明`] : []),
      ...rejected,
      ...(soundless.length > 0 ? [`镜头 ${numbers(soundless)} 没有写要有什么声音`] : []),
    ],
  };
}
