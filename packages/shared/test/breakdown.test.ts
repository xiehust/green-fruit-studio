import { readAnswer } from '@green-fruit/models';
import {
  ALIASES_MAX,
  applyOperations,
  type BreakdownContent,
  type BreakdownIssue,
  type BreakdownOperation,
  checkBreakdown,
  estimateSpeechMs,
  findSplit,
  groupSegments,
  type KnownSettings,
  linesOf,
  lineText,
  neededMs,
  OperationError,
  readSource,
  shotsOf,
  summarizeCharacters,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { breakDown, check, LIMITS, RANDOM_EPISODES } from '../../../test/support/breakdowns.ts';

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
    { name: '陆沉', shots: 1, lines: 1, innerLines: 0, offscreenLines: 0 },
    { name: '阿栀', shots: 2, lines: 1, innerLines: 1, offscreenLines: 0 },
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
  expect(issue).toMatchObject({ title: '“小栀”是不是阿栀？', paragraphs: [2], blocking: true });
  expect(issue?.detail).toContain('两个称呼都单独出现过，请先确认');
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
    detail: '第 4–5 段：“小栀低下头。阿栀（心声）：原来他都记得。”',
    paragraphs: [4, 5],
    words: ['小栀低下头。', '阿栀（心声）：原来他都记得。'],
  });
  expect(issue?.options.map(({ label }) => label)).toEqual([
    '放进镜头 1',
    '单独做一个镜头',
    '这几段都不要',
  ]);
  expect(show(started, choose(removed, issue, '放进镜头 1'))[0]).toEqual([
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

test('和已有角色同名：按同一个人处理，列出来让主人决定；写明先用哪个造型', async () => {
  const started = await start();
  const issues = checkWith(started, known());
  const same = issues.find((one) => one.code === 'known_character');
  expect(same).toMatchObject({ title: '作品里已经有“阿栀”', blocking: false });
  expect(same?.options.map(({ label }) => label)).toEqual(['是同一个人', '改阿栀']);
  expect(same?.detail).toContain('有几个造型的：阿栀用“校服”');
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

test('已有的角色加上新的叫法之后，别名超过上限：不解决就不能确认', async () => {
  const started = await start();
  const aliases = Array.from({ length: ALIASES_MAX }, (_, index) => `别名${index}`);
  const content = edit(started, {
    type: 'add_alias',
    characterId: characterOf(started.content, '阿栀').id,
    alias: '小栀',
  });
  const issue = checkWith({ ...started, content }, known({ aliases })).find(
    (one) => one.code === 'too_many_aliases',
  );
  expect(issue).toMatchObject({ title: '阿栀的别名太多', blocking: true });
});

test('当作叙述放进镜头、又加成台词的，动作里不再留着那句话', () => {
  const started = arrange(
    ['雨。', '林晚看着陆沉：别等我了。'],
    [{ location: '站台', shots: [{ of: [1], action: '雨。' }] }],
    [{ name: '林晚', aliases: [] }],
  );
  const [shot] = shotsOf(started.content);
  const placed = edit(started, {
    type: 'place_paragraphs',
    paragraphs: [2],
    shotId: shot?.id ?? '',
  });
  expect(shotsOf(placed)[0]?.action).toContain('别等我了');
  const issue = check(started.source, placed).find((one) => one.code === 'possible_line');
  const added = choose({ ...started, content: placed }, issue, '是，加进镜头 1');
  expect(shotsOf(added)[0]?.action).not.toContain('别等我了');
  expect(shotsOf(added)[0]?.action).toContain('雨。');
});

test('加成台词时，冒号前面的动作留着，也不留下多余的分号', () => {
  for (const [text, before, action] of [
    ['林晚把信撕了，说：“我不信。”她转身就走。', '', '林晚把信撕了，说她转身就走。'],
    ['林晚看着陆沉：别等我了。', '下雨', '下雨；林晚看着陆沉'],
    ['林晚：别等我了。', '下雨', '下雨'],
  ] as const) {
    const source = readSource([text]);
    // 当作叙述，整段写在动作里。
    const shots = [{ paragraphs: [1], action: before ? `${before}；${text}` : text }];
    const { content: plain } = readAnswer(source, '', {
      characters: [{ name: '林晚', aliases: [] }],
      scenes: [{ location: '站台', shots }],
    });
    const started = { source, content: plain, problems: [] };
    const issue = check(started.source, plain).find((one) => one.code === 'possible_line');
    const added = choose(started, issue, '是，加进镜头 1');
    expect(shotsOf(added)[0]?.action).toBe(action);
  }
});

/** 一个镜头对应后面全部段落，动作照给的写；每一段里冒号后面的都是林晚的台词。 */
function oneShot(paragraphs: string[], action: string) {
  const source = readSource(['1-1 屋里 夜 内', ...paragraphs]);
  const lines = paragraphs.flatMap((text, index) =>
    text.includes('：') ? [{ paragraph: index + 2, quote: null, speaker: '林晚' }] : [],
  );
  const { content } = readAnswer(source, '', {
    characters: [
      { name: '林晚', aliases: [] },
      { name: '陆沉', aliases: [] },
    ],
    scenes: [
      {
        location: '屋里',
        shots: [{ paragraphs: paragraphs.map((_, index) => index + 2), action, lines }],
      },
    ],
    withoutShot: [{ paragraph: 1, why: 'heading' }],
  });
  const shotId = shotsOf(content)[0]?.id ?? '';
  return {
    source,
    content,
    shotId,
    takeOut: (paragraph: number): BreakdownOperation => ({
      type: 'unplace_paragraph',
      paragraph,
      shotId,
    }),
    skip: (paragraph: number): BreakdownOperation => ({
      type: 'skip_paragraphs',
      paragraphs: [paragraph],
      skipped: true,
    }),
    split: (paragraph: number, at = 0): BreakdownOperation => ({
      type: 'split_shot',
      shotId,
      paragraph,
      at,
    }),
    rewrite: (text: string): BreakdownOperation => ({
      type: 'edit_shot',
      shotId,
      changes: { action: text },
    }),
    /** 做完之后各个镜头的动作，和提醒要看的是哪几段。 */
    after: (...operations: BreakdownOperation[]) => {
      const next = applyOperations(source, content, operations);
      const asked = check(source, next).filter((one) => one.code === 'left_in_action');
      return [
        shotsOf(next).map((shot) => shot.action),
        asked.flatMap((one) => one.paragraphs),
      ] as const;
    },
  };
}

test('拿出来、不要、拆开之后，动作里照抄的那一段也去掉，不影响别的；放回去又有了', () => {
  const both = oneShot(['雨越下越大。', '林晚：走吧。', '灯灭了。'], '雨越下越大。灯灭了。');
  expect(both.after(both.takeOut(2))).toEqual([['灯灭了。'], []]);
  expect(both.after(both.takeOut(2), both.takeOut(4))).toEqual([['林晚说话'], []]);
  expect(both.after(both.split(4))).toEqual([['雨越下越大。', '灯灭了。'], []]);
  const back: BreakdownOperation = {
    type: 'place_paragraphs',
    paragraphs: [2],
    shotId: both.shotId,
  };
  expect(both.after(both.takeOut(2), back)).toEqual([['灯灭了。雨越下越大。'], []]);

  const joined = oneShot(['林晚推门', '风起', '雨停'], '林晚推门；风起；雨停');
  expect(joined.after(joined.skip(3))).toEqual([['林晚推门；雨停'], []]);
  expect(joined.after(joined.skip(4))).toEqual([['林晚推门；风起'], []]);
  expect(joined.after(joined.skip(2))).toEqual([['风起；雨停'], []]);

  const middle = oneShot(['林晚推门，陆沉起身。'], '林晚推门，陆沉起身。');
  expect(middle.after(middle.split(2, 5))).toEqual([['林晚推门，', '陆沉起身。'], []]);
});

test('两段写得一样：只去掉一份；动作里只有一份时，留给还在的那段', () => {
  const two = oneShot(['雨。', '雨。', '林晚推门。'], '雨。雨。林晚推门。');
  expect(two.after(two.takeOut(3))).toEqual([['雨。林晚推门。'], []]);
  const one = oneShot(['雨。', '雨。', '林晚推门。'], '雨。林晚推门。');
  expect(one.after(one.takeOut(3))).toEqual([['雨。林晚推门。'], []]);
  expect(one.after(one.takeOut(3), one.takeOut(2))).toEqual([['林晚推门。'], []]);
});

test('别的句子里碰巧有这几个字：一个字都不删，提醒主人看一下', () => {
  for (const [paragraphs, action] of [
    [['林晚推门。', '雨。'], '林晚推门，窗外下着大雨。她没有回头。'],
    [['林晚推门。', '沉默。'], '林晚推门，看见陆沉坐着，两人沉默。'],
    [['林晚站在门口。', '她哭了。'], '林晚站在门口，没人知道她哭了。'],
    [['两人进屋。', '林晚看着陆沉：你走。'], '林晚看着陆沉，眼眶发红'],
    [['两人进屋。', '林晚看着陆沉：你走。'], '两人进屋，林晚看着陆沉，眼眶发红'],
    [['两人进屋。', '她喊“快跑。”'], '两人进屋。她喊“快跑。”了一声'],
    [['两人进屋。', '她喊。'], '“快跑。”她喊。'],
    [['两人进屋。', '林晚看着窗外……'], '林晚看着窗外……然后转身。'],
    [['两人进屋。', '走了。'], '她……走了。'],
  ] as const) {
    const { after, takeOut, skip, split } = oneShot([...paragraphs], action);
    expect(after(takeOut(3))).toEqual([[action], [3]]);
    expect(after(skip(3))).toEqual([[action], [3]]);
    const [[first], asked] = after(split(3));
    expect([first, asked]).toEqual([action, [3]]);
  }
});

test('标台词时，还没有问清楚的字先留在动作里：答不用念，动作还是完整的；答有人念，才去掉', () => {
  const text = '林晚推门说走吧。';
  const { source, content, shotId } = oneShot([text, '雨。'], `${text}雨。`);
  const line: BreakdownOperation = {
    type: 'add_line',
    shotId,
    paragraph: 2,
    start: text.indexOf('走吧'),
    end: text.indexOf('。'),
    characterId: null,
  };
  const added = applyOperations(source, content, [line]);
  const actionOf = (one: BreakdownContent) => shotsOf(one)[0]?.action;
  expect(actionOf(added)).toBe('林晚推门说。雨。');
  const asked = check(source, added).find((one) => one.code === 'missing_line');
  expect(asked?.words).toEqual(['林晚推门说']);
  const [spoken, silent] = asked?.options ?? [];
  if (!spoken || !silent || !('operations' in spoken) || !('operations' in silent)) {
    throw new Error('没有两种办法');
  }
  expect(silent.label).toBe('对，不用念');
  expect(actionOf(applyOperations(source, added, silent.operations))).toBe('林晚推门说。雨。');
  expect(actionOf(applyOperations(source, added, spoken.operations))).toBe('雨。');
});

test('台词带走了句号时，剩下的动作和后面一句隔开；只剩称呼时不留下', () => {
  const spoken = '林晚推门，低声说走吧。';
  const first = oneShot([spoken, '雨。'], `${spoken}雨。`);
  const lineOf = (text: string, shotId: string): BreakdownOperation => {
    const start = text.indexOf('走吧。');
    return { type: 'add_line', shotId, paragraph: 2, start, end: start + 3, characterId: null };
  };
  expect(first.after(lineOf(spoken, first.shotId))).toEqual([['林晚推门，低声说；雨。'], []]);

  // 用一段空白代替冒号的，放进镜头时当作叙述写了进去。
  const spaced = '陆沉　　走吧。';
  const { shotId, after, takeOut } = oneShot([spaced, '雨。'], '雨。');
  const place: BreakdownOperation = { type: 'place_paragraphs', paragraphs: [2], shotId };
  expect(after(takeOut(2), place)).toEqual([[`雨。${spaced}`], []]);
  expect(after(takeOut(2), place, lineOf(spaced, shotId))).toEqual([['雨。'], []]);
});

test('动作里还写着台词、又没有去掉的，提醒主人看；放在两个镜头里、写了两份的也提醒', () => {
  const text = '林晚推门说走吧。';
  const own = oneShot([text], '林晚推门。');
  const line: BreakdownOperation = {
    type: 'add_line',
    shotId: own.shotId,
    paragraph: 2,
    start: 5,
    end: 7,
    characterId: null,
  };
  expect(own.after(own.rewrite('她喊着走吧，出了门'), line)).toEqual([['她喊着走吧，出了门'], [2]]);
  const titles = check(
    own.source,
    applyOperations(own.source, own.content, [own.rewrite('她喊着走吧，出了门'), line]),
  ).map((one) => `${one.title}${one.detail}`);
  expect(titles.join()).toContain('可能还写着台词');
  expect(titles.join()).toContain('“走吧”');
  // 没有写着台词的，不提醒。
  expect(own.after(own.rewrite('她出了门'), line)).toEqual([['她出了门'], []]);

  const twice = oneShot(['雨下大了。', '灯灭了。'], '雨下大了。灯灭了。雨下大了。');
  expect(twice.after(twice.takeOut(2))).toEqual([['灯灭了。雨下大了。'], [2]]);

  // 从中间拆给两个镜头，再整段不要：两边都只写着一部分。
  const both = oneShot(['林晚推门进来，陆沉站起身来。'], '林晚推门进来，陆沉站起身来。');
  const [actions, asked] = both.after(both.split(2, 7), both.skip(2));
  expect(actions).toEqual(['林晚推门进来，', '陆沉站起身来。']);
  expect(asked).toEqual([2, 2]);
  // 整段放在两个镜头里的，都能去掉。
  const { source, content, shotId } = oneShot(['林晚推门说：“走吧。”', '灯灭了。'], '林晚推门说');
  const [scene] = content.scenes;
  const copied = applyOperations(source, content, [
    { type: 'add_shot', sceneId: scene?.id ?? '', after: shotId, paragraphs: [2] },
  ]);
  const skipped = applyOperations(source, copied, [both.skip(2)]);
  expect(shotsOf(copied).map((shot) => shot.action)).toEqual(['林晚推门说', '林晚推门说']);
  expect(shotsOf(skipped).map((shot) => shot.action.includes('推门'))).toEqual([false, false]);
});

test('一段从中间拆两次，每个镜头只写自己的那一部分', () => {
  const { source, content, split } = oneShot(
    ['林晚推门，陆沉起身，苏晚回头。', '灯灭了。'],
    '林晚推门，陆沉起身，苏晚回头。灯灭了。',
  );
  const once = applyOperations(source, content, [split(2, 5)]);
  const second = shotsOf(once)[1]?.id ?? '';
  const twice = applyOperations(source, once, [
    { type: 'split_shot', shotId: second, paragraph: 2, at: 10 },
  ]);
  expect(shotsOf(twice).map((shot) => shot.action)).toEqual([
    '林晚推门，',
    '陆沉起身，',
    '苏晚回头。灯灭了。',
  ]);
  expect(check(source, twice).filter((one) => one.code === 'left_in_action')).toEqual([]);
});

test('去掉中间一句之后，不留下“。；”；只剩一个称呼的不问', () => {
  const middle = oneShot(['风停了。', '雨停了。', '灯灭了'], '风停了。雨停了。；灯灭了');
  expect(middle.after(middle.takeOut(3))).toEqual([['风停了。灯灭了'], []]);
  const named = oneShot(['陆沉　　去南边挣大钱。', '灯灭了。'], '陆沉站在灯下。');
  const line: BreakdownOperation = {
    type: 'add_line',
    shotId: named.shotId,
    paragraph: 2,
    start: 4,
    end: 11,
    characterId: null,
  };
  expect(named.after(line, named.takeOut(2))).toEqual([['陆沉站在灯下。'], []]);
});

test('选了说话的人，冒号前面又不是以他的称呼开头：前面的字留在动作里，提醒主人看', () => {
  for (const [text, words, kept, asked] of [
    ['门外传来敲门声，有人喊：开门！', '开门！', '门外传来敲门声，有人喊', [1]],
    ['他把信拍在桌上：你自己看。', '你自己看。', '他把信拍在桌上', [1]],
    ['陆沉把信拍在桌上：你自己看。', '你自己看。', '陆沉把信拍在桌上', []],
    ['陆沉：你自己看。', '你自己看。', '', []],
  ] as const) {
    const source = readSource([text, '灯灭了。']);
    const { content } = readAnswer(source, '', {
      characters: [{ name: '陆沉', aliases: [] }],
      scenes: [{ location: '屋里', shots: [{ paragraphs: [1, 2], action: `${text}灯灭了。` }] }],
    });
    const shotId = shotsOf(content)[0]?.id ?? '';
    const characterId = content.characters[0]?.id ?? '';
    const start = text.indexOf(words);
    const end = start + words.length;
    const added = applyOperations(source, content, [
      { type: 'add_line', shotId, paragraph: 1, start, end, characterId },
    ]);
    expect(shotsOf(added)[0]?.action).toBe(kept ? `${kept}；灯灭了。` : '灯灭了。');
    const issues = check(source, added).filter((one) => one.code === 'left_in_action');
    expect([text, issues.flatMap((one) => one.paragraphs)]).toEqual([text, [...asked]]);
    if (asked.length > 0) expect(issues[0]?.detail).toContain('台词前面的“');
  }
});

test('标错台词再取消：去掉的字回到动作里；台词也写进动作的，拿走那一段时提醒', () => {
  const text = '林晚推门说走吧。';
  const { source, content, shotId } = oneShot([text, '雨。'], `${text}雨。`);
  const added = applyOperations(source, content, [
    { type: 'add_line', shotId, paragraph: 2, start: 5, end: 7, characterId: null },
  ]);
  const [line] = linesOf(added);
  const removed = applyOperations(source, added, [{ type: 'remove_line', lineId: line?.id ?? '' }]);
  expect(shotsOf(removed)[0]?.action).toBe(`${text}雨。`);

  const written = oneShot(['林晚：快跟我走吧！', '雨。'], '林晚喊着快跟我走吧！雨。');
  expect(written.after(written.takeOut(2))).toEqual([['林晚喊着快跟我走吧！雨。'], [2]]);
});

test('主人改写过的动作，一个字都不去掉；改写、放回去或者说不用改，提醒就没有了', () => {
  const own = '雨越下越大。灯灭了。';
  const { source, content, shotId, after, takeOut, split, rewrite } = oneShot(
    ['雨越下越大。', '灯灭了。'],
    '雨很大，灯灭了。',
  );
  expect(after(rewrite(own), takeOut(3))).toEqual([[own], [3]]);
  expect(after(rewrite(own), split(3))).toEqual([[own, '灯灭了。'], [3]]);
  // 合并之后，两边只要有一边是主人写的，也不动。
  expect(after(rewrite(own), split(3), { type: 'merge_shot', shotId }, takeOut(3))).toEqual([
    ['雨越下越大。灯灭了。灯灭了。'],
    [3],
  ]);

  expect(after(rewrite(own), takeOut(3), rewrite('雨越下越大。'))).toEqual([['雨越下越大。'], []]);
  const back: BreakdownOperation = { type: 'place_paragraphs', paragraphs: [3], shotId };
  expect(after(rewrite(own), takeOut(3), back)).toEqual([[own], []]);
  const asked = check(source, applyOperations(source, content, [rewrite(own), takeOut(3)]));
  const option = asked
    .find((one) => one.code === 'left_in_action')
    ?.options.find((one) => one.label === '不用改');
  if (!option || !('operations' in option)) throw new Error('没有“不用改”');
  expect(after(rewrite(own), takeOut(3), ...option.operations)).toEqual([[own], []]);
});

test('漏了一场的第一段时，单独做的镜头放在后一场的开头，标题不标准也一样', () => {
  for (const heading of ['1-2 走廊 夜 内', '第二场 走廊']) {
    const source = readSource(['1-1 站台 夜 外', '雨。', heading, '风。', '雪。']);
    const { content } = readAnswer(source, '', {
      scenes: [
        { location: '站台', shots: [{ paragraphs: [2], action: '下雨' }] },
        { location: '走廊', shots: [{ paragraphs: [5], action: '下雪' }] },
      ],
      withoutShot: [
        { paragraph: 1, why: 'heading' },
        { paragraph: 3, why: 'heading' },
      ],
    });
    const started = { source, content, problems: [] };
    const issue = check(source, content).find((one) => one.code === 'uncovered');
    expect(issue?.options[0]?.label).toBe('放进镜头 2');
    const added = choose(started, issue, '单独做一个镜头');
    expect(added.scenes.map(({ shots }) => shots.map((shot) => shot.paragraphs))).toEqual([
      [[2]],
      [[4], [5]],
    ]);
  }
});

test('单独做一个镜头：前面的镜头还对应更后面的段落时，先后也不会错', () => {
  const started = arrange(
    ['风。', '雨。', '雪。', '云。'],
    [{ location: '站台', shots: [{ of: [1, 4] }, { of: [2] }] }],
  );
  const issue = check(started.source, started.content).find((one) => one.code === 'uncovered');
  const added = choose(started, issue, '单独做一个镜头');
  expect(shotsOf(added).map((shot) => shot.paragraphs)).toEqual([[1, 4], [2], [3]]);
  expect(codes(check(started.source, added))).not.toContain('shot_order');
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

// ---- 评审里发现过的问题 ----

/** 用给定的镜头安排拆好，说话的人就是冒号前面的。 */
function arrange(
  paragraphs: string[],
  scenes: { location: string; shots: { of: number[]; action?: string; cast?: string[] }[] }[],
  characters: { name: string; aliases: string[] }[] = [],
) {
  const source = readSource(paragraphs);
  const { content, problems } = readAnswer(source, '', {
    characters,
    props: [],
    scenes: scenes.map(({ location, shots }) => ({
      location,
      time: '',
      setting: null,
      shots: shots.map(({ of, action = '动作', cast = [] }) => ({
        paragraphs: of,
        size: 'medium',
        camera: 'static',
        action,
        cast,
        lines: of
          .filter((number) => source.paragraphs[number - 1]?.includes('：'))
          .map((paragraph) => ({
            paragraph,
            quote: null,
            speaker: source.paragraphs[paragraph - 1]?.split('：')[0],
            tone: '',
            offscreen: false,
          })),
      })),
    })),
    withoutShot: [],
    notDialogue: [],
  });
  return { source, content, problems };
}
const order = (started: Pick<Started, 'content'>) =>
  shotsOf(started.content).map((shot) => shot.lines.map((line) => line.paragraph).join('+'));

test('改了称呼之后，原文里的旧称呼还是他：不会误报，再加回台词也不会记给别人', async () => {
  const started = await breakDown(['客人坐下。', '服务员：您吃点什么？', '服务员：马上来。']);
  const renamed = edit(started, {
    type: 'rename_character',
    characterId: characterOf(started.content, '服务员').id,
    name: '面馆服务员',
  });
  // 作品里原来就有一个服务员，不会对上他。
  const settings = known({ name: '服务员', aliases: [] });
  const now = { ...started, content: renamed };
  expect(codes(checkWith(now, settings))).toEqual(['no_location']);

  const removed = edit(now, { type: 'remove_line', lineId: linesOf(renamed)[0]?.id ?? '' });
  const missing = check(started.source, removed).find((one) => one.code === 'possible_line');
  const back = choose({ ...started, content: removed }, missing, '是，加进镜头 1');
  expect(back.characters.map(({ name }) => name)).toEqual(['面馆服务员']);
  expect(linesOf(back).map((line) => line.characterId)).toEqual([
    characterOf(back, '面馆服务员').id,
    characterOf(back, '面馆服务员').id,
  ]);
});

test('放进来的叙述接到动作后面，时长也跟着变', async () => {
  const started = await breakDown(['阿栀抬头。', '广播里传来沙沙的电流声，听不清在说什么。']);
  const removed = edit(started, { type: 'remove_shot', shotId: shotAt(started, 1) });
  const issue = check(started.source, removed).find((one) => one.code === 'uncovered');
  const placed = choose({ ...started, content: removed }, issue, '放进镜头 1');
  expect(shotsOf(placed)[0]).toMatchObject({
    action: '阿栀抬头。广播里传来沙沙的电流声，听不清在说什么。',
    durationMs: 4000,
  });
});

test('拆开之后，后一个镜头的动作和出场的人按它自己的原文写', async () => {
  const started = await breakDown(['林晚推门进来。', '顾北辰站在窗前。', '顾北辰：你来了。']);
  const merged = edit(started, { type: 'merge_shot', shotId: shotAt(started, 0) });
  const split = applyOperations(started.source, merged, [
    { type: 'split_shot', shotId: shotAt(started, 0), paragraph: 2, at: 0 },
  ]);
  const [first, second] = shotsOf(split);
  expect(first?.paragraphs).toEqual([1]);
  expect(second).toMatchObject({
    action: '顾北辰站在窗前。',
    cast: [characterOf(split, '顾北辰').id],
  });
});

test('没有标点的长台词也能拆开，英文单词不会切断', async () => {
  const long = '今天天气真好我们去公园散步吧'.repeat(6);
  const started = await breakDown([`甲某：${long}`]);
  const issue = check(started.source, started.content).find(
    (one) => one.code === 'speech_too_long',
  );
  const split = choose(started, issue, '拆成两个镜头');
  expect(
    linesOf(split)
      .map((line) => lineText(started.source, line))
      .join(''),
  ).toBe(long);
  const english = await breakDown([`Mary：${'wonderful '.repeat(12)}`]);
  const [shot] = shotsOf(english.content);
  const place = shot && findSplit(english.source, shot);
  expect(english.source.paragraphs[0]?.slice(0, place?.at)).toMatch(/wonderful ?$/);
});

test('回答过“是另一个人”之后，不再问他们是不是同一个人', async () => {
  const started = await start();
  const issue = check(started.source, started.content).find((one) => one.code === 'maybe_alias');
  const other = choose(started, issue, '不是，是另一个人');
  expect(codes(check(started.source, other))).toEqual([]);
  // 原文写到他的镜头，他也出场。
  expect(shotsOf(other)[1]?.cast).toContain(characterOf(other, '小栀').id);
});

test('动作里写到没有出场的人：列出来，可以加进画面', () => {
  const started = arrange(
    ['阿栀望着陆沉离开的方向。'],
    [{ location: '站台', shots: [{ of: [1], action: '阿栀望着陆沉离开的方向', cast: ['阿栀'] }] }],
    [
      { name: '阿栀', aliases: [] },
      { name: '陆沉', aliases: [] },
    ],
  );
  const issue = check(started.source, started.content).find(
    (one) => one.code === 'absent_in_action',
  );
  expect(issue?.title).toBe('镜头 1 的动作写到了陆沉，但陆沉没有出场');
  expect(started.problems.join()).toContain('出场的人都要写进 cast');
  const added = choose(started, issue, '陆沉也在画面里');
  expect(codes(check(started.source, added))).not.toContain('absent_in_action');
});

test('原文写了场次标题：几场合成一场、地点对不上、叙述颠倒，都列出来并能改对', () => {
  const text = ['1-1 旧站台 夜 外', '雨。', '1-2 末班车厢 夜 内', '两人坐下。', '灯灭了。'];
  const joined = arrange(text, [
    { location: '旧站台', shots: [{ of: [2] }, { of: [4] }, { of: [5] }] },
  ]);
  const spans = check(joined.source, joined.content).find(
    (one) => one.code === 'scene_spans_headings',
  );
  const split = choose(joined, spans, '按标题分开');
  expect(
    split.scenes.map(({ location, setting, shots }) => [location, setting, shots.length]),
  ).toEqual([
    ['旧站台', null, 1],
    ['末班车厢', 'interior', 2],
  ]);

  const swapped = arrange(text, [
    { location: '末班车厢', shots: [{ of: [2] }] },
    { location: '旧站台', shots: [{ of: [5] }, { of: [4] }] },
  ]);
  const issues = check(swapped.source, swapped.content);
  expect(codes(issues).filter((code) => code === 'location_differs')).toHaveLength(2);
  const reversed = issues.find((one) => one.code === 'shot_order');
  expect(
    shotsOf(choose(swapped, reversed, '按原文的先后放回去')).map((shot) => shot.paragraphs),
  ).toEqual([[2], [4], [5]]);
});

test('台词先后：互相交叉时挪后面的几句，几次就能改对，不会来回跳', () => {
  const text = ['甲某：一。', '乙某：二。', '甲某：三。', '乙某：四。', '甲某：五。', '乙某：六。'];
  for (const groups of [
    [
      [1, 4],
      [2, 5],
      [3, 6],
    ],
    [[6], [1], [2], [3], [4], [5]],
    [[1, 5], [2], [3], [4], [6]],
  ]) {
    let now = arrange(text, [{ location: '屋', shots: groups.map((of) => ({ of })) }]);
    for (let clicks = 0; ; clicks += 1) {
      const issue = check(now.source, now.content).find((one) => one.code === 'line_order');
      if (!issue) break;
      expect(clicks).toBeLessThan(6);
      now = { ...now, content: choose(now, issue, issue.options[0]?.label ?? '') };
    }
    expect(order(now).join('+').split('+').filter(Boolean)).toEqual(['1', '2', '3', '4', '5', '6']);
  }
});

test('说过“就按现在的先后”，再挪到别的错位置会重新提醒', () => {
  const text = ['甲某：一。', '乙某：二。', '甲某：三。', '乙某：四。'];
  const started = arrange(text, [
    { location: '屋', shots: [[2], [1], [3], [4]].map((of) => ({ of })) },
  ]);
  const issue = check(started.source, started.content).find((one) => one.code === 'line_order');
  const kept = choose(started, issue, '就按现在的先后');
  expect(codes(check(started.source, kept))).not.toContain('line_order');
  const [first, second, , last] = shotsOf(kept);
  const moved = applyOperations(started.source, kept, [
    {
      type: 'move_shot',
      shotId: second?.id ?? '',
      sceneId: kept.scenes[0]?.id ?? '',
      after: last?.id ?? null,
    },
  ]);
  expect(first).toBeDefined();
  expect(codes(check(started.source, moved))).toContain('line_order');
});

test('模型认为不用拍的：可以一次都同意，也可以把其中一段放进镜头', () => {
  const source = readSource(['雨。', '【闪回】', '【闪回结束】', '风。']);
  const started = {
    source,
    content: readAnswer(source, '', {
      scenes: [
        {
          shots: [
            { paragraphs: [1], action: '下雨' },
            { paragraphs: [4], action: '刮风' },
          ],
        },
      ],
      withoutShot: [
        { paragraph: 2, why: 'note' },
        { paragraph: 3, why: 'note' },
      ],
    }).content,
    problems: [],
  };
  const ask = (content: BreakdownContent) =>
    check(source, content).find((one) => one.code === 'without_shot');
  const issue = ask(started.content);
  expect(issue).toMatchObject({ title: '模型认为有 2 段不用拍，对吗？', blocking: false });
  expect(ask(choose(started, issue, '对，都不用拍'))).toBeUndefined();
  const [item] = issue?.items ?? [];
  const [place] = item?.options ?? [];
  if (!place || !('operations' in place)) throw new Error('没有办法');
  const placed = applyOperations(source, started.content, place.operations);
  expect(shotsOf(placed)[0]).toMatchObject({ paragraphs: [1, 2], action: '下雨；【闪回】' });
  expect(ask(placed)?.title).toBe('模型认为有 1 段不用拍，对吗？');
});

test('台词只念了一半、括号里的动作也念了：都会问，点一下就改对', () => {
  const text = ['林晚：（冷笑）你滚！别再来了。', '林晚：“走吧。”她转身离开。'];
  const source = readSource(text);
  const read = (lines: { paragraph: number; quote: string | null }[]) => ({
    source,
    problems: [],
    content: readAnswer(source, '', {
      characters: [{ name: '林晚', aliases: [] }],
      scenes: [
        {
          shots: [
            {
              paragraphs: [1, 2],
              action: '说话',
              cast: ['林晚'],
              lines: lines.map((line) => ({ ...line, speaker: '林晚', tone: '冷' })),
            },
          ],
        },
      ],
    }).content,
  });
  const words = (content: BreakdownContent) => linesOf(content).map((one) => lineText(source, one));

  const half = read([
    { paragraph: 1, quote: '你滚！' },
    { paragraph: 2, quote: '走吧。' },
  ]);
  const missing = check(source, half.content).find((one) => one.code === 'missing_line');
  expect(missing).toMatchObject({ title: '这几个字没有人念，对吗？', words: ['别再来了。'] });
  const added = choose(half, missing, '加进镜头 1');
  expect(words(added)).toEqual(['你滚！', '别再来了。', '走吧。']);
  // 接着同一个人说的，说话的人和语气也一样。
  expect(linesOf(added)[1]).toMatchObject({
    characterId: linesOf(added)[0]?.characterId,
    tone: '冷',
  });

  const whole = read([
    { paragraph: 1, quote: null },
    { paragraph: 2, quote: null },
  ]);
  expect(words(whole.content)).toEqual(['（冷笑）你滚！别再来了。', '“走吧。”她转身离开。']);
  let now = whole;
  for (const label of ['只念“你滚！别再来了。”', '只念“走吧。”']) {
    const issue = check(source, now.content).find(
      (one) => one.code === 'aside_in_line' || one.code === 'outside_quotes',
    );
    now = { ...now, content: choose(now, issue, label) };
  }
  expect(words(now.content)).toEqual(['你滚！别再来了。', '走吧。']);
  expect(linesOf(now.content).every((one) => one.characterId !== null)).toBe(true);
  expect(codes(check(source, now.content))).not.toContain('missing_line');
});

test('场次标题不完全标准时不比对地点，中间夹着这样的标题也不会拿前一个来比', () => {
  const scenes = [
    { location: '林家老宅', shots: [{ of: [2] }] },
    { location: '医院走廊', shots: [{ of: [4] }] },
  ];
  const text = ['1-1 林家老宅 夜 内', '雨。', '第二场 医院走廊', '灯灭了。'];
  const source = readSource(text);
  const { content, problems } = readAnswer(source, '', {
    scenes: scenes.map(({ location, shots }) => ({
      location,
      shots: shots.map(({ of }) => ({ paragraphs: of, action: '动作' })),
    })),
    withoutShot: [
      { paragraph: 1, why: 'heading' },
      { paragraph: 3, why: 'heading' },
    ],
  });
  expect(problems.filter((one) => one.includes('地点'))).toEqual([]);
  expect(codes(check(source, content)).filter((code) => code !== 'too_short')).toEqual([]);
});

test('时长取整秒；主人填了半秒，或者一段太短时提醒', async () => {
  for (const { paragraphs } of RANDOM_EPISODES) {
    const { source, content } = await breakDown(paragraphs);
    expect(shotsOf(content).filter((shot) => shot.durationMs % 1000 !== 0)).toEqual([]);
    expect(codes(check(source, content))).not.toContain('too_short');
  }
  const started = await start();
  const change = (durationMs: number) => ({
    ...started,
    content: edit(started, {
      type: 'edit_shot',
      shotId: shotAt(started, 2),
      changes: { durationMs },
    }),
  });
  const half = change(5500);
  const issue = check(half.source, half.content).find((one) => one.code === 'uneven_duration');
  expect(issue?.title).toBe('镜头 3 不是整秒');
  expect(shotsOf(choose(half, issue, '把镜头 3 改成 6 秒'))[2]?.durationMs).toBe(6000);
});

test('英文按单词估时长，不按字母', () => {
  expect(estimateSpeechMs('末班车，还有七分钟。')).toBe(2300);
  expect(estimateSpeechMs('Excuse me, are you the new CEO?')).toBe(3300);
  expect(estimateSpeechMs('OK，Leo，今天必须 sign。')).toBe(2800);
});

test('每集都出现的角色合成一条，不用一个个点', async () => {
  const names = ['江月', '主持人', '记者甲', '记者乙'];
  const started = await breakDown(names.map((name) => `${name}：你好。`));
  const settings: KnownSettings = {
    characters: names.map((name) => ({ id: name, name, aliases: [], disabled: false, looks: [] })),
    locations: [],
  };
  const issues = checkWith(started, settings).filter((one) => one.code === 'known_character');
  expect(issues.map(({ title }) => title)).toEqual(['这 4 个角色作品里已经有了']);
  const kept = choose(started, issues[0], '都是同一个人');
  expect(codes(checkWith({ ...started, content: kept }, settings))).not.toContain(
    'known_character',
  );
});
