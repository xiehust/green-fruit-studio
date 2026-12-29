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
import { createRandom, type Random, TRICKY } from '../../../test/support/random.ts';
import { isBetterAnswer, readAnswer } from '../src/index.ts';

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
  withoutShot: [5],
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
  expect(missing).toBe(1);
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
      /第 2 段的台词“这么晚，还有车吗？”没有镜头念/,
      2,
    ],
    [
      '漏了引号里的话',
      (answer) => {
        shotAt(answer, 1).lines = [];
      },
      /第 3 段里的“末班车，还有七分钟。”像是台词，没有放进 lines/,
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
      /原文写明是陆沉说的，不是阿栀/,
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

test('引用带上了称呼、引号或叙述时，只留下说出来的话；漏掉的标点补回来', () => {
  const quote = (index: number, text: string) => (answer: Answer) => {
    lineAt(answer, index).quote = text;
  };
  expect(read(quote(0, '陆沉：这么晚，还有车吗？')).lines[0]).toBe('这么晚，还有车吗？');
  expect(read(quote(1, '“末班车，还有七分钟。”她又低下头')).lines[1]).toBe('末班车，还有七分钟。');
  expect(read(quote(0, '这么晚，还有车吗')).lines[0]).toBe('这么晚，还有车吗？');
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

test('程序认成台词、模型说不是的，不用重问，但仍然列给主人', () => {
  const { problems, content } = read((answer) => {
    firstShot(answer).lines = [];
    answer.notDialogue = [2];
  });
  expect(problems).toEqual([]);
  expect(content.scenes[0]?.shots[0]?.paragraphs).toEqual([1, 2]);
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
    issues: check(source, result.content).map((issue) => issue.code),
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

test('一行里两个人说话：听模型的分法，不会都算成第一个人的，并请主人看一眼', () => {
  const text = ['阿梅：鱼怎么卖？老周：十二一斤，不还价。'];
  const { said, problems, issues } = speakers(text, {
    characters: people('阿梅', '老周'),
    scenes: oneScene([line(1, '鱼怎么卖？', '阿梅'), line(1, '十二一斤，不还价。', '老周')], [1]),
    withoutShot: [],
  });
  expect(said).toEqual([
    ['阿梅', '鱼怎么卖？'],
    ['老周', '十二一斤，不还价。'],
  ]);
  expect(problems).toEqual([]);
  expect(issues).toContain('mixed_speakers');
  // 模型引用整行、只写了一个人时，也不会把“老周：”念出来。
  const whole = speakers(text, {
    characters: people('阿梅'),
    scenes: oneScene([line(1, null, '阿梅')], [1]),
    withoutShot: [],
  });
  expect(whole.said.map(([, words]) => words)).toEqual(['鱼怎么卖？', '十二一斤，不还价。']);
  expect(whole.issues).toContain('mixed_speakers');
});

test('冒号前面带着动作：用模型说的名字，不记成别名', () => {
  const { said, names, problems, issues } = speakers(['林晚看着顾北辰：你知道吗？'], {
    characters: people('林晚', '顾北辰'),
    scenes: oneScene([line(1, null, '林晚')], [1], '林晚看着窗外'),
    withoutShot: [],
  });
  expect(said).toEqual([['林晚', '你知道吗？']]);
  expect(names).toEqual([['林晚'], ['顾北辰']]);
  expect(problems).toEqual([]);
  expect(issues).not.toContain('name_not_in_script');
});

test('景别后面的不是台词，“特写”不会变成角色', () => {
  const { said, names, problems } = speakers(['特写：沈清的手指抚过门上的刻痕。'], {
    characters: people('沈清'),
    scenes: oneScene([], [1]),
    withoutShot: [],
  });
  expect([said, names, problems]).toEqual([[], [['沈清']], []]);
});

test('程序认成标题的，模型放进了镜头：留着，并且问主人', () => {
  const { content, issues } = speakers(['第3集 他终于回来了', '雨。'], {
    characters: [],
    scenes: oneScene([], [1, 2]),
    withoutShot: [],
  });
  expect(shotsOf(content)[0]?.paragraphs).toEqual([1, 2]);
  expect(issues).toContain('format_in_shot');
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

test('写法少见的台词，模型漏了都会提醒', () => {
  for (const text of TRICKY.filter(
    (one) => /[：　]/.test(one) && !/^(?:特写|时间|地点)/.test(one),
  )) {
    const { problems, issues } = speakers([text], {
      characters: [],
      scenes: oneScene([], [1]),
      withoutShot: [],
    });
    expect([text, problems.length > 0]).toEqual([text, true]);
    expect([
      text,
      issues.some((code) => code === 'missing_line' || code === 'possible_line'),
    ]).toEqual([text, true]);
  }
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

test('不管模型怎么答错，原文都有去处，台词一字不差，内容都是完整的', async () => {
  let accepted = 0;
  for (const [index, { paragraphs }] of RANDOM_EPISODES.entries()) {
    const source = readSource(paragraphs);
    const answer = await simulatedAnswer(source);
    for (let round = 0; round < 25; round += 1) {
      const random = createRandom(index * 1000 + round);
      const broken = corrupt(random, answer);
      const { content, missing } = readAnswer(source, '标题', broken);
      expectSound(source, content, [index, round]);
      // 存得进数据库。
      expect(JSON.stringify(content)).not.toMatch(/\\u0000|\\ud[89a-f]/i);
      expect(missing).toBeGreaterThanOrEqual(0);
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
  expect(
    linesOf(content)
      .map((one) => lineText(source, one))
      .join(''),
  ).toBe(
    source.infos
      .flatMap(({ speech }, index) =>
        speech.map(({ start, end }) => source.paragraphs[index]?.slice(start, end)),
      )
      .join(''),
  );
});
