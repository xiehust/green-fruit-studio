import {
  hasOnlyKnownWords,
  labelBefore,
  parseEpisodeHeading,
  possibleSpeech,
  readSource,
  readStandardHeading,
  type Span,
  splitEpisodes,
  splitParagraphs,
  unspokenSpans,
  wholeSpeech,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { createRandom, randomScript } from '../../../test/support/random.ts';
import { SCRIPTS } from '../../../test/support/scripts.ts';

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
  ['第1集 什么？他竟是首富！', '1', '什么？他竟是首富！'],
  ['第6集 重生归来！（上）', '6', '重生归来！（上）'],
  ['第3集 她回来了。', '3', '她回来了。'],
])('认得集的标题：%s', (line, number, title) => {
  expect(parseEpisodeHeading(line)).toEqual({ number, title });
});

test.each(['第三集的票房很好', '第一集完', '第 2 集（完）', '第三集完！', '第一次见面'])(
  '不是集的标题：%s',
  (line) => {
    expect(parseEpisodeHeading(line)).toBeNull();
  },
);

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

// ---- 一段的结构：只看符号，不看写的是什么词 ----

const shapeOf = (text: string) => {
  const [shape] = readSource([text]).shapes;
  if (!shape) throw new Error('没有内容');
  return shape;
};
const wordsOf = (text: string, spans: readonly Span[]) =>
  spans.map(({ start, end }) => text.slice(start, end));

test.each<[string, string[]]>([
  // 冒号后面。不管冒号前面写的是什么，都会问。
  ['陆沉：走吧。', ['走吧。']],
  ['林晚对着镜头：家人们！', ['家人们！']],
  ['特写：沈清的手。', ['沈清的手。']],
  ['（推门而入）苏念：你给我说清楚！', ['你给我说清楚！']],
  ['（旁白：三年前，她走了。）', ['三年前，她走了。）']],
  ['小助理探头进来，手机屏幕亮着：3 missed calls。', ['3 missed calls。']],
  // 用一段空白代替冒号。
  ['小满　　哥，你真要走啊？', ['哥，你真要走啊？']],
  ['　　沈砚推开书房的门。', []],
  // 冒号后面就是引号时，只有引号里的才是。
  ['陆沉：“走吧。”他转身离开。', ['走吧。']],
  ['“沈公子来得真快。”屏风后面的人说，“我等了很久”', ['沈公子来得真快。', '我等了很久']],
  ['她们都叫他“小栀”，从不叫全名。', ['小栀']],
  ['「「她说：“走吧。”', ['「她说：“走吧。”']],
  // 冒号离开头很远、两边是数字，也要问。
  ['他把协议推到她面前，头也不抬，看着窗外的雨一字一句地说：签字。', ['签字。']],
  ['路人1：3块钱一个？', ['3块钱一个？']],
  ['晚上8:30，广播响了', ['30，广播响了']],
  // 引号里只是一个词时，后面都在说话；引号里的冒号不算。
  ['记者：“归鸟”这个名字，是您起的吗？', ['“归鸟”这个名字，是您起的吗？']],
  ['“我只问你一句：是不是你？”沈砚盯着他。', ['我只问你一句：是不是你？']],
  ['阿梅：“鱼怎么卖？”老周：十二。', ['鱼怎么卖？', '十二。']],
  ['林晚：（OS：我不信。）', ['（OS：我不信。）']],
  // 都不是：开头的时间、网址，和只有标点。
  ['12:30 列车进站', []],
  ['https://example.com', []],
  ['顾言：……', []],
  ['雨点打在窗上。', []],
])('一句台词都没有时，可能是台词的部分：%s', (text, expected) => {
  expect(wordsOf(text, possibleSpeech(text, shapeOf(text)))).toEqual(expected);
});

test.each<[string, [name: string, words: string][], string[]]>([
  ['陆沉：走吧。车在外面。', [['陆沉', '走吧。']], ['车在外面。']],
  ['导演：卡！情绪不对，再来一条！', [['导演', '卡！']], ['情绪不对，再来一条！']],
  ['陆沉说：“走吧。车在外面，我送你。”', [['陆沉', '走吧。']], ['车在外面，我送你。']],
  [
    '（旁白）三年前，她走了。三年后，她回来了。',
    [['旁白', '三年前，她走了。']],
    ['三年后，她回来了。'],
  ],
  ['阿诚　　嗯，去南边挣大钱。', [['阿诚', '嗯，']], ['去南边挣大钱。']],
  // 换人说话时，前面的“老周：”是称呼；写的不是他，就要问。
  [
    '阿梅：鱼怎么卖？老周：十二一斤。',
    [
      ['阿梅', '鱼怎么卖？'],
      ['老周', '十二一斤。'],
    ],
    [],
  ],
  ['阿梅：鱼怎么卖？老周：十二一斤。', [['阿梅', '鱼怎么卖？']], ['老周：十二一斤。']],
  [
    '阿梅：鱼怎么卖？便宜点。老周：十二。',
    [
      ['阿梅', '鱼怎么卖？'],
      ['老周', '十二。'],
    ],
    ['便宜点。'],
  ],
  [
    '阿梅：我就笑了。我说：“那算了。”',
    [
      ['阿梅', '我就笑了。'],
      ['阿梅', '那算了。'],
    ],
    ['我说'],
  ],
  [
    '系统：叮！任务：吃饭。奖励：十块。',
    [
      ['系统', '叮！'],
      ['系统', '吃饭。'],
      ['系统', '十块。'],
    ],
    ['任务', '奖励'],
  ],
  // 括号里是动作，引号外面是叙述。
  [
    '林晚：（愤怒地）你滚！（砸包）别再来了！',
    [
      ['林晚', '你滚！'],
      ['林晚', '别再来了！'],
    ],
    [],
  ],
  ['陆沉：“走吧。”他转身离开。', [['陆沉', '走吧。']], []],
  ['她说：“走。”然后指着“出口”。', [['她', '走。']], ['出口']],
  ['陆沉：走吧。', [], []],
])('已经有台词时，还没有人念的字：%s %j', (text, lines, expected) => {
  let from = 0;
  const spoken = lines.map(([name, words]) => {
    const start = text.indexOf(words, from);
    from = start + words.length;
    return { start, end: from, isNamed: (label: string) => label.startsWith(name) };
  });
  const left = wordsOf(text, unspokenSpans(text, shapeOf(text), spoken));
  expect(left.map((words) => words.replace(/[：:]$/, ''))).toEqual(expected);
});

