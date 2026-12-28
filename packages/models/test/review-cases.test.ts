import { expect, test } from 'vitest';
import { prepareMinimaxH3 } from '../src/index.ts';
import { line, person, segment, shot } from './fixtures.ts';

/** 出场的人，加上作品里没有出场的人。 */
function story(cast: string[], others: string[], action: string, changes = {}) {
  const people = cast.map(person);
  return prepareMinimaxH3(
    segment({
      characters: people,
      names: [...cast, ...others].map((name) => ({ name, characterId: name, current: true })),
      shots: [shot(1, { cast, action })],
      ...changes,
    }),
  );
}

test('第 1 条：名字互相包含时不会拆坏，没出场的那个会被拦下，只列实际提到的', () => {
  const rain = story(['小雨'], ['小雨点'], '小雨回头，小雨点跑过来抱住她');
  expect(rain.request.prompt).toContain('人物1回头，小雨点跑过来抱住她');
  expect(rain.problems).toEqual([
    '镜头 1 的动作提到了没有出场的角色“小雨点”：小雨回头，小雨点跑过来抱住她。请加进出场角色，或改写这一处',
  ]);
  const photo = story(['阿栀'], ['阿栀娘'], '阿栀拿起阿栀娘的照片');
  expect(photo.problems.join()).toContain('“阿栀娘”');
  expect(photo.problems.join()).not.toContain('“阿栀”');
});

test('第 2 条：地点名里有角色名不影响；描述里提到时写明是哪一处', () => {
  const { location } = segment();
  const named = story(['阿栀'], ['陆沉'], '阿栀推门', {
    location: { ...location, name: '陆沉的公寓' },
  });
  expect(named.problems).toEqual([]);
  expect(named.request.prompt).not.toContain('陆沉');

  const pictured = story(['阿栀'], ['陆沉'], '阿栀推门', {
    location: { ...location, name: '陆沉的公寓', description: '墙上挂着陆沉的照片' },
  });
  expect(pictured.problems).toEqual([
    '地点“陆沉的公寓”的描述提到了没有出场的角色“陆沉”：墙上挂着陆沉的照片。请加进出场角色，或改写这一处，改完要重新定稿',
  ]);
  const coat = person('阿栀');
  const dressed = story(['阿栀'], ['陆沉'], '阿栀推门', {
    characters: [{ ...coat, look: coat.look && { ...coat.look, description: '穿着陆沉送的外套' } }],
  });
  expect(dressed.problems.join()).toContain('造型“阿栀·校服”的描述提到了没有出场的角色“陆沉”');
});

test.each(['明', '光', '清', '文', '声', '音', '景', '心', '真', '人物', '画面'])(
  '第 3 条：角色叫“%s”，和固定的模板文字撞上时，不影响别的镜头，自己也能出场',
  (name) => {
    for (const type of ['anime', 'realistic'] as const) {
      const style = { type, description: '二维' };
      expect(story(['阿栀'], [name], '阿栀回头', { style }).problems).toEqual([]);
      expect(story([name], [], `${name}回头`, { style }).problems).toEqual([]);
    }
  },
);

test('第 4 条：现在的名字优先于定稿时的旧名，和出场先后无关', () => {
  const old = { ...person('林甲'), characterId: '老' };
  const young = { ...person('甲'), characterId: '新' };
  const names = [
    { name: '甲', characterId: '老', current: false },
    { name: '林甲', characterId: '老', current: true },
    { name: '甲', characterId: '新', current: true },
  ];
  for (const characters of [
    [old, young],
    [young, old],
  ]) {
    const { request, problems } = prepareMinimaxH3(
      segment({
        characters,
        names,
        shots: [shot(1, { cast: ['老', '新'], action: '甲看向林甲' })],
      }),
    );
    const id = (one: string) =>
      `人物${characters.findIndex(({ characterId }) => characterId === one) + 1}`;
    expect(problems).toEqual([]);
    expect(request.prompt).toContain(`${id('新')}看向${id('老')}`);
  }
});

