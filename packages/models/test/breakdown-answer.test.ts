import {
  type BreakdownContent,
  linesOf,
  lineText,
  readSource,
  SAMPLE_SCRIPT,
  shotsOf,
  splitEpisodes,
} from '@green-fruit/shared';
import { describe, expect, test } from 'vitest';
import {
  breakDown,
  check,
  expectSound,
  RANDOM_EPISODES,
  simulatedAnswer,
} from '../../../test/support/breakdowns.ts';
import { correctAnswer, MARKED_SCRIPTS, saidIn } from '../../../test/support/marked-scripts.ts';
import { createRandom, type Random, TRICKY } from '../../../test/support/random.ts';
import { isBetterAnswer, readAnswer, writeBreakdownRequest } from '../src/index.ts';

type Line = {
  paragraph: unknown;
  quote: unknown;
  speaker: unknown;
  tone: unknown;
  offscreen: unknown;
};
type Shot = {
  paragraphs: unknown[];
  size: unknown;
  camera: unknown;
  action: unknown;
  cast: unknown[];
  lines: Line[];
};
interface Answer {
  characters: { name: unknown; aliases: unknown[] }[];
  props: unknown[];
  scenes: { location: unknown; time: unknown; setting: unknown; shots: Shot[] }[];
  withoutShot: unknown[];
  notDialogue: unknown[];
}

const TEXT = [
  '雨夜，站灯昏黄。',
  '陆沉：这么晚，还有车吗？',
  '阿栀抬起头：“末班车，还有七分钟。”她又低下头。',
  '小栀：好，好，好。',
  '广播里传来电流声。',
];
const shot = (changes: Partial<Shot>): Shot => ({
  paragraphs: [],
  size: 'wide',
  camera: 'static',
  action: '抬头',
  cast: [],
  lines: [],
  ...changes,
});
const line = (paragraph: number, quote: string | null, speaker: string | null): Line => ({
  paragraph,
  quote,
  speaker,
  tone: '',
  offscreen: false,
});
/** 完全合格的回答。 */
const good = (): Answer => ({
  characters: [
    { name: '陆沉', aliases: [] },
    { name: '阿栀', aliases: ['小栀'] },
  ],
  props: [],
  scenes: [
    {
      location: '站台',
      time: '雨夜',
      setting: 'exterior',
      shots: [
        shot({ paragraphs: [1, 2], cast: ['陆沉'], lines: [line(2, null, '陆沉')] }),
        shot({
          paragraphs: [3],
          cast: ['阿栀'],
          lines: [line(3, '末班车，还有七分钟。', '阿栀')],
        }),
        shot({ paragraphs: [4], cast: ['阿栀'], lines: [line(4, null, '阿栀')] }),
      ],
    },
  ],
  withoutShot: [{ paragraph: 5, why: 'sound' }],
  notDialogue: [],
});
const read = (change: (answer: Answer) => unknown = () => undefined, text = TEXT) => {
  const answer = good();
  const changed = change(answer);
  const source = readSource(text);
  const result = readAnswer(source, '', changed ?? answer);
  expectSound(source, result.content, answer);
  return { ...result, lines: linesOf(result.content).map((one) => lineText(source, one)) };
};
const shotAt = (answer: Answer, index: number) => {
  const found = answer.scenes[0]?.shots[index];
  if (!found) throw new Error('没有这个镜头');
  return found;
};
const lineAt = (answer: Answer, index: number) => shotAt(answer, index).lines[0] as Line;
const firstShot = (answer: Answer) => shotAt(answer, 0);
const firstLine = (answer: Answer) => lineAt(answer, 0);

test('合格的回答：没有问题，别名等主人确认', () => {
  const { content, problems, lines, missing } = read();
  expect(problems).toEqual([]);
  expect(missing).toBe(0);
  expect(lines).toEqual(['这么晚，还有车吗？', '末班车，还有七分钟。', '好，好，好。']);
  expect(content.characters.map(({ name, aliases }) => [name, aliases])).toEqual([
    ['陆沉', []],
    ['阿栀', [{ name: '小栀', confirmed: false }]],
  ]);
  expect(new Set(linesOf(content).map((one) => one.characterId)).size).toBe(2);
});

