import { LYRIC_MIN_MS, type Lyric } from './lyrics.ts';
import { type SongTiming, sungCharacters } from './music.ts';

/*
 * 歌对过歌词之后，每句几时唱是知道的。这一集的台词写的就是歌词时，把时间直接搬过来，不用再填一遍，见 ADR 0038。只认一字不差
 * 的，不差的是标点、空格和大小写；对不上的不猜，留给人标。
 */

/** 歌词里不停顿的一小段：一行，或者一行里空格隔开的一截。一句台词正好是连着的几小段。 */
export interface SungPhrase {
  text: string;
  startMs: number;
  endMs: number;
}

/** 一首歌的全部小段，按先后。 */
export function phrasesOf({ lines }: Pick<SongTiming, 'lines'>): SungPhrase[] {
  return lines.flatMap(({ text, characters }) => {
    const phrases: SungPhrase[] = [];
    let at = 0;
    for (const { text: one, startMs, endMs } of characters) {
      const found = text.indexOf(one, at);
      const last = phrases.at(-1);
      if (last && found === at) {
        last.text += one;
        last.endMs = endMs;
      } else phrases.push({ text: one, startMs, endMs });
      at = Math.max(at, found) + one.length;
    }
    return phrases;
  });
}

const plain = (text: string) => sungCharacters(text).join('').replaceAll("'", '').toLowerCase();

/**
 * 这几句台词在歌里几时唱，只给找得到的。先后要和歌里一样，找到的字越多越好；唱了几遍、台词只写了一遍的，用最早的那一遍。
 * fromMs 是从歌的哪里放起，前面没有放到的不用。
 */
export function lyricsFrom(
  phrases: readonly SungPhrase[],
  lines: readonly { lineId: string; text: string }[],
  fromMs = 0,
): Lyric[] {
  const heard = phrases
    .filter(({ endMs }) => endMs > fromMs)
    .map((one) => ({ ...one, text: plain(one.text) }));
  const wanted = lines.map(({ text }) => plain(text));
  /** 从第几小段开始正好是这一句时，唱到第几小段为止。不是就为 0。 */
  const endOf = (text: string, from: number): number => {
    let length = 0;
    for (let index = from; index < heard.length; index += 1) {
      const next = heard[index]?.text ?? '';
      if (!text.startsWith(next, length)) return 0;
      length += next.length;
      if (length === text.length) return index + 1;
    }
    return 0;
  };
  // 从后往前算：第 line 句起、第 from 小段起，最多能对上多少个字。一句总用最早能对上的，给后面留的最多。
  const width = heard.length + 1;
  const best = new Uint32Array((lines.length + 1) * width);
  const starts = new Int32Array(lines.length * width).fill(-1);
  for (let line = lines.length - 1; line >= 0; line -= 1) {
    const text = wanted[line] ?? '';
    let start = -1;
    let reached = 0;
    for (let from = heard.length; from >= 0; from -= 1) {
      const end = text ? endOf(text, from) : 0;
      if (end > 0) {
        start = from;
        reached = text.length + (best[(line + 1) * width + end] ?? 0);
      }
      const skipped = best[(line + 1) * width + from] ?? 0;
      const isUsed = start >= 0 && reached >= skipped;
      best[line * width + from] = isUsed ? reached : skipped;
      if (isUsed) starts[line * width + from] = start;
    }
  }
  const found: Lyric[] = [];
  let from = 0;
  lines.forEach(({ lineId }, line) => {
    const start = starts[line * width + from] ?? -1;
    if (start < 0) return;
    from = endOf(wanted[line] ?? '', start);
    const startMs = heard[start]?.startMs ?? 0;
    const endMs = Math.max(heard[from - 1]?.endMs ?? 0, startMs + LYRIC_MIN_MS);
    found.push({ lineId, startMs, endMs });
  });
  return found;
}

/** 换了一首歌：找得到的照新的，找不到的先留着原来的时间，标出来让主人重新对。 */
export const carryLyrics = (lyrics: readonly Lyric[], found: readonly Lyric[]): Lyric[] => [
  ...lyrics.flatMap(({ lineId, startMs, endMs }) =>
    found.some((one) => one.lineId === lineId)
      ? []
      : { lineId, startMs, endMs, outdated: true as const },
  ),
  ...found,
];

/** 把找到的写进去。keeps 是已经有时间的那几句不动，平常照新找到的换。 */
export function fillLyrics(
  lyrics: readonly Lyric[],
  found: readonly Lyric[],
  { keeps = false }: { keeps?: boolean } = {},
): Lyric[] {
  const has = (list: readonly Lyric[], { lineId }: Lyric) =>
    list.some((one) => one.lineId === lineId);
  return keeps
    ? [...lyrics, ...found.filter((one) => !has(lyrics, one))]
    : [...lyrics.filter((one) => !has(found, one)), ...found];
}
