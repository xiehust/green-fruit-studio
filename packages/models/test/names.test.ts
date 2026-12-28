import { expect, test } from 'vitest';
import { type NameEntry, prepareMinimaxH3, type SegmentSnapshot } from '../src/index.ts';
import { line, person, segment, shot } from './fixtures.ts';

const now = (name: string, characterId = name): NameEntry => ({ name, characterId, current: true });
const alias = (name: string, characterId: string): NameEntry => ({
  ...now(name, characterId),
  alias: true,
});
const old = (name: string, characterId: string): NameEntry => ({
  ...now(name, characterId),
  current: false,
});

/** 一个镜头：谁出场，作品里有哪些名字，动作怎么写。 */
const story = (
  cast: string[],
  names: NameEntry[],
  action: string,
  changes: Partial<SegmentSnapshot> = {},
) =>
  prepareMinimaxH3(
    segment({
      characters: cast.map(person),
      names,
      shots: [shot(1, { cast, action })],
      ...changes,
    }),
  );

test('两个名字隔着一个已经替换的名字时，不误报漏进了角色名', () => {
  const { request, problems } = story(
    ['阿宁', '沈安'],
    [now('阿宁'), now('沈安')],
    '沈阿宁安静地坐着，沈安站在门口',
  );
  expect(problems).toEqual([]);
  expect(request.prompt).toContain('沈人物1安静地坐着，人物2站在门口');
});

test('没出场的人用过的旧名只提醒，写明是谁、在哪一句', () => {
  const names = [now('阿栀'), old('女孩', '阿栀'), now('老板')];
  const { problems, notes } = story(['老板'], names, '起风了。老板递给女孩一杯茶');
  expect(problems).toEqual([]);
  expect(notes).toEqual([
    '“女孩”是阿栀用过的名字，但阿栀没有出场，没有替换：镜头 1 的动作“老板递给女孩一杯茶”。如果指的是阿栀，请加进出场角色；如果只是普通词语，不用改',
  ]);
  // 出场时照常替换。
  expect(story(['阿栀'], names, '女孩回头').request.prompt).toContain('人物1回头');
});

test('一个旧名用过几个人时保持原样，提醒改用现在的名字', () => {
  const names = [now('阿栀'), old('女孩', '阿栀'), now('林晚'), old('女孩', '林晚')];
  const { request, problems, notes } = story(['阿栀'], names, '阿栀扶起女孩');
  expect(problems).toEqual([]);
  expect(request.prompt).toContain('人物1扶起女孩');
  expect(notes).toEqual([
    '“女孩”是阿栀和林晚都用过的名字，分不清是谁，没有替换：镜头 1 的动作“阿栀扶起女孩”。如果指的是其中一个，请改用现在的名字；如果只是普通词语，不用改',
  ]);
});

test('旧名和现在的名字交叉时仍然要求改写，并说明哪个是旧名', () => {
  const names = [now('小雨'), now('林晚'), old('雨点', '林晚')];
  expect(story(['小雨'], names, '小雨点头').problems).toEqual([
    '镜头 1 的动作里分不清是“小雨”还是“雨点”（林晚用过的名字）：小雨点头。请换个写法',
  ]);
});

test('别名换成同一个身份，并列在替换里', () => {
  const names = [now('林小雨'), alias('小雨', '林小雨'), alias('小林', '林小雨'), now('陆沉')];
  const { request, problems, notes, replacements } = story(
    ['林小雨', '陆沉'],
    names,
    '小雨撑伞走来，陆沉喊住小林。林小雨回头',
    { blocking: '小雨在左，陆沉在右' },
  );
  expect({ problems, notes }).toEqual({ problems: [], notes: [] });
  expect(request.prompt).toContain('人物1撑伞走来，人物2喊住人物1。人物1回头');
  expect(request.prompt).toContain('开场站位：人物1在左，人物2在右');
  expect(replacements.map(({ name, identity, count }) => [name, identity, count])).toEqual([
    ['小雨', '人物1', 2],
    ['陆沉', '人物2', 2],
    ['小林', '人物1', 1],
    ['林小雨', '人物1', 1],
  ]);
});