describe('不合格的地方写明位置，不影响其余的内容', () => {
  test.each<[string, (answer: Answer) => unknown, RegExp, number]>([
    [
      '改了台词的一个字',
      (answer) => {
        firstLine(answer).quote = '这么晚，还有车么？';
      },
      /第 1 个镜头、第 2 段的台词“这么晚，还有车么？”，在这一段里找不到一模一样的/,
      2,
    ],
    [
      '漏了一句台词',
      (answer) => {
        firstShot(answer).lines = [];
      },
      /这一句是不是台词？第 2 段：“这么晚，还有车吗？”/,
      2,
    ],
    [
      '漏了引号里的话',
      (answer) => {
        shotAt(answer, 1).lines = [];
      },
      /这一句是不是台词？第 3 段：“末班车，还有七分钟。”/,
      2,
    ],
    [
      '漏了一段，又没有说明',
      (answer) => {
        answer.withoutShot = [];
      },
      /第 5 段没有放进任何镜头，也没有写进 withoutShot/,
      3,
    ],
    [
      '编号越界',
      (answer) => {
        firstShot(answer).paragraphs = [1, 2, 99, -1, 1.5, '3'];
      },
      /第 1 个镜头的 paragraphs 里有 99，原文没有这一段/,
      3,
    ],
    [
      '同一句用了两次',
      (answer) => {
        firstShot(answer).lines.push(line(2, null, '陆沉'));
      },
      /已经用过了，每句只能放一次/,
      3,
    ],
    [
      '先后不对',
      (answer) => {
        answer.scenes[0]?.shots.reverse();
      },
      /先后和原文不同/,
      3,
    ],
    [
      '说话的人和原文写的不同',
      (answer) => {
        firstLine(answer).speaker = '阿栀';
      },
      /原文写的是“陆沉：”，模型说是阿栀.*请核对 speaker/,
      3,
    ],
    [
      '说话的人写成代词',
      (answer) => {
        lineAt(answer, 1).speaker = '她';
      },
      /写的是“她”，要写出是哪个角色/,
      3,
    ],
    [
      '不存在的景别',
      (answer) => {
        firstShot(answer).size = 'huge';
      },
      /第 1 个镜头的 size 是 "huge"，不在允许的值里/,
      3,
    ],
    [
      '原文没有的角色和道具',
      (answer) => {
        answer.characters.push({ name: '王总', aliases: [] });
        answer.props.push('手枪');
      },
      /“王总”，原文里没有这个叫法/,
      3,
    ],
    ['空的回答', () => ({}), /scenes 里没有任何场/, 0],
    ['不是对象', () => [1, 2], /scenes 里没有任何场/, 0],
  ])('%s', (_name, change, problem, count) => {
    const { problems, lines } = read(change);
    expect(problems.join('\n')).toMatch(problem);
    expect(lines).toHaveLength(count);
  });
});

test('多出来的字段不影响结果', () => {
  expect(
    read((answer) => ({
      ...answer,
      comment: '好的',
      scenes: answer.scenes.map((one) => ({ ...one, id: 1 })),
    })).problems,
  ).toEqual([]);
});

test('引用带上了称呼或引号时去掉；漏掉的标点补回来；带着叙述的不改，问一声', () => {
  const quote = (index: number, text: string) => (answer: Answer) => {
    lineAt(answer, index).quote = text;
  };
  expect(read(quote(0, '陆沉：这么晚，还有车吗？')).lines[0]).toBe('这么晚，还有车吗？');
  expect(read(quote(1, '“末班车，还有七分钟。”')).lines[1]).toBe('末班车，还有七分钟。');
  expect(read(quote(0, '这么晚，还有车吗')).lines[0]).toBe('这么晚，还有车吗？');
  const wide = read(quote(1, '“末班车，还有七分钟。”她又低下头'));
  expect(wide.lines[1]).toBe('“末班车，还有七分钟。”她又低下头。');
  // 引号外面的要不要念，只问主人。告诉模型的话，它会把本来对的也改短。
  expect(wide.problems).toEqual([]);
  expect(
    check(readSource(TEXT), wide.content).find((one) => one.code === 'outside_quotes'),
  ).toMatchObject({
    undecided: true,
    options: [{ label: '只念“末班车，还有七分钟。”' }, { label: '都要念' }],
  });
});

