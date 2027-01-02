import { expect, test } from 'vitest';
import {
  describeDoubts,
  findDoubts,
  type HeardDifference,
  isSameLyrics,
  LYRICS_MAX_LENGTH,
  lyricsProblem,
  musicRequestSchema,
  type SongTiming,
  sectionLabel,
  sungCharacters,
  toModelLyrics,
} from '../src/index.ts';

test('歌词：段落中英文和编号都认，发出去的是英文；没有写段落的算主歌；空行只留段落之间的', () => {
  const lyrics = '\n晚风 来\n\n\n[副歌 2]\n等你\n【尾奏】\n靠岸\n[pre-chorus]\nlet it go';
  expect(toModelLyrics(lyrics)).toBe(
    '[Verse]\n晚风 来\n\n[Chorus]\n等你\n\n[Outro]\n靠岸\n\n[Pre-Chorus]\nlet it go\n',
  );
  expect(sectionLabel('Pre-Chorus')).toBe('导歌');
  expect(sectionLabel('Hook')).toBe('Hook');
  expect(isSameLyrics('[主歌]\n晚风', '\n[Verse]\n 晚风 \n')).toBe(true);
  expect(isSameLyrics('晚风', '晚风。')).toBe(false);
});

test('歌词：认不出的段落、只有段落没有字的，说得出怎么改', () => {
  expect(lyricsProblem('[主哥]\n晚风')).toContain('认不出段落“主哥”，只能写 [前奏]');
  // 段落和词写在一行的：方括号里的字会被唱出来，每句的时间也对不上。
  for (const mixed of ['[副歌]等你靠岸', '等你靠岸 [尾奏]', '【主歌】晚风 来', '等你（啊）[x2]']) {
    expect(lyricsProblem(`[主歌]\n晚风\n${mixed}`)).toContain(`“${mixed}”：段落要单独写一行`);
  }
  expect(lyricsProblem('[主歌]\n等你（啊）')).toBeNull();
  expect(lyricsProblem('[主歌]\n\n……')).toBe('还没有写歌词');
  expect(lyricsProblem('晚风')).toBeNull();
  // 特别长的也马上有结果。
  const long = `[${'主'.repeat(LYRICS_MAX_LENGTH)}\n${' 1'.repeat(LYRICS_MAX_LENGTH)}`;
  const from = performance.now();
  lyricsProblem(long);
  toModelLyrics(long);
  expect(performance.now() - from).toBeLessThan(200);
});

test('提交：首数最多 6，配乐的秒数有范围，歌要有词', () => {
  const common = { requestId: crypto.randomUUID(), name: '海', model: 'x', cents: 0 };
  const song = { ...common, makes: 'song', lyrics: '晚风', style: 'pop' };
  const score = { ...common, makes: 'score', description: 'calm', seconds: 30 };
  const ok = (input: object) => musicRequestSchema.safeParse(input).success;
  expect(musicRequestSchema.parse(song).count).toBe(4);
  expect([song, score, { ...song, count: 6 }].map(ok)).toEqual([true, true, true]);
  const wrong = [
    ...[
      { ...song, count: 7 },
      { ...song, lyrics: '[主歌]' },
      { ...song, seconds: 30 },
    ],
    ...[
      { ...score, seconds: 4 },
      { ...score, seconds: 381 },
      { ...score, lyrics: '晚风' },
    ],
    { ...song, lyrics: `${'字'.repeat(LYRICS_MAX_LENGTH + 1)}` },
  ];
  expect(wrong.map(ok)).toEqual(wrong.map(() => false));
});

/** 两句，每个字 100 毫秒。 */
const timing = (differences: HeardDifference[], clear = [0.9, 0.9]): SongTiming => {
  let at = 0;
  return {
    ...{ durationMs: 2000, bpm: 70, beats: [], downbeats: [], differences },
    lines: ['晚风吹', '等你 来'].map((text, index) => {
      const characters = sungCharacters(text).map((one) => {
        at += 100;
        return { text: one, startMs: at - 100, endMs: at };
      });
      return {
        ...{ section: 'Verse', text, startMs: characters[0]?.startMs ?? 0, endMs: at },
        ...{ clear: clear[index] ?? 0, characters },
      };
    }),
  };
};
const different = (at: number, wanted: string, heard: string): HeardDifference => ({
  ...{ kind: 'different', at, wanted, heard },
});

test('可疑的字：标在自己那一句，跨两句的两边都标；多唱的算在前一句；含糊的整句说', () => {
  expect(findDoubts(timing([]))).toEqual([
    { characters: [], note: '' },
    { characters: [], note: '' },
  ]);
  expect(describeDoubts(timing([]))).toBe('歌词都对得上');
  // 唱出来一样的字，听写分不出写的是哪一个，不算；别的字照旧。
  expect(describeDoubts(timing([different(1, '地', '的')]))).toBe('歌词都对得上');
  expect(describeDoubts(timing([different(1, '地风', '的疯')]))).toBe('1 句可能没唱准');
  const across = timing([different(2, '吹等', '翠灯')]);
  expect(findDoubts(across)).toEqual([
    { characters: [2], note: '“吹等”听成“翠灯”' },
    { characters: [0], note: '“吹等”听成“翠灯”' },
  ]);
  const more = timing(
    [
      { kind: 'extra', at: 3, wanted: '', heard: '啦啦' },
      { kind: 'missing', at: 5, wanted: '来', heard: '' },
      { kind: 'extra', at: 6, wanted: '', heard: '再唱一遍再唱一遍再唱一遍再唱一遍' },
    ],
    [0.2, 0.9],
  );
  expect(findDoubts(more)).toEqual([
    { characters: [], note: '唱得含糊，多出“啦啦”' },
    { characters: [2], note: '没有听到“来”，多出“再唱一遍再唱一遍再唱一遍…”' },
  ]);
  expect(describeDoubts(more)).toBe('2 句可能没唱准');
  // 开口之前多出来的，算第一句。
  const before = timing([{ kind: 'extra', at: 0, wanted: '', heard: '嗯' }]);
  expect(findDoubts(before)[0]?.note).toBe('多出“嗯”');
});
