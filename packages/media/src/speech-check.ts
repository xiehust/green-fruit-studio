import {
  type CheckedLine,
  isShortLine,
  type SpeechCheck,
  splitBySpeaker,
  type TimeSpan,
} from '@green-fruit/shared';
import { pinyin } from 'pinyin-pro';
import type { Heard, HeardWord } from './ears.ts';

/*
 * 听写出来的和台词逐字对一遍：漏了哪些、说错哪些、多说了什么，每一句实际几时说。同音的字不算错，听写本来就分不清；
 * 平翘舌和前后鼻音也不算，小的模型常常听混。
 */

const DIGITS = '零一二三四五六七八九';
const HAN = /\p{Script=Han}/u;

interface Sound {
  char: string;
  key: string;
}
/** 念出来的每个字和它的读音。标点、字母不看，数字一个一个念。 */
function soundsOf(text: string): Sound[] {
  const chars = [...text.replace(/\d/g, (digit) => DIGITS[Number(digit)] ?? '')].filter((char) =>
    HAN.test(char),
  );
  const syllables = pinyin(chars.join(''), { toneType: 'none', type: 'array' });
  return chars.map((char, index) => ({ char, key: plain(syllables[index] ?? char) }));
}
const plain = (syllable: string) =>
  syllable
    .replace(/^([zcs])h/, '$1')
    .replace(/([ie])ng$/, '$1n')
    .replaceAll('ü', 'v');

/** 一个字对上了哪个听到的字；没有对上的为 null。 */
type Pairing = { heard: number | null; isSame: boolean }[];

/** 编辑距离最小的对法。台词的每个字，和多出来的字各在哪里。 */
function align(
  wanted: readonly Sound[],
  heard: readonly Sound[],
): { pairs: Pairing; extra: number[] } {
  const [rows, columns] = [wanted.length + 1, heard.length + 1];
  const cost = Array.from({ length: rows }, (_, row) => {
    const line = new Uint16Array(columns);
    line[0] = row;
    return line;
  });
  const at = (row: number, column: number) => cost[row]?.[column] ?? 0;
  const isSame = (row: number, column: number) => wanted[row]?.key === heard[column]?.key;
  for (let column = 0; column < columns; column += 1) (cost[0] as Uint16Array)[column] = column;
  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      (cost[row] as Uint16Array)[column] = Math.min(
        at(row - 1, column) + 1,
        at(row, column - 1) + 1,
        at(row - 1, column - 1) + (isSame(row - 1, column - 1) ? 0 : 1),
      );
    }
  }
  const pairs: Pairing = wanted.map(() => ({ heard: null, isSame: false }));
  const extra: number[] = [];
  let [row, column] = [wanted.length, heard.length];
  while (row > 0 || column > 0) {
    const same = row > 0 && column > 0 && isSame(row - 1, column - 1);
    if (row > 0 && column > 0 && at(row, column) === at(row - 1, column - 1) + (same ? 0 : 1)) {
      pairs[row - 1] = { heard: column - 1, isSame: same };
      row -= 1;
      column -= 1;
    } else if (column > 0 && at(row, column) === at(row, column - 1) + 1) {
      extra.unshift(column - 1);
      column -= 1;
    } else row -= 1;
  }
  return { pairs, extra };
}

/**
 * 听写写的时刻比真的开口早：真的 H3 重说的三句，早 0.22 到 0.24 秒，最后一个字写的时刻之后再过 0.1 到 0.2 秒说完。字幕
 * 略早一点出来、略晚一点收才自然。
 */
const TO_START_MS = 160;
const TO_END_MS = 220;
/** 和请它说的时间差这么多以内，照请它说的写，听写的时间本来就只准到这样。 */
const ON_TIME_MS = 250;

/**
 * 对一条重说的声音。lines 是视频里的全部台词，按先后，isOwn 是这个人的，时间是请它说的。别人的那几段最后不用他的声音，
 * 说错、多说都不管。isEstimated 是请它说的时间只是按字数估的，照真的说的时候记。
 */