test('quote 填 null 是第一个冒号之后的全部，一个字都不去掉', () => {
  for (const [text, words] of [
    ['阿梅：我就笑了。我说：“那算了。”', '我就笑了。我说：“那算了。”'],
    [
      '阿梅：两个条件。第一：不许提他。第二：给我加个蛋。',
      '两个条件。第一：不许提他。第二：给我加个蛋。',
    ],
    ['阿梅：叮！任务。奖励：现金一百万。', '叮！任务。奖励：现金一百万。'],
    ['阿梅：他写的是“好。陆沉：完。”就这几个字。', '他写的是“好。陆沉：完。”就这几个字。'],
    ['阿梅对着镜头：家人们。', '家人们。'],
  ]) {
    const { said, names, problems, issues } = speakers([text ?? ''], {
      characters: people('阿梅'),
      scenes: oneScene([line(1, null, '阿梅')], [1]),
      withoutShot: [],
    });
    expect(said).toEqual([['阿梅', words]]);
    expect([names, problems, issues]).toEqual([[['阿梅']], [], []]);
  }
});

test('一句台词分给几个镜头，同样的字各用各的', () => {
  const { lines, problems } = read((answer) => {
    const shots = answer.scenes[0]?.shots as Shot[];
    shots.pop();
    for (const quote of ['好，', '好，', '好。']) {
      shots.push(shot({ paragraphs: [4], lines: [line(4, quote, '阿栀')] }));
    }
  });
  expect(problems).toEqual([]);
  expect(lines.slice(2)).toEqual(['好，', '好，', '好。']);
});

test('模型说不是台词的，合成一条请主人确认；冒号前面整个就是它自己列出的角色时单独问', () => {
  const denied = (text: string) =>
    speakers([text], {
      characters: people('沈清'),
      scenes: oneScene([], [1]),
      withoutShot: [],
      notDialogue: [1],
    });
  expect(denied('特写：沈清的手指抚过门上的刻痕。')).toMatchObject({
    said: [],
    names: [['沈清']],
    problems: [],
    issues: ['not_dialogue'],
  });
  expect(denied('沈清：十年了。').issues).toEqual(['possible_line']);
  // 说不用拍也一样，不混在标题里一起问。
  const hidden = speakers(['雨。', '沈清：十年了。', '道具：伞'], {
    characters: people('沈清'),
    scenes: oneScene([], [1]),
    withoutShot: [
      { paragraph: 2, why: 'note' },
      { paragraph: 3, why: 'note' },
    ],
  });
  expect(hidden.problems.join()).toContain('第 2 段没有放进任何镜头');
  expect(hidden.issues).toEqual(['uncovered', 'without_shot']);
});

test('特别长的台词和特别多的台词都存得下，一个字都不少', async () => {
  const long = '很长的一句话，'.repeat(200);
  const text = [
    `陆沉：${long}`,
    ...Array.from({ length: 50 }, (_, index) => `阿栀：第${index}句。`),
  ];
  const source = readSource(text);
  const lines = text.map((_, index) => line(index + 1, null, index === 0 ? '陆沉' : '阿栀'));
  const answer = {
    ...good(),
    scenes: [
      {
        location: '站台',
        time: '',
        setting: null,
        shots: [shot({ paragraphs: text.map((_, index) => index + 1), lines })],
      },
    ],
    withoutShot: [],
  };
  const { content, problems } = readAnswer(source, '', answer);
  expectSound(source, content, 'long');
  expect(problems.filter((problem) => !problem.includes('原文里没有'))).toEqual([]);
  expect(
    linesOf(content)
      .map((one) => lineText(source, one))
      .join(''),
  ).toBe(text.map((one) => one.slice(3)).join(''));
});

