import { expect, test } from 'vitest';
import { indexChapters, pickSample } from '../src/novel/chapters.ts';

/** 一段没有特别写法的正文，约 length 个字。 */
const prose = (length = 300) => '雨下了一整夜，他站在门口没有说话。'.repeat(Math.ceil(length / 17));
const book = (...lines: string[]) => lines.join('\n');
const titlesOf = (text: string) => indexChapters(text).chapters.map(({ title }) => title);

test.each([
  ['第十二章 借刀', '第十三章 杀人'],
  ['第12回　风雪山神庙', '第13回　夜奔'],
  ['第 12 章', '第 13 章'],
  ['Chapter 3', 'Chapter 4: The Letter'],
  ['CHAPTER XII', 'CHAPTER XIII. HOME'],
  ['Chapter Twenty-One', 'Chapter Twenty-Two'],
  ['## 第3章 归途', '## 第4章 雪夜'],
  ['【第三话】初见', '【第四话】再见'],
  ['第一百零三章 夜袭', '第一百零四章 天明'],
  ['第一〇三節 上路', '第一〇四節 回頭'],
  ['正文 第3章 归途', '正文 第4章 雪夜'],
  ['卷之三 青凤', '卷之四 画皮'],
  ['第三章归途', '第四章重生了！'],
  ['第１２章　全角', '第１３章　数字'],
])('认得出“%s”', (first, second) => {
  const { kind, chapters, notes } = indexChapters(book(first, prose(), second, prose()));
  expect([kind, chapters.length, notes]).toEqual(['headings', 2, []]);
  expect(chapters.map(({ from, to }) => [from, to])).toEqual([
    [1, 2],
    [3, 4],
  ]);
});

test('每一行都在某一章里，先后相接，字数对得上', () => {
  const text = book('简介', prose(), '第一章 甲', prose(500), '', '第二章 乙', prose(700));
  const { chapters, characters, lines } = indexChapters(text);
  expect(chapters.map(({ n, title }) => [n, title])).toEqual([
    [0, '开头'],
    [1, '第一章 甲'],
    [2, '第二章 乙'],
  ]);
  expect(chapters[0]?.from).toBe(1);
  expect(chapters.at(-1)?.to).toBe(lines.length);
  for (const [index, one] of chapters.entries()) {
    if (index > 0) expect(one.from).toBe((chapters[index - 1]?.to ?? 0) + 1);
  }
  expect(chapters.reduce((sum, one) => sum + one.characters, 0)).toBe(characters);
  expect(characters).toBe(text.replace(/\s/g, '').length);
});

test('正文里提到第几章的，不当成标题', () => {
  const said = [
    '第三章里，他写道：“雨停了。”',
    '第三集团军已经到了',
    '第一回合他就输了',
    '第二节课下课以后',
    '（第一章完）',
    '第一章 完',
    '第三章的结尾，他没有回来。',
  ];
  const text = book('第一章 甲', prose(), ...said, '第二章 乙', prose(), '第三章 丙', prose());
  expect(titlesOf(text)).toEqual(['第一章 甲', '第二章 乙', '第三章 丙']);
});

test('标题写得像一句话，编号又正好接得上、别处没有这一章时，仍然算', () => {
  const text = book('第一章 甲', prose(), '第二章 他说，走吧。', prose(), '第三章 丙', prose());
  expect(titlesOf(text)).toHaveLength(3);
});

test('分卷：每卷重新编号也不算错，卷名跟着后面的章', () => {
  const text = book(
    ...['第一卷 风起', '第一章 甲', prose(), '第二章 乙', prose()],
    ...['第二卷 云涌', '第一章 丙', prose(), '第二章 丁', prose()],
  );
  const { chapters, volumes, notes } = indexChapters(text);
  expect(volumes).toEqual([
    { title: '第一卷 风起', first: 1, last: 2 },
    { title: '第二卷 云涌', first: 3, last: 4 },
  ]);
  expect(chapters[2]).toMatchObject({ n: 3, title: '第一章 丙', from: 6 });
  expect(notes).toEqual([]);
});

test('卷名和章名写在同一行；上部、下部', () => {
  const same = book('第一卷 风起 第一章 甲', prose(), '第一卷 风起 第二章 乙', prose());
  expect(indexChapters(same)).toMatchObject({
    chapters: [{ title: '第一章 甲' }, { title: '第二章 乙' }],
    volumes: [{ title: '第一卷 风起', first: 1, last: 2 }],
  });
  const halves = book('上部', '第一章', prose(), '第二章', prose(), '下部', '第三章', prose());
  expect(indexChapters(halves).volumes.map(({ title }) => title)).toEqual(['上部', '下部']);
});

