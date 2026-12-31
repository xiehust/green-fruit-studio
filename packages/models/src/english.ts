import { findNames, hideNames } from './names.ts';
import type { NameEntry, SegmentSnapshot, ShotSnapshot } from './snapshot.ts';

/*
 * 哪些镜头的英文拍摄说明能用。提示词里只要还有中文，有的模型就会把它念出来，所以英文里不能剩下别的文字；角色的称呼
 * 除外，它们会换成编号。
 */

/** 不是拉丁字母的文字，例如中文、日文。 */
const FOREIGN = /[^\P{L}\p{Script=Latin}]+/gu;
/** 文字里连着的几截别的文字，不重复。 */
export const findForeign = (text: string): string[] => [...new Set(text.match(FOREIGN))];

/**
 * 文字里提到了、却没有在这个镜头出场的角色，写的是文字里的称呼，不重复。分不清是谁的不算；在这个镜头里有画外音的也不算，
 * 提他的声音是对的，照着提醒加进出场角色，反而会被画进画面。
 */
export function findAbsent(
  text: string,
  {
    cast,
    lines,
    names,
  }: {
    cast: readonly string[];
    lines: readonly { characterId: string; offscreen: boolean }[];
    names: readonly NameEntry[];
  },
): string[] {
  const present = new Set([
    ...cast,
    ...lines.flatMap(({ characterId, offscreen }) => (offscreen ? characterId : [])),
  ]);
  return [
    ...new Set(
      findNames(text, names).flatMap(({ name, characterId }) =>
        characterId && !present.has(characterId) ? name : [],
      ),
    ),
  ];
}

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

/** 说的是英文的拍摄说明的问题，要去写英文那里处理。 */
export const isEnglishProblem = (problem: string) =>
  /英文的?拍摄说明/.test(problem) || problem.endsWith(NO_SOUND);

/** 缺的只是要有什么声音时，那一条的结尾。照标准音说的不算缺。 */
export const NO_SOUND = '没有写要有什么声音';

export function pickEnglish(segment: SegmentSnapshot): UsableEnglish {
  /** 有台词的锁着配音拍，用不上写的声音，那里写得不对也不影响画面照英文拍。声音一起拍出来的都用得上。 */
  const usesSound =
    segment.voice !== undefined || segment.shots.every(({ lines }) => lines.length === 0);
  // 只写了声音的，拍的时候当作没有写。
  const fresh = withEnglish(segment, ({ english }) => !english?.stale && isWritten(english));
  const hidden = hideNames(fresh).segment;
  /** 换掉出场的人之后，还剩下的别的文字。没有出场的角色单独列，说得清是谁。 */
  const leftIn = new Map(
    hidden.shots.map(({ id, english }) => {
      const own = [english?.text ?? '', usesSound ? (english?.sound ?? '') : ''].join('\n');
      const text = own.replace(/人物\d+/g, ' ');
      const absent = findAbsent(text, { cast: [], lines: [], names: segment.names }).filter(
        (name) => findForeign(name).length > 0,
      );
      const rest = absent.reduce((all, name) => all.replaceAll(name, ' '), text);
      return [id, { absent, foreign: findForeign(rest) }] as const;
    }),
  );
  const leftOf = ({ id }: ShotSnapshot) => leftIn.get(id) ?? { absent: [], foreign: [] };
  const isClean = (shot: ShotSnapshot) =>
    leftOf(shot).absent.length === 0 && leftOf(shot).foreign.length === 0;
  const { shots } = segment;
  const stale = shots.filter(({ english }) => english?.stale);
  const rejected = [
    ...stale.map(
      ({ number, english }) =>
        `镜头 ${number} 的${english?.stale?.join('、')}改过，英文的拍摄说明对不上了，要重新写`,
    ),
    ...shots.flatMap((shot) => {
      const { absent, foreign } = leftOf(shot);
      const where = `镜头 ${shot.number} 的英文拍摄说明`;
      return [
        ...(absent.length > 0
          ? [`${where}提到了没有出场的角色${quoted(absent)}，${ADD_FIRST}`]
          : []),
        ...(foreign.length > 0 ? [`${where}里还有别的文字${quoted(foreign)}，要换成英文`] : []),
      ];
    }),
  ];
  const numbers = (list: readonly ShotSnapshot[]) => list.map(({ number }) => number).join('、');
  const unwritten = shots.filter(({ english }) => !isWritten(english));
  const soundless = shots.filter(({ english }) => isWritten(english) && !english?.sound.trim());
  return {
    segment: withEnglish(fresh, isClean),
    rejected,
    missing: [
      ...(unwritten.length > 0 ? [`镜头 ${numbers(unwritten)} 还没有英文的拍摄说明`] : []),
      ...rejected,
      ...(soundless.length > 0 ? [`镜头 ${numbers(soundless)} ${NO_SOUND}`] : []),
    ],
  };
}

const isWritten = (english: ShotSnapshot['english']) => Boolean(english?.text.trim());
const quoted = (words: readonly string[]) => `“${words.slice(0, 3).join('”“')}”`;
const ADD_FIRST = '人在画面里的，先加进出场角色；不在画面里的，改写成不提名字';

/** 同一段别的镜头里有、这个镜头却没有出场的人：名字换得掉，可是提示词前面写着画面里没有他。 */
export const remindOfAbsent = ({ shots, names }: SegmentSnapshot): string[] =>
  shots.flatMap(({ number, english, cast, lines }) => {
    const absent = findAbsent(english?.text ?? '', { cast, lines, names });
    return absent.length > 0
      ? [`镜头 ${number} 的英文拍摄说明提到了${quoted(absent)}，但没有在这个镜头出场。${ADD_FIRST}`]
      : [];
  });