test.each([
  ['陆沉：走吧。', '走吧。'],
  ['阿梅：我就笑了。我说：“那算了。”', '我就笑了。我说：“那算了。”'],
  ['陆沉：“走吧。”', '走吧。'],
  ['陆沉：“走吧。”他转身离开。', '“走吧。”他转身离开。'],
  ['我等了很久。', '我等了很久。'],
  ['「你骗我！」', '你骗我！'],
])('从第一个冒号之后到结尾，没有冒号就是整段：%s', (text, words) => {
  const span = wholeSpeech(text, shapeOf(text));
  expect(span && text.slice(span.start, span.end)).toBe(words);
});

test.each([
  ['陆沉：', '陆沉'],
  ['1. **林晚看着顾北辰**（冷笑）：（起身）“', '林晚看着顾北辰'],
  ['△【特写】陆沉 OS：', '陆沉 OS'],
  ['鱼怎么卖？　老周：', '老周'],
])('台词前面、冒号之前的写法：%s', (text, label) => {
  expect(labelBefore(text, 0, text.length)?.label).toBe(label);
});

// ---- 场次标题：只核对完全标准的 ----

test.each([
  ['1-1　旧站台　夜　外', '旧站台', '夜', 'exterior'],
  ['1-1 日 内 林家客厅', '林家客厅', '日', 'interior'],
  ['第三场 末班车厢 夜 内', '末班车厢', '夜', 'interior'],
  ['场景一：山村小院 日 外', '山村小院', '日', 'exterior'],
  ['第一場　舊書店　夜　內', '舊書店', '夜', 'interior'],
  ['1-2 夜外 海城医院-天台', '海城医院-天台', '夜', 'exterior'],
  ['1-3 院子 日 内/外', '院子', '日', 'both'],
])('标准的场次标题：%s', (line, location, time, setting) => {
  expect(readStandardHeading(line)).toEqual({ location, time, setting });
});

test.each([
  '第三场 走廊',
  '1-3 医院走廊 夜',
  '地点：急诊室',
  '内景 便利店 深夜',
  '第二场 大雨里，陆沉跪在门外',
  '2-3 个黑衣人冲进来，把林小雨按在地上',
  '3-5 名保镖围上来',
  '1-4 他推开门，走了 夜 外',
])('不完全标准的不拿来比对：%s', (line) => {
  expect(readStandardHeading(line)).toBeNull();
});

test('标题和人物表里的字都已经记下来时，不用再看', () => {
  const place = (line: string, ...places: string[]) => hasOnlyKnownWords(line, { places });
  const cast = (line: string, ...names: string[]) => hasOnlyKnownWords(line, { names });
  expect(place('第三场 走廊', '走廊')).toBe(true);
  expect(place('1. 傅氏集团 总裁办公室 日 内', '傅氏集团 总裁办公室')).toBe(true);
  expect(place('时间：同一天', '同一天')).toBe(true);
  expect(cast('人物：林晚、陆沉', '林晚', '陆沉')).toBe(true);
  // 只记了一部分的，也要看。
  expect(place('第一场 顾家餐厅', '家餐厅')).toBe(false);
  expect(cast('人物：林晚、林晚晴', '林晚晴')).toBe(false);
  expect(hasOnlyKnownWords('第二场 陆沉昏倒', { places: ['急诊室'], names: ['陆沉'] })).toBe(false);
  expect(cast('人物：林晚、陆沉、保镖若干', '林晚', '陆沉')).toBe(false);
  expect(cast('演员：导演，她流血了！', '导演')).toBe(false);
});

test.each(['EP3', 'EP 3', 'EP.3', 'EP . 3', 'Episode 3'])('认得英文的集名：%s', (line) => {
  expect(parseEpisodeHeading(`${line} 重逢`)).toEqual({ number: '3', title: '重逢' });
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

test('随机的剧本：分集和分段之后，一个字都不少，先后不变', () => {
  for (let seed = 0; seed < 2000; seed += 1) {
    const text = randomScript(createRandom(seed));
    const episodes = splitEpisodes(text);
    const kept = episodes.flatMap(({ paragraphs }) => paragraphs);
    expect([seed, kept]).toEqual([seed, splitParagraphs(text)]);
    expect(kept.join('').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''));
  }
});
