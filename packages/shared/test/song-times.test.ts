import {
  carryLyrics,
  fillLyrics,
  lyricsFrom,
  phrasesOf,
  sungCharacters,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';

/** 每个字唱 100 毫秒，一行接着一行。 */
function sing(...texts: string[]) {
  let at = 0;
  return phrasesOf({
    lines: texts.map((text) => {
      const characters = sungCharacters(text).map((one) => {
        at += 100;
        return { text: one, startMs: at - 100, endMs: at };
      });
      const [startMs, endMs] = [characters[0]?.startMs ?? 0, characters.at(-1)?.endMs ?? 0];
      return { section: 'Verse', text, startMs, endMs, clear: 1, characters };
    }),
  });
}
const say = (...texts: string[]) => texts.map((text, index) => ({ lineId: `${index + 1}`, text }));
const times = (found: ReturnType<typeof lyricsFrom>) =>
  found.map(({ lineId, startMs, endMs }) => [lineId, startMs, endMs]);

test('台词和歌词一字不差的，时间直接搬过来：标点、空格、大小写不算；一行拆成两句、两行合成一句也认', () => {
  const song = sing('晚风绕过 窗台', '把信纸吹开', "Don't go, 等你靠岸");
  expect(song.map(({ text }) => text)).toEqual([
    ...['晚风绕过', '窗台', '把信纸吹开'],
    ...["Don't", 'go', '等你靠岸'],
  ]);
  expect(
    times(lyricsFrom(song, say('晚风绕过，', '窗台——把信纸吹开。', 'don’t GO 等你靠岸！'))),
  ).toEqual([
    ['1', 0, 400],
    ['2', 400, 1100],
    ['3', 1100, 1700],
  ]);
});

test('对不上的不猜：差一个字的、只是一行里的几个字的、先后反了的，都留着；不耽误后面的', () => {
  const song = sing('晚风绕过窗台', '把信纸吹开', '等你靠岸');
  expect(times(lyricsFrom(song, say('晚风吹过窗台', '信纸', '好', '…', '等你靠岸')))).toEqual([
    ['5', 1100, 1500],
  ]);
  expect(times(lyricsFrom(song, say('等你靠岸', '晚风绕过窗台', '把信纸吹开')))).toEqual([
    ['2', 0, 600],
    ['3', 600, 1100],
  ]);
  expect(lyricsFrom([], say('晚风'))).toEqual([]);
  expect(lyricsFrom(song, [])).toEqual([]);
});

test('副歌唱两遍：写了两遍的各是各的；只写一遍的用先唱的；从后面放起的用放得到的那一遍', () => {
  const song = sing('等你靠岸', '把信纸吹开', '等你靠岸');
  expect(times(lyricsFrom(song, say('等你靠岸', '等你靠岸')))).toEqual([
    ['1', 0, 400],
    ['2', 900, 1300],
  ]);
  expect(times(lyricsFrom(song, say('把信纸吹开', '等你靠岸')))).toEqual([
    ['1', 400, 900],
    ['2', 900, 1300],
  ]);
  expect(times(lyricsFrom(song, say('等你靠岸')))).toEqual([['1', 0, 400]]);
  expect(times(lyricsFrom(song, say('等你靠岸'), 400))).toEqual([['1', 900, 1300]]);
});

test('很长的歌也马上算完；填的时候可以不动已经有的', () => {
  const song = sing(...Array.from({ length: 300 }, () => '啊啊啊啊啊啊啊啊啊啊'));
  const from = performance.now();
  const lines = say(...Array.from({ length: 300 }, () => '啊啊啊啊啊啊啊啊啊啊'));
  expect(lyricsFrom(song, lines)).toHaveLength(300);
  expect(performance.now() - from).toBeLessThan(1000);
  const own = { lineId: '1', startMs: 5, endMs: 500 };
  const other = { lineId: '9', startMs: 7, endMs: 700 };
  const found = [
    { lineId: '1', startMs: 0, endMs: 400 },
    { lineId: '2', startMs: 400, endMs: 900 },
  ];
  expect(fillLyrics([own, other], found)).toEqual([other, ...found]);
  expect(fillLyrics([own, other], found, { keeps: true })).toEqual([own, other, found[1]]);
});

test('换了一首歌：找不到的那几句留着原来的时间，标出来；再换一次找到了就不标', () => {
  const [one, two] = [
    { lineId: '1', startMs: 0, endMs: 500 },
    { lineId: '2', startMs: 600, endMs: 900 },
  ];
  const found = [{ lineId: '2', startMs: 4000, endMs: 4500 }];
  const moved = carryLyrics([one, two], found);
  expect(moved).toEqual([{ ...one, outdated: true }, ...found]);
  expect(carryLyrics(moved, [one])).toEqual([{ ...found[0], outdated: true }, one]);
});