test('两次都不合格时，用丢得少的那次；一样时用问题少的', () => {
  const best = read();
  const lost = read((answer) => {
    firstShot(answer).lines = [];
  });
  const wrong = read((answer) => {
    firstShot(answer).size = 'huge';
  });
  expect(isBetterAnswer(best, lost)).toBe(true);
  expect(isBetterAnswer(lost, best)).toBe(false);
  expect(isBetterAnswer(wrong, best)).toBe(false);
  expect(isBetterAnswer(best, best)).toBe(true);
});

// ---- 模型和程序说法不同 ----

const speakers = (text: string[], answer: Partial<Answer>) => {
  const source = readSource(text);
  const result = readAnswer(source, '', { ...good(), ...answer });
  expectSound(source, result.content, text);
  const nameOf = (id: string | null) =>
    result.content.characters.find((character) => character.id === id)?.name ?? null;
  return {
    ...result,
    source,
    said: linesOf(result.content).map((one) => [nameOf(one.characterId), lineText(source, one)]),
    // 这里的地点都是随便写的，也不管时长。
    issues: check(source, result.content)
      .map((issue) => issue.code)
      .filter((code) => code !== 'location_not_in_script' && code !== 'speech_too_long'),
    names: result.content.characters.map(({ name, aliases }) => [
      name,
      ...aliases.map((one) => one.name),
    ]),
  };
};
const oneScene = (lines: Line[], paragraphs: number[], action = '说话') => [
  { location: '菜市场', time: '', setting: null, shots: [shot({ paragraphs, lines, action })] },
];
const people = (...names: string[]) => names.map((name) => ({ name, aliases: [] }));

test('写进 notDialogue 的字都看得到，可以单独加成台词；重问时不会教模型这样写', () => {
  const { source, content, problems } = speakers(
    ['林晚：加班。你管得着吗？', '林晚看着陆沉：别等我了。', '她们都叫他“小栀”。'],
    {
      characters: people('林晚', '陆沉'),
      scenes: oneScene([line(1, '加班。', '林晚')], [1, 2, 3]),
      withoutShot: [],
      notDialogue: [1, 2, 3],
    },
  );
  expect(problems).toEqual([]);
  const [issue] = check(source, content).filter((one) => one.code === 'not_dialogue');
  expect(issue?.title).toBe('模型认为这 3 段里的字不是台词，对吗？');
  expect(issue?.items?.map(({ paragraph, words }) => [paragraph, words])).toEqual([
    [1, ['你管得着吗？']],
    [2, ['别等我了。']],
    [3, ['小栀']],
  ]);
  const missed = speakers(['林晚看着陆沉：别等我了。'], {
    characters: people('林晚', '陆沉'),
    scenes: oneScene([], [1]),
    withoutShot: [],
  });
  expect(missed.problems.join()).toContain('先确认是不是漏了，漏了就放进 lines');
});

test('台词以引号里的词开头，或者引号里有冒号：答对时不问，漏了的一个字都不少', () => {
  const ask = (text: string, name: string, quote: string | null | undefined) =>
    speakers([text], {
      characters: people(name),
      scenes: oneScene(quote === undefined ? [] : [line(1, quote, name)], [1]),
      withoutShot: [],
    });
  const wordsOf = ({ source, content }: ReturnType<typeof ask>) =>
    check(source, content).flatMap((one) => one.words ?? []);
  for (const [text, name, quote] of [
    ['记者：“归鸟”这个名字，是您起的吗？', '记者', null],
    ['江月：“清者自清”，这四个字我还给你们。', '江月', '“清者自清”，这四个字我还给你们。'],
    ['“我只问你一句：当年是不是你？”沈砚盯着他。', '沈砚', '我只问你一句：当年是不是你？'],
    ['路人1：3块钱一个？', '路人1', null],
    ['小满　　你写的“归鸟”，我看过了。', '小满', '你写的“归鸟”，我看过了。'],
  ] as const) {
    const right = ask(text, name, quote);
    expect([text, right.problems, right.issues]).toEqual([text, [], []]);
    const missed = ask(text, name, undefined);
    expect([text, missed.issues, wordsOf(missed)]).toEqual([
      text,
      ['possible_line'],
      [quote ?? text.slice(text.indexOf('：') + 1)],
    ]);
  }
  expect(wordsOf(ask('记者：“归鸟”这个名字，是您起的吗？', '记者', '归鸟'))).toEqual([
    '这个名字，是您起的吗？',
  ]);
});