test('第 5 条：动作和台词都空时拦住，有一样就可以', () => {
  const empty = shot(3, { action: '', size: 'close' });
  expect(prepareMinimaxH3(segment({ shots: [empty] })).problems).toEqual([
    '镜头 3 的动作和台词都是空的，请至少写一样',
  ]);
  const spoken = prepareMinimaxH3(
    segment({
      characters: [person('阿栀')],
      shots: [shot(1, { action: '', cast: ['阿栀'], lines: [line('阿栀', '你来了。')] })],
    }),
  );
  expect(spoken.problems).toEqual([]);
});

test.each([
  ['阿栀说：‘你来了。’', true],
  ['阿栀低声说:你来了', true],
  ['阿栀喊道：“等等！”', true],
  ['阿栀喃喃「怎么会」', true],
  ['阿栀低头看信，没有说话', false],
  ['阿栀说完转身离开', false],
])('第 6 条：动作里像是写了对白时提醒，但不拦：%s', (action, warned) => {
  const { problems, notes } = story(['阿栀'], [], action);
  expect(problems).toEqual([]);
  expect(notes.some((note) => note.includes('像是写了对白'))).toBe(warned);
});

test('第 7 条：动漫不固定写成二维；没写明二维还是三维时提醒', () => {
  const styled = (description: string) =>
    story([], [], '起风', { style: { type: 'anime', description } });
  const cg = styled('三维国漫渲染');
  expect(cg.request.prompt).toContain('三维国漫渲染');
  expect(cg.request.prompt).not.toMatch(/二维|不要三维/);
  expect(cg.notes).toEqual([]);
  expect(styled('清爽的赛璐璐上色').notes).toEqual([]);
  expect(styled('色彩明亮').notes.join()).toContain('没有写明是二维还是三维');
});

test.each([
  [4500, 'MiniMax H3 只能生成 4 到 15 的整数秒，镜头 1 现在是 4.5 秒。请把时长改成 5'],
  [
    3000,
    'MiniMax H3 只能生成 4 到 15 的整数秒，镜头 1 现在是 3 秒。请把时长改成 4，多出的部分以后裁掉',
  ],
  [
    16000,
    'MiniMax H3 只能生成 4 到 15 的整数秒，镜头 1 现在是 16 秒。请把时长改成 15，或者拆成几个镜头',
  ],
])('第 9 条：时长不合适时只给一条提示，并说清怎么改：%d 毫秒', (durationMs, message) => {
  expect(prepareMinimaxH3(segment({ shots: [shot(1, { durationMs })] })).problems).toEqual([
    message,
  ]);
});

test('第 10 条：列出替换了哪几处，带上所在的句子', () => {
  const { replacements } = story(['小雨'], [], '小雨撑伞走进小雨里。她停下。', {
    time: '小雨，路灯亮着',
  });
  expect(replacements).toEqual([
    {
      name: '小雨',
      identity: '人物1',
      count: 3,
      places: [
        { where: '这一场的时间和光线', sentence: '小雨，路灯亮着', positions: [0] },
        { where: '镜头 1 的动作', sentence: '小雨撑伞走进小雨里。', positions: [0, 6] },
      ],
    },
  ]);
});

test('第 12 条：台词里有引号时，外层换一种，原文不变', () => {
  const texts = ['他说“走吧”，我没走', '“走”还是「留」？', '普通的一句。'];
  const { request, problems } = prepareMinimaxH3(
    segment({
      characters: [person('阿栀')],
      shots: [
        shot(1, {
          durationMs: 8000,
          cast: ['阿栀'],
          lines: texts.map((text) => line('阿栀', text)),
        }),
      ],
    }),
  );
  expect(problems).toEqual([]);
  expect(request.prompt).toContain('说：「他说“走吧”，我没走」');
  expect(request.prompt).toContain('说：『“走”还是「留」？』');
  expect(request.prompt).toContain('说：“普通的一句。”');
});

test('只有声音、没有出场的人写进动作时提醒', () => {
  const { problems, notes } = prepareMinimaxH3(
    segment({
      characters: [person('阿栀'), { ...person('陆沉'), look: null }],
      shots: [
        shot(1, {
          cast: ['阿栀'],
          action: '陆沉走进来，阿栀抬头',
          lines: [line('陆沉', '我回来了。', { offscreen: true })],
        }),
      ],
    }),
  );
  expect(problems).toEqual([]);
  expect(notes).toEqual([
    '镜头 1 的动作提到了“陆沉”，但这个角色只有声音，没有出场。如果要出现在画面里，请加进出场角色',
  ]);
});