test('章里面的小节不算章；每“章”特别长、里面的节又多时，按节分', () => {
  const chapter = (number: string, length: number) => [
    `第${number}章`,
    ...['一', '二', '三', '四'].flatMap((one) => [`第${one}节`, prose(length)]),
  ];
  const short = indexChapters(book(...chapter('一', 500), ...chapter('二', 500)));
  expect(short.chapters.map(({ title }) => title)).toEqual(['第一章', '第二章']);
  const long = indexChapters(book(...chapter('一', 6000), ...chapter('二', 6000)));
  expect(long.chapters).toHaveLength(8);
  expect(long.volumes.map(({ title }) => title)).toEqual(['第一章', '第二章']);
});

test.each([
  ['后面有简介', ['内容简介', prose()]],
  ['后面紧接着正文', []],
])('开头的目录不算章，%s', (_, after) => {
  const names = ['第一章 甲', '第二章 乙', '第三章 丙', '第四章 丁'];
  const contents = names.map((name, index) => `${name}……${index * 12 + 1}`);
  const { chapters, notes } = indexChapters(
    book('书名', '目录', ...contents, ...after, ...names.flatMap((name) => [name, prose()])),
  );
  expect(chapters.map(({ title }) => title)).toEqual(['开头', ...names]);
  expect(notes).toEqual(['开头或卷首的目录有 4 条，没有算成章']);
});

test('只有前几章的试读本，目录里多出来的也不算章', () => {
  const names = Array.from({ length: 10 }, (_, index) => `第${index + 1}章 名字${index + 1}`);
  const text = book(...names, '', ...names.slice(0, 5).flatMap((name) => [name, prose()]));
  expect(titlesOf(text)).toEqual(['开头', ...names.slice(0, 5)]);
});

test('标题连着写了两遍，是同一章', () => {
  const text = book('第1章', '第1章 甲', prose(), '第2章 乙', '', '第2章 乙', prose());
  expect(titlesOf(text)).toEqual(['第1章 甲', '第2章 乙']);
});

test('楔子、番外也是一章，不影响编号', () => {
  const text = book(
    ...['楔子', prose(), '第一章 甲', prose(), '第二章 乙', prose()],
    ...['番外一 旧事', prose(), '第三章 丙', prose(), '尾声', prose()],
  );
  const { chapters, notes } = indexChapters(text);
  expect([chapters.length, notes]).toEqual([6, []]);
});

test('跳号、重号和倒回去的都列出来，写明第几行', () => {
  const text = book(
    ...['第1章', prose(), '第2章', prose(), '第4章', prose()],
    ...['第4章', prose(), '第3章', prose()],
  );
  expect(indexChapters(text).notes).toEqual([
    '第 5 行：从第 2 章跳到了第 4 章',
    '第 7 行：第 4 章又出现一次',
    '第 9 行：第 4 章之后是第 3 章，倒回去了',
  ]);
});

test('特别长的一章提醒，里面可能有认不出来的标题', () => {
  const some = Array.from({ length: 6 }, (_, index) => [`第${index + 1}章`, prose(1000)]).flat();
  const { notes } = indexChapters(book(...some, '第7章', prose(30_000)));
  expect(notes).toEqual([expect.stringMatching(/^目录里的 7（\d+ 字）特别长/)]);
});

test('只有编号的一行：鲁迅的写法，篇名在“一”上面', () => {
  const story = (name: string) => [
    name,
    '',
    '    一',
    prose(),
    '    二',
    prose(),
    '    三',
    prose(),
  ];
  const { kind, chapters, volumes } = indexChapters(book(...story('藥'), ...story('風波')));
  expect([kind, chapters.length]).toEqual(['numbers', 6]);
  expect(volumes).toEqual([
    { title: '藥', first: 1, last: 3 },
    { title: '風波', first: 4, last: 6 },
  ]);
  const titled = book('1、借刀', prose(500), '2、杀人', prose(500), '3、收尸', prose(500));
  expect(titlesOf(titled)).toEqual(['1、借刀', '2、杀人', '3、收尸']);
});

test('页码、列出的几条，不当成章', () => {
  const pages = Array.from({ length: 30 }, (_, index) => [prose(500), `${index + 1}`]).flat();
  expect(indexChapters(book(...pages)).kind).toBe('cut');
  const list = book(prose(3000), '1、带伞', '2、带钱', '3、带人', prose(100));
  expect(indexChapters(list).kind).toBe('cut');
});