test('冒号前面引号里的话漏了就会问，分不出是台词还是名称的也问', () => {
  for (const [text, name, quote, missing] of [
    ['“走吧”，陆沉说：“车在外面。”', '陆沉', '车在外面。', '走吧'],
    ['“别碰我”林晚后退一步，冷笑：“脏。”', '林晚', '脏。', '别碰我'],
    ['林晚喊“救命”，陆沉回头：“谁？”', '陆沉', '谁？', '救命'],
    ['陆沉指着“归鸟”的招牌：“就是这儿。”', '陆沉', '就是这儿。', '归鸟'],
  ] as const) {
    const { source, content, problems } = speakers([text], {
      characters: people('陆沉', '林晚'),
      scenes: oneScene([line(1, quote, name)], [1]),
      withoutShot: [],
    });
    expect(problems.join()).toContain(missing);
    const asked = check(source, content).flatMap((one) => one.words ?? []);
    expect([text, asked]).toEqual([text, [missing]]);
  }
});

test('一行里两个人说话：听模型的分法；漏了一个人就会问', () => {
  const text = ['阿梅：鱼怎么卖？老周：十二一斤，不还价。'];
  const split = speakers(text, {
    characters: people('阿梅', '老周'),
    scenes: oneScene([line(1, '鱼怎么卖？', '阿梅'), line(1, '十二一斤，不还价。', '老周')], [1]),
    withoutShot: [],
  });
  expect(split.said).toEqual([
    ['阿梅', '鱼怎么卖？'],
    ['老周', '十二一斤，不还价。'],
  ]);
  expect([split.problems, split.issues]).toEqual([[], []]);
  const half = speakers(text, {
    characters: people('阿梅', '老周'),
    scenes: oneScene([line(1, '鱼怎么卖？', '阿梅')], [1]),
    withoutShot: [],
  });
  expect(half.problems.join()).toContain('“老周：十二一斤，不还价。”');
  expect(half.issues).toEqual(['missing_line']);
});

test('冒号前面写着动作：用模型说的人，不记成别名，也不问', () => {
  const { said, names, problems, issues } = speakers(['林晚看着顾北辰：你知道吗？'], {
    characters: people('林晚', '顾北辰'),
    scenes: oneScene([line(1, null, '林晚')], [1], '林晚看着窗外'),
    withoutShot: [],
  });
  expect(said).toEqual([['林晚', '你知道吗？']]);
  expect(names).toEqual([['林晚'], ['顾北辰']]);
  expect([problems, issues]).toEqual([[], []]);
});

test('名字相近的两个人弄混了：重问时指出来，仍然不一致就问主人，不预先选定', () => {
  for (const [full, short] of [
    ['林晚晴', '林晚'],
    ['王总助理', '王总'],
    ['陆沉母亲', '陆沉'],
    ['保镖甲', '保镖'],
  ] as const) {
    const { said, problems, issues, source, content } = speakers(
      [`${full}：你给我站住！`, `${short}：凭什么？`],
      {
        characters: people(full, short),
        scenes: oneScene([line(1, null, short), line(2, null, short)], [1, 2]),
        withoutShot: [],
      },
    );
    // 不改掉模型的回答。
    expect(said.map(([name]) => name)).toEqual([short, short]);
    expect(problems).toHaveLength(1);
    expect(issues).toEqual(['speaker_differs']);
    const [issue] = check(source, content);
    expect(issue).toMatchObject({
      undecided: true,
      options: [{ label: `是${full}` }, { label: `是${short}` }],
    });
  }
});