test('没出场的人的别名也会拦下，并写明是谁的别名', () => {
  const names = [now('林小雨'), alias('小雨', '林小雨'), now('陆沉')];
  expect(story(['陆沉'], names, '陆沉看向小雨').problems).toEqual([
    '镜头 1 的动作提到了没有出场的角色“林小雨”（别名“小雨”）：陆沉看向小雨。请加进出场角色，或改写这一处',
  ]);
});

test('同一个人的称呼和别名交叉时不算分不清，从左边最长的开始认', () => {
  const names = [now('林小雨'), alias('雨姐', '林小雨')];
  const { request, problems } = story(['林小雨'], names, '林小雨姐姐走来');
  expect(problems).toEqual([]);
  expect(request.prompt).toContain('人物1姐姐走来');
});

test('没出场的单字称呼和别名只提醒，几处合成一条；出场时照常替换', () => {
  const names = [now('阿栀'), now('明'), now('陆沉'), alias('沉', '陆沉')];
  const { request, problems, notes } = story(['阿栀'], names, '阿栀走进月光。天色昏沉。', {
    time: '黎明',
    blocking: '阿栀在明处',
  });
  expect(problems).toEqual([]);
  expect(request.prompt).toContain('时间和光线：黎明。');
  expect(notes).toEqual([
    '“明”是角色“明”的称呼，但明没有出场，没有替换：这一场的时间和光线“黎明”、开场站位“阿栀在明处”。如果指的是明，请加进出场角色；如果只是普通词语，不用改',
    '“沉”是角色“陆沉”的别名，但陆沉没有出场，没有替换：镜头 1 的动作“天色昏沉。”。如果指的是陆沉，请加进出场角色；如果只是普通词语，不用改',
  ]);
  expect(story(['明'], names, '明回头').request.prompt).toContain('人物1回头');
});

test('两个字以上的名字没有出场时仍然拦下', () => {
  const { problems } = story(['阿栀'], [now('阿栀'), now('小雨')], '阿栀走进小雨里');
  expect(problems.join()).toContain('提到了没有出场的角色“小雨”');
});

test('出场的人在文字和台词里都没提到时提醒', () => {
  const names = [now('林小雨'), alias('小雨', '林小雨'), now('陆沉'), now('阿栀')];
  const cast = ['林小雨', '陆沉', '阿栀'];
  const notesOf = (changes: object, blocking = '') =>
    prepareMinimaxH3(
      segment({
        characters: cast.map(person),
        names,
        blocking,
        shots: [shot(1, { cast, action: '小雨走来', ...changes })],
      }),
    ).notes.filter((note) => !note.startsWith('参考图'));
  const forgotten = (who: string) =>
    `镜头 1 里${who}出场了，但文字和台词都没有提到，模型可能不知道要做什么。如果写的是别的称呼，可以在角色页加成别名`;
  expect(notesOf({})).toEqual([forgotten('陆沉、阿栀')]);
  expect(notesOf({}, '陆沉在右')).toEqual([forgotten('阿栀')]);
  expect(notesOf({ eyeline: '陆沉', lines: [line('阿栀', '走吧。')] })).toEqual([]);
  expect(notesOf({ lines: [line('阿栀', '陆沉，走吧。')] })).toEqual([]);
});

test('定稿里写着自己当时的称呼，后来给了别人，仍然指自己', () => {
  const base = person('老');
  const elder = {
    ...base,
    name: '林甲子',
    look: base.look && { ...base.look, characterName: '甲子', appearance: '甲子左眼有疤' },
  };
  const young = { ...person('新'), name: '甲子' };
  const { request, problems } = prepareMinimaxH3(
    segment({
      characters: [elder, young],
      names: [now('林甲子', '老'), old('甲子', '老'), now('甲子', '新')],
      shots: [shot(1, { cast: ['老', '新'], action: '甲子看着林甲子' })],
    }),
  );
  expect(problems).toEqual([]);
  expect(request.prompt).toContain('人物1左眼有疤');
  expect(request.prompt).toContain('人物2看着人物1');
});