test('正文里列出的几条不当成章，也不打断后面的编号；目录也一样', () => {
  const list = ['他要买三样东西。', '1、米', '2、面', '3、油'];
  const text = book(
    '1、来信',
    prose(400),
    ...list,
    prose(400),
    '2、回信',
    prose(400),
    '3、见面',
    prose(400),
  );
  expect(titlesOf(text)).toEqual(['1、来信', '2、回信', '3、见面']);
  const names = ['1、来信', '2、回信', '3、见面'];
  const contents = book(...names, ...names.flatMap((name) => [name, prose(400)]));
  expect(titlesOf(contents)).toEqual(['开头', ...names]);
  const twice = names.flatMap((name) => [name, '', name, prose(400)]);
  expect(titlesOf(book(...twice))).toEqual(names);
});

test('没有换卷又从 1 数起的、只有几个字的，都提醒', () => {
  const text = book(
    ...['第1章', prose(), '第2章', prose(), '第1章', prose(), '第2章', '好。', '第3章', prose()],
  );
  expect(indexChapters(text).notes).toEqual([
    '第 5 行：编号又从 1 开始，前面没有卷名',
    '目录里的 4（5 字）只有几个字，可能不是一章',
  ]);
});

test('幕间、感言、第 1.5 章各算一章，不影响编号；名字很长的也认得', () => {
  const long = `第3章 ${'名字很长很长'.repeat(7)}`;
  const text = book(
    ...['第1章 甲', prose(), '第1.5章 补', prose(), '幕间', prose(), '第2章 乙', prose()],
    ...['上架感言', prose(), long, prose()],
  );
  const { chapters, notes } = indexChapters(text);
  expect([chapters.length, notes]).toEqual([6, []]);
});

test('Markdown 的标题，更粗的一级是卷', () => {
  const text = book('# 归鸟', '## 离家', prose(), '## 进城', prose());
  expect(indexChapters(text)).toMatchObject({
    kind: 'markdown',
    chapters: [{ title: '离家' }, { title: '进城' }],
    volumes: [{ title: '归鸟', first: 1, last: 2 }],
  });
});

test('没有标题的散稿切成几段，一行都不丢；很短的就是一段；整本只有一行的也行', () => {
  const text = Array.from({ length: 200 }, () => [prose(100), '']).flat();
  const { kind, chapters, characters } = indexChapters(book(...text));
  expect(kind).toBe('cut');
  expect(chapters.length).toBeGreaterThan(4);
  expect(chapters.reduce((sum, one) => sum + one.characters, 0)).toBe(characters);
  for (const one of chapters) expect(one.characters).toBeLessThan(6000);
  expect(indexChapters(prose(200)).chapters).toHaveLength(1);
  expect(indexChapters(prose(50_000)).chapters).toHaveLength(1);
});

test('抽样：开头三章、最后一章，中间均匀；太短的往后挪', () => {
  const text = Array.from({ length: 340 }, (_, index) => [
    `第${index + 1}章`,
    prose(index === 2 ? 20 : 800),
  ]).flat();
  const { chapters } = indexChapters(book(...text));
  const picked = pickSample(chapters);
  expect(picked).toHaveLength(10);
  expect([picked[0], picked[1], picked[2], picked.at(-1)]).toEqual([1, 2, 4, 340]);
  expect(pickSample(chapters.slice(0, 5))).toEqual([1, 2, 3, 4, 5]);
});

test('只有标题没有正文、每行都像一句话的怪文件，也不会卡住', () => {
  const titles = Array.from({ length: 60_000 }, (_, index) => `第${index + 1}章 甲`);
  const weak = Array.from({ length: 60_000 }, (_, index) => `第${index % 9}章里，他说。`);
  const start = performance.now();
  for (const lines of [titles, [...titles, ...titles], ['第1章 甲', '第2章 乙', ...weak]]) {
    indexChapters(book(...lines));
  }
  expect(performance.now() - start).toBeLessThan(5000);
});

test('一千万字、五千章的，几秒内做完；特别长的行和空白不会卡住', () => {
  const paragraph = prose(200);
  const text = Array.from({ length: 5000 }, (_, index) => [
    `第${index + 1}章 名字`,
    ...Array.from({ length: 10 }, () => paragraph),
  ]).flat();
  const nasty = [' '.repeat(300_000), `第${'一'.repeat(200_000)}`, '第一章'.repeat(50_000)];
  const start = performance.now();
  const { chapters, characters } = indexChapters(book(...text, ...nasty));
  expect(performance.now() - start).toBeLessThan(5000);
  expect(chapters).toHaveLength(5000);
  expect(characters).toBeGreaterThan(10_000_000);
});
