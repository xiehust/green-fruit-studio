import {
  barAt,
  carryStarts,
  closest,
  cutInVideo,
  cutProblem,
  describeSpan,
  draftStarts,
  groupBySection,
  importedMismatch,
  placeOfCut,
  sectionsOf,
  singingProblem,
  snapPointsOf,
  spansOf,
  sungIn,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { MV_SONG, timingOf } from '../../../test/support/mv.ts';

const song = timingOf(MV_SONG);
const SECONDS = { min: 4, max: 15 };
const span = (startMs: number, endMs: number, singerId: string | null = null) => ({
  ...{ startMs, endMs, singerId },
});

test('段落：没有词的开头是前奏，中间空很久的是间奏，结尾剩得多的是尾奏；首尾相接，从小节线开始', () => {
  const sections = sectionsOf(song);
  expect(sections.map(({ label, startMs }) => [label, startMs])).toEqual([
    ['前奏', 0],
    ['主歌', 11_429],
    ['副歌', 32_500],
    ['尾奏', 57_143],
  ]);
  expect(sections.at(-1)?.endMs).toBe(song.durationMs);
  const gap = timingOf({
    durationMs: 40_000,
    lines: [
      ['Verse', '第一句', 500, 3000],
      ['Verse', '第二句', 20_000, 24_000],
    ],
  });
  expect(sectionsOf(gap).map(({ label }) => label)).toEqual(['主歌', '间奏', '主歌', '尾奏']);
  expect(sectionsOf({ lines: [], downbeats: [], durationMs: 9000 })).toEqual([
    { label: '没有词', startMs: 0, endMs: 9000 },
  ]);
});

test('最近的一个：一样近时用前面的，太远的不算，空的没有', () => {
  expect([closest([0, 100], 40, 50), closest([0, 100], 50, 50), closest([0, 100], 60, 50)]).toEqual(
    [0, 0, 100],
  );
  expect([closest([0, 100], 200, 50), closest([], 10, 50)]).toEqual([undefined, undefined]);
  expect([barAt([500, 900], 100), barAt([500, 900], 500), barAt([500, 900], 2000)]).toEqual([
    0, 1, 2,
  ]);
  expect(snapPointsOf(song)).toContain(11_200);
});

test('切点落在哪里：小节线上、一个字的中间、别处；正好在两个字之间的不算切断', () => {
  expect(placeOfCut(11_420, song)).toEqual({ kind: 'letter', letter: '旧' });
  expect(placeOfCut(8571, song)).toEqual({ kind: 'bar' });
  expect(placeOfCut(20_500, song)).toEqual({ kind: 'free' });
  const between = song.lines[1]?.characters[3]?.endMs ?? 0;
  expect(placeOfCut(between, song).kind).toBe('free');
});

test('唱的是哪几句：整句的写整句，跨到旁边的只写自己那一半，空格照原样', () => {
  expect(sungIn(span(11_000, 20_000), song).map(({ text, isWhole }) => [text, isWhole])).toEqual([
    ['旧收音机还在窗边转', true],
    ['我把频道调到你那端', true],
  ]);
  const third = song.lines[4];
  const middle = third?.characters[3]?.startMs ?? 0;
  expect(sungIn(span(31_000, middle), song)).toEqual([{ text: '听我唱', isWhole: false }]);
  expect(sungIn(span(middle, 36_500), song)).toEqual([{ text: '这片海', isWhole: false }]);
  expect(sungIn(span(0, 10_000), song)).toEqual([]);
});

test('先切一版：从头到尾接得上，每个不太短也不太长，句子开头多半在小节线上', () => {
  const starts = draftStarts(song);
  expect(cutProblem(starts, song.durationMs)).toBeNull();
  const lengths = spansOf(starts, song.durationMs).map(({ startMs, endMs }) => endMs - startMs);
  expect(Math.max(...lengths)).toBeLessThanOrEqual(9000);
  expect(Math.min(...lengths)).toBeGreaterThanOrEqual(1000);
  expect(starts.length).toBeGreaterThan(8);
  expect(starts.filter((atMs) => placeOfCut(atMs, song).kind === 'letter')).toEqual([]);
  // 没有量出小节线的、只有一句的也切得出来。
  const bare = { ...song, downbeats: [] };
  expect(cutProblem(draftStarts(bare), song.durationMs)).toBeNull();
  const tiny = timingOf({ durationMs: 2000, lines: [['Verse', '啊', 100, 900]] });
  expect(draftStarts(tiny)).toEqual([0]);
});

test('先切一版、换一首歌，随便什么歌都切得对：每个至少一秒，不然平分', () => {
  let seed = 7;
  const random = (max: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % max;
  };
  const make = () => {
    const lines: (typeof MV_SONG)['lines'] = [];
    let at = random(20_000);
    for (let index = 0; index < 1 + random(30); index += 1) {
      const length = 300 + random(9000);
      lines.push([
        random(3) ? 'Verse' : 'Chorus',
        `第${'一二三四五'[index % 5]}句`,
        at,
        at + length,
      ]);
      // 有的一句紧接着一句，小节线就落在字里。
      at += length + (random(2) ? random(12_000) : random(120));
    }
    return timingOf({ durationMs: at + random(15_000), lines });
  };
  for (let round = 0; round < 300; round += 1) {
    const [one, other] = [make(), make()];
    const starts = draftStarts(one);
    expect(cutProblem(starts, one.durationMs)).toBeNull();
    expect(starts.filter((atMs) => placeOfCut(atMs, one).kind === 'letter')).toEqual([]);
    const moved = carryStarts(
      starts,
      { durationMs: one.durationMs, timing: one },
      { durationMs: other.durationMs, timing: random(2) ? other : null },
    );
    expect(moved).toHaveLength(starts.length);
    const spans = spansOf(moved, other.durationMs);
    const least = Math.min(1000, Math.floor(other.durationMs / starts.length));
    expect(spans.every(({ startMs, endMs }) => endMs - startMs >= least)).toBe(true);
  }
});

test('同一份词换一首：每个切点跟着它那一句走，再对到新歌的小节线', () => {
  const faster = timingOf({
    durationMs: 50_000,
    lines: MV_SONG.lines.map(([section, text, startMs, endMs]) => [
      ...([section, text, Math.round(startMs * 0.75), Math.round(endMs * 0.75)] as const),
    ]),
  });
  const moved = carryStarts(
    [0, 21_000, 46_800],
    { durationMs: song.durationMs, timing: song },
    { durationMs: 50_000, timing: { ...faster, downbeats: [] } },
  );
  expect(moved).toEqual([0, 15_750, 35_100]);
});

test('拍好的视频放哪一截：在里面的照歌对上；唱的差一点都不行；不唱的能往前后挪；整个不够长的要重拍', () => {
  const filmed = { startMs: 10_000, endMs: 15_000, leadMs: 300, songId: '歌' };
  expect(cutInVideo(span(10_000, 15_000, 'a'), filmed, 6000)).toEqual({ fromMs: 300, toMs: 5300 });
  expect(cutInVideo(span(9800, 14_000, 'a'), filmed, 6000)).toEqual({ fromMs: 100, toMs: 4300 });
  expect(cutInVideo(span(9000, 13_000, 'a'), filmed, 6000)).toBeNull();
  expect(cutInVideo(span(9000, 13_000), filmed, 6000)).toEqual({ fromMs: 0, toMs: 4000 });
  expect(cutInVideo(span(13_000, 18_000), filmed, 6000)).toEqual({ fromMs: 1000, toMs: 6000 });
  expect(cutInVideo(span(10_000, 16_500), filmed, 6000)).toBeNull();
  // 在别处拍好、没有记着照哪一截的，从头用起。
  expect(cutInVideo(span(20_000, 24_000), null, 5000)).toEqual({ fromMs: 0, toMs: 4000 });
});

test('一个镜头切得好不好，说的是大白话：切断了字、唱得太长、一句跨两边、太长拍不了', () => {
  const say = (one: ReturnType<typeof span>) => describeSpan(one, song, SECONDS);
  expect(say(span(0, 8571))).toEqual({
    tone: 'ok',
    text: '头尾都切在小节线上，这里没有人唱。拍 9 秒，用其中 8.6 秒。',
  });
  expect(say(span(20_500, 25_500, 'a')).text).toBe(
    '没有切断字，这一句完整在里面。拍 6 秒，用其中 5 秒。',
  );
  expect(say(span(20_500, 22_000))).toMatchObject({
    tone: 'warning',
    text: expect.stringContaining('字的中间'),
  });
  expect(say(span(10_000, 26_000, 'a'))).toMatchObject({
    tone: 'warning',
    text: expect.stringContaining('一次最多唱 14.7 秒'),
  });
  expect(say(span(0, 16_000)).text).toContain('一次最多拍 15 秒');
  // 开头就唱的，前面没有可以多截的。
  expect(singingProblem(span(0, 15_000, 'a'))).toBeNull();
});

test('按段落分组：一个镜头算它中间落在的那一段，同一段不连着的分开', () => {
  const sections = [
    { label: '主歌', startMs: 0, endMs: 10_000 },
    { label: '副歌', startMs: 10_000, endMs: 20_000 },
  ];
  expect(
    groupBySection([span(0, 6000), span(6000, 13_000), span(13_000, 20_000)], sections),
  ).toEqual([
    { label: '主歌', indexes: [0, 1] },
    { label: '副歌', indexes: [2] },
  ]);
});

test('导进来的还对不对得上歌：挪早了的看裁掉的开头够不够还，当时就不够长的不提，换了歌的都不行', () => {
  const filmed = { startMs: 10_000, endMs: 15_000, leadMs: 0, songId: '歌' };
  const why = (
    [startMs, endMs, singerId = 'a']: [number, number, (string | null)?],
    { songId = '歌', headMs = 0, videoMs = 6000 } = {},
  ) => importedMismatch({ startMs, endMs, singerId, songId }, filmed, { videoMs, headMs });
  expect(why([10_000, 15_000])).toBeNull();
  expect(why([10_500, 15_500])).toBeNull();
  expect(why([9000, 14_000])).toBe('start');
  expect(why([9700, 14_000], { headMs: 400 })).toBeNull();
  expect(why([10_000, 16_500])).toBe('end');
  expect(why([10_000, 16_500], { videoMs: 4000 })).toBeNull();
  expect(why([10_000, 15_000], { songId: '二号' })).toBe('song');
  expect(why([9000, 14_000, null], { songId: '二号' })).toBeNull();
  expect(why([9000, 17_000, null])).toBe('end');
});

test('歌短得每个都不到一秒时，没有变得更短的照样收', () => {
  const starts = [0, 500, 1000];
  expect(cutProblem(starts, 1500)).toContain('至少要 1 秒');
  expect(cutProblem(starts, 1500, undefined, () => 500)).toBeNull();
  expect(cutProblem([0, 400, 1000], 1500, undefined, () => 500)).toContain('第 1 个镜头');
  // 新加的没有原来的长短，照平常的算。
  expect(cutProblem(starts, 1500, undefined, (at) => (at === 2 ? undefined : 500))).toContain(
    '第 3',
  );
});