test('英文名字是另一个词的一部分时不算，左右两边都一样', () => {
  const { request, problems } = story(['Ann'], [now('Ann')], 'Joann 和 Annie 看着 Ann');
  expect(problems).toEqual([]);
  expect(request.prompt).toContain('Joann 和 Annie 看着 人物1');
});

test('旧名里包含别人现在的称呼或别名时不猜，要求改写；包含自己的不算', () => {
  const names = [
    now('阿满'),
    old('小雨点', '阿满'),
    now('小雨'),
    now('陆沉'),
    alias('阿沉', '陆沉'),
    old('老阿沉头', '阿满'),
  ];
  const doubt = '镜头 1 的动作里分不清是“小雨点”（阿满用过的名字）还是“小雨”：小雨点头。请换个写法';
  expect(story(['小雨', '阿满'], names, '小雨点头').problems).toEqual([doubt]);
  expect(story(['小雨'], names, '小雨点头').problems).toEqual([doubt]);
  expect(story(['阿满'], names, '老阿沉头来了').problems.join()).toContain(
    '分不清是“老阿沉头”（阿满用过的名字）还是“阿沉”（陆沉的别名）',
  );

  // “林小雨”改名“小雨”，旧名里包含的是自己。
  const renamed = [now('小雨'), old('林小雨', '小雨'), now('陆沉')];
  const { request, problems } = story(['小雨', '陆沉'], renamed, '林小雨看着陆沉');
  expect(problems).toEqual([]);
  expect(request.prompt).toContain('人物1看着人物2');
  // 现在的称呼里包含别人的旧名或称呼，照旧按长的认。
  const longer = [now('小雨点'), now('小雨'), old('雨点', '小雨')];
  expect(story(['小雨点', '小雨'], longer, '小雨点回头').request.prompt).toContain('人物1回头');
});

/** 常见的镜头写法。只有真的看不出在写谁时才提醒。 */
test.each([
  ['她低头，攥紧伞柄', false],
  ['他推门进来，抖落肩上的雨水', false],
  ['两人对望，谁也不说话', false],
  ['众人鼓掌', false],
  ['大家一起举杯', false],
  ['他们沿着铁轨慢慢往前走', false],
  ['三个人围着火堆坐下', false],
  ['双方隔着长桌对峙', false],
  // 登记的是“林小雨”，没有加别名。
  ['小雨撑伞走来', true],
  ['站台上的灯忽明忽暗', true],
  // 这些字不是在指人。
  ['小雨抱着吉他走来', true],
  ['小雨看着其他方向', true],
])('出场的人没写名字，只在也没有用“她”“众人”之类的词指代时提醒：%s', (action, reminded) => {
  const cast = ['林小雨', '陆沉'];
  const { notes } = story(
    cast,
    cast.map((name) => now(name)),
    action,
  );
  expect(notes.some((note) => note.includes('出场了，但文字和台词都没有提到'))).toBe(reminded);
});

test('指代可以写在站位或别的画面字段里；写在台词里、或“第三人称”不算', () => {
  const cast = ['林小雨', '陆沉'];
  const names = cast.map((name) => now(name));
  const reminded = (changes: object, blocking = '') =>
    story(cast, names, '', {
      blocking,
      shots: [shot(1, { cast, action: '起风了', ...changes })],
    }).notes.some((note) => note.includes('出场了，但文字和台词都没有提到'));
  expect(reminded({})).toBe(true);
  expect(reminded({}, '两人并肩站着')).toBe(false);
  expect(reminded({ composition: '他在画面左侧' })).toBe(false);
  expect(reminded({ cameraPosition: '第三人称视角' })).toBe(true);
  expect(reminded({ lines: [line('陆沉', '她走了。')] })).toBe(true);
});
