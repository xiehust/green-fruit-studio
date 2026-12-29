import {
  parseEpisodeHeading,
  readSource,
  type SpeechSpan,
  splitEpisodes,
  splitParagraphs,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { createRandom, randomScript } from '../../../test/support/random.ts';
import { SCRIPTS } from '../../../test/support/scripts.ts';

/** 一段认出来的内容，写成容易看的样子。 */
function read(text: string, others: string[] = []) {
  const info = readSource([text, ...others]).infos[0];
  if (!info) throw new Error('没有内容');
  const words = ({ start, end }: { start: number; end: number }) => text.slice(start, end);
  const show = (span: SpeechSpan) => [
    span.speaker,
    words(span),
    ...(span.tone || span.offscreen ? [span.tone] : []),
    ...(span.offscreen ? ['画外'] : []),
  ];
  return {
    kind: info.kind,
    ...(info.speech.length > 0 ? { speech: info.speech.map(show) } : {}),
    ...(info.maybe.length > 0 ? { maybe: info.maybe.map(show) } : {}),
    ...(info.mixed ? { mixed: true } : {}),
    ...(info.heading ? { heading: Object.values(info.heading) } : {}),
    ...(info.names.length > 0 ? { names: info.names } : {}),
  };
}

test('一行一段，空行不算，其余原样保留', () => {
  expect(splitParagraphs('　　第一段 \r\n\r\n  \t\n第二段\u2028第三段\r')).toEqual([
    '　　第一段 ',
    '第二段',
    '第三段',
  ]);
});

test.each([
  ['第 1 集　重逢', '1', '重逢'],
  ['第一集', '一', ''],
  ['第１２集：归途', '12', '归途'],
  ['## 第3集 《海边的信》', '3', '海边的信'],
  ['【第二集】', '二', ''],
  ['第十集（上）', '十', '（上）'],
  ['EP2 Home', '2', 'Home'],
  ['第 1 集 第 2 场 旧站台', '1', ''],
  ['第1集 重生归来！', '1', '重生归来！'],
  ['第2集 我成了首富？！', '2', '我成了首富？！'],
])('认得集的标题：%s', (line, number, title) => {
  expect(parseEpisodeHeading(line)).toEqual({ number, title });
});

test.each([
  '第三集的票房很好',
  '第一集完',
  '第 2 集（完）',
  '第三集完！',
  '第1集 他来了！他又走了。',
  '第一集 他终于回来了。',
  '第一次见面',
])('不是集的标题：%s', (line) => {
  expect(parseEpisodeHeading(line)).toBeNull();
});

test('按“第 N 集”分集，标题前面的内容放进第一集', () => {
  const episodes = splitEpisodes(SCRIPTS.多集 ?? '');
  expect(episodes.map(({ title, paragraphs }) => [title, paragraphs.length])).toEqual([
    ['离家', 6],
    ['进城', 5],
    ['重逢', 5],
  ]);
  expect(episodes[0]?.paragraphs.slice(0, 2)).toEqual(['《归鸟》', '第1集 离家']);
});

test('开头的目录不单独成一集，每场都写集数的不会分开', () => {
  const text =
    '第1集 一\n第2集 二\n第1集 一\n雨。\n第2集 第1场 站台\n车来了。\n第2集 第2场 车厢\n门关了。';
  expect(splitEpisodes(text).map(({ title, paragraphs }) => [title, paragraphs.length])).toEqual([
    ['一', 4],
    ['', 4],
  ]);
});

test('最后只有一个标题时并进前一集', () => {
  expect(splitEpisodes('第1集\n雨。\n第2集')).toEqual([
    { title: '', paragraphs: ['第1集', '雨。', '第2集'] },
  ]);
});

test.each([
  ['1-1　旧站台　夜　外', ['旧站台', '夜', 'exterior']],
  ['第三场 末班车厢 夜 内', ['末班车厢', '夜', 'interior']],
  ['场景一：山村小院 日 外', ['山村小院', '日', 'exterior']],
  ['内景 便利店 深夜', ['便利店', '深夜', 'interior']],
  ['【天台 · 黄昏 · 外】', ['天台', '黄昏', 'exterior']],
  ['2. INT. COFFEE SHOP - NIGHT', ['COFFEE SHOP', 'NIGHT', 'interior']],
  ['1-2 夜外 海城医院-天台', ['海城医院-天台', '夜', 'exterior']],
  ['第1场 车内/车外 日', ['车内/车外', '日', null]],
  ['1-1 日 内 林家客厅', ['林家客厅', '日', 'interior']],
  ['第一场：林家大宅客厅（日/内）', ['林家大宅客厅', '日', 'interior']],
  ['1-2 旧站台（七年前） 夜 外', ['旧站台（七年前）', '夜', 'exterior']],
  ['1-1 天台 夜 外', ['天台', '夜', 'exterior']],
  ['1-3 人民医院 日 内', ['人民医院', '日', 'interior']],
  ['第三场 海城医院住院部', ['海城医院住院部', '', null]],
  ['1-3 院子 日 内/外', ['院子', '日', 'both']],
  ['时间：雨夜', ['', '雨夜', null]],
  ['地点：旧站台', ['旧站台', '', null]],
  ['第一場　舊書店　夜　內', ['舊書店', '夜', 'interior']],
])('认得场次标题：%s', (line, heading) => {
  expect(read(line)).toEqual({ kind: 'heading', heading });
});

test.each([
  '雨夜，旧站台只亮着一盏昏黄的站灯。',
  '第二场比赛开始了',
  '场边的人都站了起来',
  '他站在门外',
  '2024-12-29',
  '10-20人围了上来',
  '旧站台 夜',
  '2-3 个黑衣人冲进来，把林小雨按在地上',
  '3-5 名保镖围上来',
  '2-3 天后，他回来了',
  '第二场 大雨里，陆沉跪在门外',
  '第一幕 陆沉跪在雨里',
  '1-4 他推开门走了',
  '时间：不多了，快走',
  '时间：晚上八点整的钟声敲响',
  '地点：就在码头，你一个人来',
])('不是场次标题，不能悄悄略过：%s', (line) => {
  expect(read(line).kind).toBe('text');
});

test('人物表、剧名和分隔线不需要镜头', () => {
  expect(read('人物：阿栀（18岁）、陆沉')).toEqual({ kind: 'cast', names: ['阿栀', '陆沉'] });
  expect(read('《归鸟》').kind).toBe('title');
  expect(read('-----').kind).toBe('divider');
  // 里面有一句话的不是人物表。
  expect(read('演员：导演，她流血了！')).toEqual({
    kind: 'dialogue',
    maybe: [[null, '导演，她流血了！']],
  });
  expect(read('角色：谁叫我？').kind).toBe('dialogue');
});

test.each<[string, unknown[][]]>([
  ['陆沉：这么晚，还有车吗？', [['陆沉', '这么晚，还有车吗？']]],
  ['阿栀（心声）：原来他都记得。', [['阿栀', '原来他都记得。', '心声', '画外']]],
  ['阿栀OS：是他。', [['阿栀', '是他。', 'OS', '画外']]],
  ['阿栀 OS：是他。', [['阿栀', '是他。', 'OS', '画外']]],
  ['阿栀（ＯＳ）：是他。', [['阿栀', '是他。', 'ＯＳ', '画外']]],
  ['陆沉: “走吧。”', [['陆沉', '走吧。']]],
  ['陆沉：“七年前”是什么意思？', [['陆沉', '“七年前”是什么意思？']]],
  ['林小雨：（冷笑）堵车？', [['林小雨', '堵车？', '冷笑']]],
  [
    '顾言：卖了。（停顿）钱都花了。',
    [
      ['顾言', '卖了。'],
      ['顾言', '钱都花了。', '停顿'],
    ],
  ],
  ['顾言：我（顾言）发誓。', [['顾言', '我（顾言）发誓。']]],
  ['顾言：别走。（追上去）', [['顾言', '别走。', '追上去']]],
  ['**陆沉**（低声）：走。', [['陆沉', '走。', '低声']]],
  ['旁白：七年过去了。', [['旁白', '七年过去了。', '', '画外']]],
  ['阿栀低声说：我走了。', [['阿栀', '我走了。']]],
  ['林小雨冷冷道：你也配？', [['林小雨', '你也配？']]],
  ['他说：我走了。', [[null, '我走了。']]],
  ['Mary Ann: Hello.', [['Mary Ann', 'Hello.']]],
  ['（推门而入）苏念：你给我说清楚！', [['苏念', '你给我说清楚！', '推门而入']]],
  ['【特写】陆沉：你来了？', [['陆沉', '你来了？']]],
  ['1. 林小雨：我们离婚吧。', [['林小雨', '我们离婚吧。']]],
  ['陆沉：时间：八点。地点：码头。', [['陆沉', '时间：八点。地点：码头。']]],
])('认得台词：%s', (line, speech) => {
  expect(read(line)).toEqual({ kind: 'dialogue', speech });
});

test.each<[string, unknown[][]]>([
  ['林小雨、陆沉：住手！', [[null, '住手！']]],
  ['林小雨转身，对陆沉说：你也配？', [[null, '你也配？']]],
  ['导演：卡！再来一条！', [[null, '卡！再来一条！']]],
  ['小满　　哥，你真要走啊？', [['小满', '哥，你真要走啊？']]],
  ['（旁白）三年前，她走了。', [['旁白', '三年前，她走了。', '', '画外']]],
  ['手机屏幕亮着：3 missed calls', [[null, '3 missed calls']]],
  ['林小雨：25岁，设计师。', [['林小雨', '25岁，设计师。']]],
])('拿不准的不当成台词，但是会问：%s', (line, maybe) => {
  expect(read(line)).toMatchObject({ maybe });
  expect(readSource([line]).infos[0]?.speech).toEqual([]);
});

test('冒号前面带着动作时，只认名字，其余算语气；名字从整集里看出来', () => {
  const lines = [
    '林晚看着顾北辰：你知道那药是谁给我的吗？',
    '林晚咬着牙：妈，我一直在吃药。',
    '林晚对顾母说：药渣我留着。',
    '顾北辰站起来：晚晚，你说什么？',
    '顾北辰不耐烦：吵什么。',
    '顾母冷笑：连个蛋都没下。',
    '顾母拍桌：你什么意思！',
  ];
  const { infos } = readSource(lines);
  expect(infos.flatMap((info) => info.speech.map(({ speaker, tone }) => [speaker, tone]))).toEqual([
    // 语气里不写别人的名字，否则会被当成他也出场。
    ['林晚', ''],
    ['林晚', '咬着牙'],
    ['林晚', ''],
    ['顾北辰', '站起来'],
    ['顾北辰', '不耐烦'],
    ['顾母', '冷笑'],
    ['顾母', '拍桌'],
  ]);
  // 不是动作的，是另一个人。
  const people = readSource([
    '保镖甲：站住！',
    '保镖乙：别动！',
    '保镖队长：带走！',
    '陆沉父亲：慢着。',
    '陆沉：爸。',
  ]);
  expect(people.infos.map((info) => info.speech[0]?.speaker)).toEqual([
    '保镖甲',
    '保镖乙',
    '保镖队长',
    '陆沉父亲',
    '陆沉',
  ]);
});

test('一行里有几个人说话：在别处也说过话的，就从那里分开', () => {
  const other = ['老周：来，叔给你个包子。'];
  expect(read('阿梅：鱼怎么卖？老周：十二一斤，不还价。', other)).toEqual({
    kind: 'dialogue',
    speech: [
      ['阿梅', '鱼怎么卖？'],
      ['老周', '十二一斤，不还价。'],
    ],
  });
  // 只出现过一次，拿不准：分法只是猜的，以模型的为准，并请主人看一眼。
  expect(read('阿梅：鱼怎么卖？老周：十二一斤。')).toEqual({
    kind: 'dialogue',
    maybe: [
      ['阿梅', '鱼怎么卖？'],
      ['老周', '十二一斤。'],
    ],
    mixed: true,
  });
  // 整份没有换行，前面是叙述。
  expect(read('雨夜。陆沉：有车吗？阿栀：有。陆沉：那就好。阿栀：嗯，上车。')).toEqual({
    kind: 'text',
    speech: [
      ['陆沉', '有车吗？'],
      ['阿栀', '有。'],
      ['陆沉', '那就好。'],
      ['阿栀', '嗯，上车。'],
    ],
  });
});

test.each([
  '手机忽然亮起，来电显示：海城医院。',
  '字幕：七年后',
  '音效：雷声',
  '12:30 列车进站',
  'https://example.com',
  '顾言：……',
  '特写：沈清的手指抚过门上的刻痕。',
  '近景：门开了，老周探出头。',
  '空镜：雨打在窗户上',
  '镜头一：陆沉站在窗前',
  '闪回：七年前',
  '短信：您的余额为0元。',
])('不是台词，也不用问：%s', (line) => {
  expect(read(line)).toEqual({ kind: 'text' });
});

test('叙述里像是在说话的引号，单独列出来', () => {
  expect(read('“沈公子来得真快。”屏风后面的人说，“我等了很久”')).toEqual({
    kind: 'text',
    maybe: [
      [null, '沈公子来得真快。'],
      [null, '我等了很久'],
    ],
  });
  expect(read('她们都叫他“小栀”，从不叫全名。')).toEqual({ kind: 'text' });
  expect(read('陆沉：“走吧。”他转身离开。')).toEqual({
    kind: 'text',
    maybe: [['陆沉', '走吧。']],
  });
});

test.each(['EP3', 'EP 3', 'EP.3', 'EP . 3', 'Episode 3'])('认得英文的集名：%s', (line) => {
  expect(parseEpisodeHeading(`${line} 重逢`)).toEqual({ number: '3', title: '重逢' });
});

test('有几个引号没有合上，也认得后面合上的', () => {
  expect(read('「「她说：“走吧。”')).toEqual({
    kind: 'text',
    maybe: [[null, '走吧。']],
  });
});

test('特别长的空白和符号也很快认完，不会卡住服务', () => {
  const long = 300_000;
  const started = performance.now();
  for (const text of [
    `EP${' '.repeat(long)}x`,
    `EP.${' '.repeat(long)}x`,
    // 一集最长就是这样，一次最多三十几集，每次打开剧本列表都要全部认一遍。
    ...Array.from({ length: 37 }, () => '“'.repeat(8000)),
    ...Array.from({ length: 37 }, () => `人物：${'（'.repeat(8000)}`),
    `阿${' '.repeat(long)}栀`,
    `阿栀${'*'.repeat(long)}`,
    `${'-'.repeat(long)}阿`,
    `${' '.repeat(long)}第`,
    `第${' '.repeat(long)}集`,
    `阿栀（${'（'.repeat(20_000)}`,
    `阿栀：${'（好）'.repeat(20_000)}`,
    `人物：${'（'.repeat(20_000)}`,
    '“'.repeat(20_000),
  ]) {
    readSource([text]);
    splitEpisodes(text);
  }
  expect(performance.now() - started).toBeLessThan(5000);
});

test('随机的剧本：分集和分段之后，一个字都不少，先后不变；认出来的部分都在原文里', () => {
  for (let seed = 0; seed < 2000; seed += 1) {
    const text = randomScript(createRandom(seed));
    const episodes = splitEpisodes(text);
    const kept = episodes.flatMap(({ paragraphs }) => paragraphs);
    expect([seed, kept]).toEqual([seed, splitParagraphs(text)]);
    expect(kept.join('').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
    for (const { paragraphs } of episodes) {
      for (const [index, info] of readSource(paragraphs).infos.entries()) {
        const paragraph = paragraphs[index] ?? '';
        let last = 0;
        for (const { start, end } of [...info.speech, ...info.maybe]) {
          const words = paragraph.slice(start, end);
          expect([seed, start >= last, words.isWellFormed()]).toEqual([seed, true, true]);
          expect(words).toBe(words.trim());
          expect(words).toMatch(/[\p{L}\p{N}]/u);
          last = end;
        }
      }
    }
  }
});
