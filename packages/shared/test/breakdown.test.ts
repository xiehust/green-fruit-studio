import {
  applyOperations,
  type BreakdownContent,
  type BreakdownIssue,
  type BreakdownOperation,
  checkBreakdown,
  groupSegments,
  type KnownSettings,
  linesOf,
  lineText,
  neededMs,
  OperationError,
  shotsOf,
  summarizeCharacters,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { breakDown, check, LIMITS } from '../../../test/support/breakdowns.ts';

const TEXT = [
  '1-1　旧站台　夜　外',
  '阿栀撑着透明伞，站在黄线后面。',
  '陆沉：这么晚，还有车吗？',
  '小栀低下头。',
  '阿栀（心声）：原来他都记得。',
  '1-2　末班车厢　夜　内',
  '阿栀：那天我没有上车，是因为医院打来电话。',
];
const start = () => breakDown(TEXT);
type Started = Awaited<ReturnType<typeof start>>;

/** 每个镜头写成一行，方便看。 */
const show = ({ source }: Started, content: BreakdownContent) =>
  content.scenes.map((scene) => [
    scene.location,
    ...scene.shots.map(
      (shot) =>
        `${shot.paragraphs.join('+')}｜${shot.lines.map((line) => lineText(source, line)).join('/')}`,
    ),
  ]);
const edit = (started: Started, ...operations: BreakdownOperation[]) =>
  applyOperations(started.source, started.content, operations);
const shotAt = ({ content }: Started, index: number) => shotsOf(content)[index]?.id ?? '';
const lineAt = ({ content }: Started, index: number) => linesOf(content)[index]?.id ?? '';
const characterOf = (content: BreakdownContent, name: string) => {
  const found = content.characters.find((character) => character.name === name);
  if (!found) throw new Error(`没有${name}`);
  return found;
};
const codes = (issues: BreakdownIssue[]) => issues.map((issue) => issue.code);

/** 按标签点一个处理办法。 */
function choose(started: Started, issue: BreakdownIssue | undefined, label: string) {
  const option = issue?.options.find((one) => one.label === label);
  if (!option || !('operations' in option)) throw new Error(`没有“${label}”`);
  return edit(started, ...option.operations);
}

test('拆好时的样子', async () => {
  const started = await start();
  expect(show(started, started.content)).toEqual([
    ['旧站台', '2+3｜这么晚，还有车吗？', '4+5｜原来他都记得。'],
    ['末班车厢', '7｜那天我没有上车，是因为医院打来电话。'],
  ]);
  expect(summarizeCharacters(started.content)).toMatchObject([
    { name: '陆沉', shots: 1, lines: 1, offscreenLines: 0 },
    { name: '阿栀', shots: 2, lines: 1, offscreenLines: 1 },
  ]);
});

test('“小栀”是不是阿栀：可以记成别名，也可以是另一个人', async () => {
  const started = await start();
  const issue = check(started.source, started.content).find((one) => one.code === 'maybe_alias');
  expect(issue).toMatchObject({ title: '“小栀”是不是阿栀？', paragraphs: [4], blocking: false });
  const merged = choose(started, issue, '是，记成别名');
  expect(characterOf(merged, '阿栀').aliases).toEqual([{ name: '小栀', confirmed: true }]);
  const separate = choose(started, issue, '不是，是另一个人');
  expect(separate.characters.map(({ name }) => name)).toEqual(['陆沉', '阿栀', '小栀']);
});

test('模型说是同一个人、主人还没有确认的别名：确认，或者分成两个人', async () => {
  const started = await breakDown(['阿栀低下头。', '小栀：我不走。', '阿栀：走吧。']);
  const [from, into] = [
    characterOf(started.content, '小栀').id,
    characterOf(started.content, '阿栀').id,
  ];
  const content = edit(started, { type: 'merge_characters', from, into });
  for (const alias of characterOf(content, '阿栀').aliases) alias.confirmed = false;
  const asked = { ...started, content };
  const issue = check(asked.source, content).find((one) => one.code === 'alias_unconfirmed');
  expect(issue).toMatchObject({ title: '“小栀”是不是阿栀？', paragraphs: [2], blocking: false });
  const same = choose(asked, issue, '是，记成别名');
  expect(characterOf(same, '阿栀').aliases).toEqual([{ name: '小栀', confirmed: true }]);
  const other = choose(asked, issue, '不是，是另一个人');
  expect(linesOf(other).map((line) => line.characterId)).toEqual([
    characterOf(other, '小栀').id,
    into,
  ]);
});

test('合并两个角色：台词和出场都归到一个人，称呼记成别名；还能再分开', async () => {
  const started = await breakDown(['小栀：你好。', '陆沉：你好。', '阿栀低下头。', '阿栀：走吧。']);
  const { source, content } = started;
  const [from, into] = [characterOf(content, '小栀').id, characterOf(content, '阿栀').id];
  const merged = edit(started, { type: 'merge_characters', from, into });
  expect(merged.characters.map(({ name }) => name)).toEqual(['陆沉', '阿栀']);
  expect(linesOf(merged).map((line) => line.characterId)).toEqual([
    into,
    characterOf(content, '陆沉').id,
    into,
  ]);
  const separated = applyOperations(source, merged, [
    { type: 'separate_alias', characterId: into, alias: '小栀' },
  ]);
  const other = characterOf(separated, '小栀').id;
  expect(linesOf(separated).map((line) => line.characterId)).toEqual([
    other,
    characterOf(content, '陆沉').id,
    into,
  ]);
  expect(shotsOf(separated)[0]?.cast).toContain(other);
  expect(shotsOf(separated)[0]?.cast).not.toContain(into);
});

test('没有镜头的原文：放进某个镜头、单独一个镜头，或者标成不要', async () => {
  const started = await start();
  const removed = {
    ...started,
    content: edit(started, { type: 'remove_shot', shotId: shotAt(started, 1) }),
  };
  const [issue] = check(removed.source, removed.content);
  expect(issue).toMatchObject({
    code: 'uncovered',
    title: '有 2 段原文没有镜头',
    detail: '第 4–5 段：“小栀低下头。阿栀（心声）：原来他都记得。”，里面有台词',
    paragraphs: [4, 5],
  });
  expect(issue?.options.map(({ label }) => label)).toEqual([
    '加进镜头 1',
    '单独做一个镜头',
    '这几段都不要',
  ]);
  expect(show(started, choose(removed, issue, '加进镜头 1'))[0]).toEqual([
    '旧站台',
    '2+3+4+5｜这么晚，还有车吗？/原来他都记得。',
  ]);
  const added = choose(removed, issue, '单独做一个镜头');
  expect(show(started, added)).toEqual(show(started, started.content));
  // 里面的台词一起回来，说话的人和画外音也对。
  expect(linesOf(added)[1]).toMatchObject({
    characterId: characterOf(added, '阿栀').id,
    offscreen: true,
    tone: '心声',
  });
  const skipped = choose(removed, issue, '这几段都不要');
  expect(skipped.skipped).toEqual([4, 5]);
  expect(codes(check(started.source, skipped))).not.toContain('uncovered');
});

test('台词念不完：延长，或者在标点处拆成两个镜头，合起来还是原来那句', async () => {
  const started = await start();
  const shot = shotsOf(started.content)[2];
  if (!shot) throw new Error('没有镜头');
  const short = edit(started, {
    type: 'edit_shot',
    shotId: shot.id,
    changes: { durationMs: 3000 },
  });
  const issue = check(started.source, short).find((one) => one.code === 'speech_too_long');
  expect(neededMs(started.source, shot)).toBe(4500);
  expect(issue).toMatchObject({
    title: '镜头 3 的台词念不完',
    detail: '大约要 4.5 秒，镜头只有 3 秒',
  });
  const now = { ...started, content: short };
  expect(shotsOf(choose(now, issue, '延长到 5 秒'))[2]?.durationMs).toBe(5000);
  expect(show(started, choose(now, issue, '拆成两个镜头'))[1]).toEqual([
    '末班车厢',
    '7｜那天我没有上车，',
    '7｜是因为医院打来电话。',
  ]);
});

test('镜头：拆开、合并、移动；场：拆开、合并', async () => {
  const started = await start();
  const split = edit(started, {
    type: 'split_shot',
    shotId: shotAt(started, 0),
    paragraph: 3,
    at: 0,
  });
  expect(show(started, split)[0]).toEqual([
    '旧站台',
    '2｜',
    '3｜这么晚，还有车吗？',
    '4+5｜原来他都记得。',
  ]);
  const merged = applyOperations(started.source, split, [
    { type: 'merge_shot', shotId: shotAt(started, 0) },
  ]);
  expect(show(started, merged)).toEqual(show(started, started.content));

  const moved = edit(started, {
    type: 'move_shot',
    shotId: shotAt(started, 2),
    sceneId: started.content.scenes[0]?.id ?? '',
    after: null,
  });
  const order = check(started.source, moved).find((one) => one.code === 'line_order');
  expect(order?.title).toBe('镜头 2 的台词，先后和原文不同');
  expect(codes(check(started.source, moved))).toContain('empty_scene');

  const scenes = edit(started, { type: 'split_scene', shotId: shotAt(started, 1) });
  expect(scenes.scenes.map((scene) => scene.location)).toEqual(['旧站台', '旧站台', '末班车厢']);
  const joined = applyOperations(started.source, scenes, [
    { type: 'merge_scene', sceneId: scenes.scenes[0]?.id ?? '' },
  ]);
  expect(show(started, joined)).toEqual(show(started, started.content));
});

test('做不了的操作说明原因，几个操作一起提交时全部不做', async () => {
  const started = await start();
  const before = structuredClone(started.content);
  const overlap: BreakdownOperation = {
    type: 'add_line',
    shotId: shotAt(started, 0),
    paragraph: 3,
    start: 3,
    end: 6,
    characterId: null,
  };
  expect(() => edit(started, { type: 'edit_title', title: '新标题' }, overlap)).toThrow(
    new OperationError('这几个字已经是别的台词了'),
  );
  expect(() => edit(started, { type: 'merge_shot', shotId: shotAt(started, 2) })).toThrow(
    '这一场里后面没有别的镜头了',
  );
  expect(() => edit(started, { type: 'remove_line', lineId: 'line999' })).toThrow(
    '这句台词已经不在了，请刷新',
  );
  expect(() => edit(started, { type: 'add_character', name: '陆沉' })).toThrow(
    /“陆沉”已经是别的角色的称呼或别名了/,
  );
  expect(started.content).toEqual(before);
});

test('改称呼时，动作里的名字一起改，长的名字不会被拆开', async () => {
  const started = await breakDown(['小雨点和小雨站在一起。', '小雨：走。', '小雨点：好。']);
  const id = characterOf(started.content, '小雨').id;
  const renamed = edit(started, { type: 'rename_character', characterId: id, name: '林小雨' });
  expect(shotsOf(renamed)[0]?.action).toBe('小雨点和林小雨站在一起。');
  expect(codes(check(started.source, renamed))).not.toContain('name_not_in_script');
});

test('标成不用处理的不再列出，必须处理的不能跳过', async () => {
  const started = await start();
  const edited = edit(
    started,
    { type: 'edit_line', lineId: lineAt(started, 0), changes: { characterId: null } },
    { type: 'dismiss', key: `no_speaker:${lineAt(started, 0)}` },
  );
  expect(check(started.source, edited)[0]).toMatchObject({
    code: 'no_speaker',
    blocking: true,
    options: [{ label: '是陆沉' }, { label: '是阿栀' }, { label: '选别的角色' }],
  });
});

// ---- 和作品里已有的对上 ----

const known = (changes: Partial<KnownSettings['characters'][number]> = {}): KnownSettings => ({
  characters: [
    {
      id: 'known-1',
      name: '阿栀',
      aliases: ['小栀'],
      disabled: false,
      looks: [
        { id: 'look-1', name: '校服', disabled: false },
        { id: 'look-2', name: '便装', disabled: false },
      ],
      ...changes,
    },
  ],
  locations: [{ id: 'place-1', name: '旧站台', disabled: false }],
});
const checkWith = ({ source, content }: Started, settings: KnownSettings) =>
  checkBreakdown({ source, content, known: settings, limits: LIMITS });

test('和已有角色同名：按同一个人处理，列出来让主人决定；有几个造型时选一个', async () => {
  const started = await start();
  const issues = checkWith(started, known());
  const same = issues.find((one) => one.code === 'known_character');
  expect(same).toMatchObject({ title: '作品里已经有“阿栀”', blocking: false });
  expect(same?.options.map(({ label }) => label)).toEqual(['是同一个人', '改称呼']);
  const look = issues.find((one) => one.code === 'choose_look');
  expect(look?.detail).toBe('有 2 个造型。不处理的话，用“校服”');
  expect(look?.options.map(({ label }) => label)).toEqual(['校服', '便装']);
});

test('用的是已有角色的别名，也算同一个人', async () => {
  const started = await start();
  const issue = checkWith(started, known({ name: '林栀', aliases: ['阿栀'] })).find(
    (one) => one.code === 'known_character',
  );
  expect(issue?.title).toBe('“阿栀”就是作品里的林栀');
});

test('已有的角色或地点停用了、一个人对上两个角色：不解决就不能确认', async () => {
  const started = await start();
  const disabled = checkWith(started, {
    ...known({ disabled: true }),
    locations: [{ id: 'place-1', name: '旧站台', disabled: true }],
  });
  expect(disabled.filter((one) => one.blocking).map((one) => one.code)).toEqual([
    'character_disabled',
    'location_disabled',
  ]);
  const alias = edit(started, {
    type: 'add_alias',
    characterId: characterOf(started.content, '阿栀').id,
    alias: '小栀',
  });
  const [first] = known({ aliases: [] }).characters;
  if (!first) throw new Error('没有角色');
  const both = checkWith(
    { ...started, content: alias },
    { characters: [first, { ...first, id: 'known-2', name: '小栀' }], locations: [] },
  );
  expect(both[0]).toMatchObject({ code: 'known_conflict', blocking: true });
});

test('疑似同一个人的称呼', async () => {
  const titles = async (...names: string[]) => {
    const { source, content } = await breakDown(names.map((name) => `${name}：你好。`));
    return check(source, content)
      .filter((one) => one.code === 'maybe_same_person')
      .map((one) => one.title);
  };
  expect(await titles('林小雨', '小雨')).toEqual(['“小雨”是不是林小雨？']);
  expect(await titles('阿栀', '小栀')).toHaveLength(1);
  expect(await titles('林栀', '小栀')).toHaveLength(1);
  expect(await titles('陆沉', '陆沉父亲')).toEqual([]);
  expect(await titles('陆沉', '顾言')).toEqual([]);
});

// ---- 生成段 ----

test.each([
  [
    [5, 5, 5],
    [1, 1, 1],
  ],
  [
    [5, 3, 5],
    [1, 2],
  ],
  [[5, 3], [2]],
  [
    [2, 2, 2, 2],
    [2, 2],
  ],
  [[3], [1]],
  [
    [14, 2],
    [1, 1],
  ],
  [
    [3, 14, 5],
    [1, 1, 1],
  ],
  [
    [2, 2, 14],
    [2, 1],
  ],
])('镜头 %j 秒分成生成段 %j', async (lengths, groups) => {
  const { content } = await breakDown(['雨。']);
  const [shot] = shotsOf(content);
  if (!shot) throw new Error('没有镜头');
  const shots = lengths.map((length, index) => ({
    ...shot,
    id: `shot${index}`,
    durationMs: length * 1000,
  }));
  const result = groupSegments(shots, LIMITS);
  expect(result.map((group) => group.length)).toEqual(groups);
  expect(result.flat()).toEqual(shots);
});