/** [出场的人, 没出场的人, 动作, 提示词里应有的样子；null 表示应该拦下, 说明] */
test.each<[string[], string[], string, string | null]>([
  [['林', '林晚'], [], '林晚推开林', '人物2推开人物1'],
  [['林晚', '晚'], [], '林晚看着晚', '人物1看着人物2'],
  [['林晚', '林晚晴'], [], '林晚晴挽着林晚', '人物2挽着人物1'],
  [['林晚晴'], ['林晚', '晚晴'], '林晚晴坐下', '人物1坐下'],
  [['阿栀', '阿栀娘', '阿栀娘家'], [], '阿栀娘带阿栀回阿栀娘家', '人物2带人物1回人物3'],
  [['大宝', '宝'], [], '大宝抱起宝', '人物1抱起人物2'],
  [['陆沉'], ['陆沉舟'], '陆沉走向陆沉舟', null],
  [['陆沉舟'], ['陆沉'], '陆沉舟走向窗边', '人物1走向窗边'],
  // “小雨点”可能是小雨，也可能是雨点，认不出来就不能猜。
  [['小雨', '雨点'], [], '小雨点头', null],
  [['小雨', '雨点'], [], '小雨看雨点', '人物1看人物2'],
  [['甲乙', '乙丙', '丙'], [], '甲乙丙并排站着', null],
  [['人物2', '阿栀'], [], '人物2牵着阿栀', '人物1牵着人物2'],
  [['人物', '阿栀'], [], '人物牵着阿栀', '人物1牵着人物2'],
  [['Ann'], ['Anna'], 'Ann waves', '人物1 waves'],
  [['Ann'], [], 'Annie 和 Ann 对视', 'Annie 和 人物1 对视'],
  [['Ann'], [], 'ANN 挥手', '人物1 挥手'],
  [['A.B'], [], 'A.B看着AxB', '人物1看着AxB'],
  [['Mary Ann'], [], 'Mary  Ann 挥手', '人物1 挥手'],
  [['老周', '周'], [], '老周和周握手', '人物1和人物2握手'],
  [['(影)'], [], '(影)出现', '人物1出现'],
])('容易混淆的名字：出场 %j，没出场 %j，动作“%s”', (cast, others, action, expected) => {
  const { request, problems } = story(cast, others, action);
  if (expected === null) return expect(problems).toHaveLength(1);
  expect(problems).toEqual([]);
  expect(request.prompt).toContain(expected);
});

test('一段里有几句、几个互相包含的名字时，位置指的是整个名字', () => {
  const { replacements } = story(['阿栀', '阿栀娘'], [], '起风了。 阿栀娘喊阿栀！阿栀回头');
  const marked = replacements.map(({ name, places }) => [
    name,
    ...places.map(({ sentence, positions }) =>
      positions.map((at) => `${sentence}@${at}${sentence.slice(at, at + name.length)}`).join(),
    ),
  ]);
  expect(marked).toEqual([
    ['阿栀娘', '阿栀娘喊阿栀！@0阿栀娘'],
    ['阿栀', '阿栀娘喊阿栀！@4阿栀', '阿栀回头@0阿栀'],
  ]);
});

test('每个用户能填写的画面字段都会替换角色名，漏了哪个都会失败', () => {
  const text = '阿栀在左';
  const base = person('阿栀');
  const { location } = segment();
  const { request, problems, replacements } = prepareMinimaxH3(
    segment({
      style: { type: 'anime', description: `二维，${text}` },
      time: text,
      blocking: text,
      location: { ...location, description: text },
      characters: [
        { ...base, look: base.look && { ...base.look, appearance: text, description: text } },
      ],
      shots: [
        shot(1, {
          cast: ['阿栀'],
          action: text,
          cameraPosition: text,
          lens: text,
          composition: text,
          eyeline: text,
          focus: text,
          lines: [line('阿栀', '我是阿栀。', { tone: text })],
        }),
      ],
    }),
  );
  expect(problems).toEqual([]);
  expect(request.prompt.match(/阿栀/g)).toHaveLength(2);
  expect(request.prompt.match(/人物1在左/g)).toHaveLength(13);
  expect(replacements[0]).toMatchObject({ name: '阿栀', count: 13 });
});