test('不用拍的段落合成一条问，每段写明是什么、为什么；标题和人物表不用看', () => {
  const text = [
    '第1集 重逢',
    '1-1 站台 夜 外',
    '第三场 走廊',
    '人物：陆沉、保镖若干',
    '道具：旧车票',
    '雨。',
    '【闪回结束】',
  ];
  const { source, content, problems } = speakers(text, {
    characters: people('陆沉'),
    scenes: [{ location: '走廊', time: '', setting: null, shots: [shot({ paragraphs: [6] })] }],
    withoutShot: [
      { paragraph: 1, why: 'title' },
      { paragraph: 2, why: 'heading' },
      { paragraph: 3, why: 'heading' },
      { paragraph: 4, why: 'cast' },
      { paragraph: 5, why: 'note' },
      { paragraph: 7, why: '不认得的' },
      { paragraph: 99, why: 'note' },
    ],
  });
  expect(problems).toEqual([]);
  const issues = check(source, content).filter((one) => one.code === 'without_shot');
  expect(issues.map(({ title }) => title)).toEqual(['模型认为有 4 段不用拍，对吗？']);
  // “站台”没有记在后面那一场里，“保镖若干”不在角色里，所以也列出来。
  expect(issues[0]?.items?.map(({ paragraph, why }) => [paragraph, why])).toEqual([
    [2, 'heading'],
    [4, 'cast'],
    [5, 'note'],
    [7, 'note'],
  ]);
  expect(issues[0]?.items?.[2]?.options.map(({ label }) => label)).toEqual([
    '放进镜头 1',
    '单独做一个镜头',
  ]);
});

test('别名和角色只来自模型写明的，而且要在原文里出现过', () => {
  const { names, problems } = speakers(['林晚看着顾北辰：晚晚知道。', '我说：奖励：好。'], {
    characters: [{ name: '林晚', aliases: ['晚晚', '小晚'] }],
    scenes: oneScene([line(1, null, '林晚'), line(2, null, '林晚')], [1, 2]),
    withoutShot: [],
  });
  expect(names).toEqual([['林晚', '晚晚']]);
  expect(problems).toEqual(['林晚的别名“小晚”，原文里没有这个叫法']);
});

test('把两个都说过话的人合成一个：必须先确认', () => {
  const { source, content } = speakers(['陆沉：你来了。', '阿栀：嗯。'], {
    characters: [{ name: '阿栀', aliases: ['陆沉'] }],
    scenes: oneScene([line(1, null, '陆沉'), line(2, null, '阿栀')], [1, 2]),
    withoutShot: [],
  });
  const issue = check(source, content).find((one) => one.code === 'alias_unconfirmed');
  expect(issue).toMatchObject({ title: '“陆沉”是不是阿栀？', blocking: true });
});

test('模型把任何写法的台词漏了，都会重问，也会问主人', () => {
  for (const text of TRICKY.filter((one) => /[：“　]/.test(one))) {
    const { problems, issues } = speakers([text], {
      characters: [],
      scenes: oneScene([], [1]),
      withoutShot: [],
    });
    expect([text, problems.length, issues]).toEqual([text, 1, ['possible_line']]);
  }
});