export function checkSpeech(
  { words, alike }: Heard,
  lines: readonly (TimeSpan & { lineId: string; text: string; isOwn: boolean })[],
  { isEstimated = false }: { isEstimated?: boolean } = {},
): SpeechCheck {
  const heard = words.flatMap((word): (Sound & HeardWord)[] =>
    soundsOf(word.text).map((sound) => ({ ...word, ...sound })),
  );
  // 多音字要连着上下文才念得准，所以整串一起再取一遍。
  const readings = soundsOf(heard.map(({ char }) => char).join(''));
  for (const [index, { key }] of readings.entries()) {
    const own = heard[index];
    if (own) own.key = key;
  }
  const wanted = lines.flatMap((line) => soundsOf(line.text).map((sound) => ({ ...sound, line })));
  const { pairs, extra } = align(wanted, heard);
  const compared = lines.map((line) => {
    const own = wanted.flatMap((one, at) =>
      one.line === line ? [{ ...one, ...(pairs[at] ?? { heard: null, isSame: false }) }] : [],
    );
    const times = own.map(({ heard: at, isSame }) =>
      isSame && at !== null ? heard[at]?.atMs : undefined,
    );
    return { line, own, isHeard: times[0] !== undefined, ...placeOf(line, times, isEstimated) };
  });
  const placed = compared.map(({ line, startMs, endMs, ...rest }, index) => {
    const next = compared[index + 1];
    // 后面留的那一点余地，不碰到真的听到的下一句。没有听出下一句的不截，不然他的话会少半截。
    const latest = next?.isHeard ? Math.max(startMs + 1, next.startMs) : Number.POSITIVE_INFINITY;
    return { ...rest, line, startMs, endMs: Math.min(endMs, latest) };
  });
  const checked = placed.flatMap(({ line, own, startMs, endMs }): CheckedLine[] => {
    if (!line.isOwn) return [];
    let inRow = 0;
    let wrongInRow = 0;
    for (const { isSame } of own) {
      inRow = isSame ? 0 : inRow + 1;
      wrongInRow = Math.max(wrongInRow, inRow);
    }
    const said = own.flatMap(({ heard: at }) => (at === null ? [] : (heard[at] ?? [])));
    return [
      {
        ...{ lineId: line.lineId, said: said.map(({ char }) => char).join('') },
        missed: own.map(({ char, isSame }) => (isSame ? '' : char)).join(''),
        ...{ total: own.length, wrong: own.filter(({ isSame }) => !isSame).length, wrongInRow },
        ...{ startMs, endMs },
      },
    ];
  });
  const parts = splitBySpeaker(
    placed.map(({ line, startMs, endMs }) => ({ speakerId: String(line.isOwn), startMs, endMs })),
    Number.POSITIVE_INFINITY,
  );
  const isOwnPart = (atMs: number) =>
    parts.findLast(({ startMs }) => startMs <= atMs)?.speakerId === 'true';
  return {
    lines: checked,
    others: placed.flatMap(({ line, startMs, endMs }) =>
      line.isOwn ? [] : [{ lineId: line.lineId, startMs, endMs }],
    ),
    extra: extra
      .flatMap((at) => heard[at] ?? [])
      .filter(({ atMs }) => isOwnPart(atMs))
      .map(({ char }) => char)
      .join(''),
    alike,
  };
}

/**
 * 一句实际几时说。第一个或最后一个字没有听出来的，那一头照请它说的时间，但是听得出还在说的那一段都算在里面。时间是估的
 * 时，听到几时就是几时。
 */
function placeOf(
  line: TimeSpan & { text: string },
  times: readonly (number | undefined)[],
  isEstimated: boolean,
): TimeSpan {
  const heard = times.filter((atMs) => atMs !== undefined);
  const [first, last] = [heard[0], heard.at(-1)];
  if (first === undefined || last === undefined) return timesOf(line);
  const near = (measured: number, asked: number) =>
    !isEstimated && Math.abs(measured - asked) <= ON_TIME_MS
      ? asked
      : Math.max(0, Math.round(measured));
  const [from, to] = [near(first + TO_START_MS, line.startMs), near(last + TO_END_MS, line.endMs)];
  const startMs = times[0] === undefined ? Math.min(from, line.startMs) : from;
  // 大吼一声，听写只给出开口的时刻，人还在喊，所以至少到请它说完的时候。
  const isOpen = times.at(-1) === undefined || isShortLine(line.text);
  const endMs = isOpen ? Math.max(to, line.endMs) : to;
  return endMs > startMs ? { startMs, endMs } : timesOf(line);
}
const timesOf = ({ startMs, endMs }: TimeSpan): TimeSpan => ({ startMs, endMs });