test('提示词里的例子自己能通过核对', () => {
  const { system } = writeBreakdownRequest({
    source: readSource([]),
    known: { characters: [], locations: [] },
  });
  const paragraphs = [...system.matchAll(/^\{"n":\d+,"text":(".*")\}$/gm)].map(
    ([, text = '']) => JSON.parse(text) as string,
  );
  const answer = JSON.parse(/^\{"characters".*$/m.exec(system)?.[0] ?? '') as unknown;
  const source = readSource(paragraphs);
  const { content, problems } = readAnswer(source, '', answer);
  expect(problems).toEqual([]);
  expect(check(source, content).map((issue) => issue.code)).toEqual(['not_dialogue']);
});

// ---- 评审写的剧本 ----

test('模型完全答对时：说话的人和台词一字不差，不用重问，除了确认别名几乎没有提醒', () => {
  const counts = new Map<string, number>();
  for (const [title, script] of Object.entries(MARKED_SCRIPTS)) {
    const source = readSource(script.lines.map(({ t }) => t));
    const { content, problems } = readAnswer(source, '', correctAnswer(script));
    expectSound(source, content, title);
    expect([title, problems]).toEqual([title, []]);
    const nameOf = (id: string | null) =>
      content.characters.find((character) => character.id === id)?.name ?? '';
    const join = (lines: { speaker: string; words: string }[]) =>
      lines.map(({ speaker, words }) => `${speaker}：${words.replace(/\s/g, '')}`);
    // 一句分给几个镜头的，接起来再比。
    const said = Map.groupBy(linesOf(content), (one) => one.paragraph);
    for (const [index, marked] of script.lines.entries()) {
      const lines = said.get(index + 1) ?? [];
      const merged = lines.reduce<{ speaker: string; words: string; end: number }[]>((all, one) => {
        const speaker = nameOf(one.characterId);
        const last = all.at(-1);
        const words = lineText(source, one);
        const between = source.paragraphs[index]?.slice(last?.end, one.start) ?? '';
        if (last?.speaker === speaker && between.trim() === '') {
          last.words += words;
          last.end = one.end;
        } else all.push({ speaker, words, end: one.end });
        return all;
      }, []);
      expect([title, join(merged)]).toEqual([title, join(saidIn(marked))]);
    }
    for (const { code } of check(source, content)) counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  expect(Object.fromEntries(counts)).toEqual({
    // 都是真的别名，要主人确认；“阿沉”是模型没有列出来的一个。
    alias_unconfirmed: 12,
    maybe_alias: 1,
    // “特写：”这样写着冒号、又不是台词的，每份剧本最多一条。
    not_dialogue: 4,
    // 闪回、字幕、道具这样的说明，每份剧本最多一条。
    without_shot: 6,
  });
});

// ---- 随机的坏输出 ----

const JUNK: unknown[] = [
  null,
  undefined,
  '',
  0,
  -1,
  1.5,
  1e12,
  true,
  [],
  {},
  '她',
  '不存在的人',
  '\0\ud800坏字符',
  '很长'.repeat(2000),
  ['嵌套', [1]],
];

/** 随便弄坏一处：删、重复、换成别的、打乱先后、多加字段。 */
function corrupt(random: Random, value: unknown): unknown {
  const { pick, int, chance } = random;
  if (chance(0.04)) return pick(JUNK);
  if (Array.isArray(value)) {
    let items = value.map((item) => corrupt(random, item));
    if (chance(0.15)) items = items.filter(() => chance(0.7));
    if (chance(0.1) && items.length > 0) items.push(structuredClone(pick(items)));
    if (chance(0.1)) items.reverse();
    if (chance(0.05)) items.push(pick(JUNK));
    return items;
  }
  if (typeof value === 'object' && value !== null) {
    const fields = Object.entries(value).filter(() => !chance(0.03));
    const changed = fields.map(([key, one]) => [key, corrupt(random, one)] as const);
    return Object.fromEntries(chance(0.05) ? [...changed, ['extra', pick(JUNK)]] : changed);
  }
  if (typeof value === 'number' && chance(0.1)) return value + int(5) - 2;
  if (typeof value === 'string' && value.length > 1 && chance(0.1)) {
    const at = int(value.length);
    return value.slice(0, at) + pick(['', '改', '，', '\ud83d']) + value.slice(at + 1);
  }
  return value;
}

/** 和剧本没有关系的回答：随便引用几个字，随便说是谁。 */
function randomAnswer({ pick, int, chance }: Random, paragraphs: readonly string[]): Answer {
  const names = ['阿栀', '陆沉', '林小雨', '旁白', '他说', '第一', '不存在的人'];
  const paragraph = () => 1 + int(paragraphs.length + 1);
  const part = (number: number) => {
    const text = paragraphs[number - 1] ?? '';
    const start = int(text.length);
    return text.slice(start, start + 1 + int(12));
  };
  const lines = () =>
    Array.from({ length: int(4) }, () => {
      const number = paragraph();
      return line(number, chance(0.3) ? null : part(number), chance(0.1) ? null : pick(names));
    });
  const numbers = () => Array.from({ length: int(5) }, paragraph);
  return {
    characters: names.filter(() => chance(0.5)).map((name) => ({ name, aliases: [pick(names)] })),
    props: [],
    scenes: Array.from({ length: 1 + int(4) }, () => ({
      location: chance(0.2) ? null : part(paragraph()),
      time: chance(0.5) ? '' : '夜',
      setting: null,
      shots: Array.from({ length: 1 + int(6) }, () =>
        shot({ paragraphs: numbers(), lines: lines(), cast: [pick(names)] }),
      ),
    })),
    withoutShot: numbers().map((one) => ({
      paragraph: one,
      why: pick(['title', 'heading', 'cast', 'note', 'sound']),
    })),
    notDialogue: chance(0.5) ? [] : numbers(),
  };
}

/** 回答里写成名字的地方。 */
function namesIn(answer: unknown): Set<string> {
  const names = new Set<string>();
  JSON.stringify(answer, (key, value) => {
    if (['name', 'aliases', 'speaker', 'cast'].includes(key)) {
      for (const one of [value].flat(3)) if (typeof one === 'string') names.add(tidy(one));
    }
    return value;
  });
  return names;
}
const tidy = (name: string) => name.replaceAll('\0', '').replace(/\s+/g, ' ').trim().toWellFormed();

// 只是算得多：平时四五秒，GitHub 的机器忙时要二十秒左右。
test('不管模型怎么答，每个字都有去处，台词一字不差；角色和别名只来自它写明的', {
  timeout: 60_000,
}, async () => {
  let accepted = 0;
  for (const [index, { paragraphs }] of RANDOM_EPISODES.entries()) {
    const source = readSource(paragraphs);
    const answer = await simulatedAnswer(source);
    for (let round = 0; round < 25; round += 1) {
      const random = createRandom(index * 1000 + round);
      const broken = round % 5 === 4 ? randomAnswer(random, paragraphs) : corrupt(random, answer);
      const { content, missing } = readAnswer(source, '标题', broken);
      expectSound(source, content, [index, round]);
      // 存得进数据库。
      expect(JSON.stringify(content)).not.toMatch(/\\u0000|\\ud[89a-f]/i);
      expect(missing).toBeGreaterThanOrEqual(0);
      const names = namesIn(broken);
      for (const { name, aliases } of content.characters) {
        for (const one of [name, ...aliases.map((alias) => alias.name)]) {
          expect([
            index,
            round,
            one,
            [...names].some((written) => written.startsWith(one)),
          ]).toEqual([index, round, one, true]);
        }
      }
      accepted += shotsOf(content).length;
    }
  }
  expect(accepted).toBeGreaterThan(1000);
});

test('示例剧本：模拟模型拆成三场，全部合格', async () => {
  const [episode] = splitEpisodes(SAMPLE_SCRIPT.text);
  const { source, content, problems } = await breakDown(episode?.paragraphs ?? []);
  expect(problems).toEqual([]);
  const scenes = (one: BreakdownContent) =>
    one.scenes.map(({ location, time, setting }) => [location, time, setting]);
  expect(scenes(content)).toEqual([
    ['旧站台', '夜', 'exterior'],
    ['末班车厢', '夜', 'interior'],
    ['医院天台', '清晨', 'exterior'],
  ]);
  const said = (episode?.paragraphs ?? []).flatMap((text) =>
    /^人物/.test(text) || !/^[^：]{1,8}：/.test(text) ? [] : text.slice(text.indexOf('：') + 1),
  );
  expect(
    linesOf(content)
      .map((one) => lineText(source, one))
      .join(''),
  ).toBe(said.join(''));
});
