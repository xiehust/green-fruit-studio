import {
  AUTO_LINE,
  applyRescript,
  diffText,
  planRescript,
  type RescriptChange,
  type RescriptDecision,
  RescriptError,
  type RescriptInput,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import {
  confirmedEpisode,
  decideAll,
  inputOf,
  toEpisode,
} from '../../../test/support/rescripts.ts';

const SCRIPT = [
  '1-1 旧站台 夜 外',
  '雨水顺着生锈的站牌往下淌。',
  '陆沉站在站牌下，低头看着一张旧车票。',
  '阿栀：你怎么还在这里？',
  '陆沉（低声）：等最后一班车。',
  '1-2 末班车厢 夜 内',
  '阿栀靠着车窗坐下。她闭上了眼睛。',
  '陆沉：到了我叫你。',
];

async function setUp(change: (paragraphs: string[]) => void, script = SCRIPT) {
  const state = await confirmedEpisode(script);
  const next = [...script];
  change(next);
  const input = inputOf(state, script, next);
  return { state, next, input, plan: planRescript(input) };
}
const only = <K extends RescriptChange['kind']>(changes: RescriptChange[], kind: K) => {
  expect(changes.map((change) => change.kind)).toEqual([kind]);
  return changes[0] as Extract<RescriptChange, { kind: K }>;
};
const shotsOf = (input: RescriptInput) => input.episode.scenes.flatMap((scene) => scene.shots);
const shotWith = (input: RescriptInput, words: string) => {
  const found = shotsOf(input).find(
    (shot) => shot.action.includes(words) || shot.lines.some((line) => line.text.includes(words)),
  );
  if (!found) throw new Error(`没有写着“${words}”的镜头`);
  return found;
};
const targetShots = (input: RescriptInput, decisions: RescriptDecision[]) =>
  applyRescript(input, decisions).scenes.flatMap((scene) => scene.shots);

test('改了台词：只列出这一句，照着改之后编号不变，别的镜头都不变', async () => {
  const { input, plan } = await setUp((text) => {
    text[3] = '阿栀：你怎么一个人在这里？';
  });
  const change = only(plan.changes, 'line');
  const before = shotWith(input, '你怎么还在这里');
  expect(change).toMatchObject({
    shotId: before.id,
    before: { text: '你怎么还在这里？' },
    after: { text: '你怎么一个人在这里？' },
    choices: ['follow', 'keep', 'own'],
    preset: null,
    edited: false,
  });
  expect(() => applyRescript(input, [])).toThrow(new RescriptError('还有 1 处没有决定'));

  const after = targetShots(input, [{ key: change.key, choice: 'follow' }]);
  for (const shot of shotsOf(input)) {
    const now = after.find((one) => one.id === shot.id);
    const texts = shot.lines.map(({ id, text }) =>
      id === change.lineId ? { id, text: '你怎么一个人在这里？' } : { id, text },
    );
    expect(now?.lines.map(({ id, text }) => ({ id, text }))).toEqual(texts);
    expect([now?.action, now?.durationMs]).toEqual([shot.action, shot.durationMs]);
  }
});

test.each([
  ['引号', '阿栀：“你怎么还在这里？”', []],
  ['后面多了动作', '阿栀：“你怎么还在这里？”她转身就走。', ['action']],
  ['前面多了括号', '阿栀（冷笑）：你怎么还在这里？', ['line']],
  ['后面多了一句', '阿栀：你怎么还在这里？走吧。', ['line']],
  ['中间多了括号', '阿栀：你怎么（停顿）还在这里？', ['line']],
  ['换了人', '陆沉：你怎么还在这里？', ['line']],
])('台词前后的字变了：%s', async (_, text, kinds) => {
  const { plan } = await setUp((paragraphs) => {
    paragraphs[3] = text;
  });
  expect(plan.changes.map((change) => change.kind)).toEqual(kinds);
  if (kinds.length === 0) expect(plan.unaffected).toHaveLength(1);
});

test('括号里的语气跟着改，括号和引号外面的字不会进到台词里', async () => {
  const { plan } = await setUp((paragraphs) => {
    paragraphs[4] = '陆沉（大笑）：“等最后一班车。”';
  });
  expect(only(plan.changes, 'line')).toMatchObject({
    before: { text: '等最后一班车。', tone: '低声' },
    after: { text: '等最后一班车。', tone: '大笑' },
    problems: [],
  });
});

test('换了说话的人：认识的直接写上，并且让他出场；不认识的要问', async () => {
  const { input, plan } = await setUp((paragraphs) => {
    paragraphs[3] = '陆沉：你怎么还在这里？';
    paragraphs[7] = '陆沉沉：到了我叫你。';
  });
  const [known, unknown] = plan.changes;
  const luchen = input.known.characters.find((one) => one.name === '陆沉');
  if (known?.kind !== 'line' || unknown?.kind !== 'line') throw new Error('应该是两句台词');
  expect(known.after.characterId).toBe(luchen?.id);
  expect(unknown).toMatchObject({ problems: ['speaker'], choices: ['keep', 'own'] });

  const own = { character: { name: '陆沉沉' }, text: '到了我叫你。', tone: '', offscreen: false };
  const after = targetShots(input, [
    { key: known.key, choice: 'follow' },
    { key: unknown.key, choice: 'own', own: { lines: [own] } },
  ]);
  const cast = after.find((shot) => shot.id === known.shotId)?.cast;
  expect(cast?.map((one) => one.character)).toContainEqual({ id: luchen?.id });
  const other = after.find((shot) => shot.id === unknown.shotId);
  expect(other?.lines).toMatchObject([{ id: unknown.lineId, character: { name: '陆沉沉' } }]);
  expect(other?.cast).toContainEqual({ character: { name: '陆沉沉' }, lookId: null });
});

/** 一段里几句台词，原来都认好了。say 是称呼的写法，said 每句是 [谁, 话, 语气]。action 是镜头现在的动作。 */
async function speakIn(
  say: (who: string, words: string) => string,
  said: [who: string, words: string, tone?: string][],
  next: string,
  action = '',
) {
  const heading = SCRIPT[0] ?? '';
  const state = await confirmedEpisode(SCRIPT);
  const { characters } = state.known;
  const idOf = (name: string) => characters.find((one) => one.name === name)?.id ?? '';
  const [scene] = state.episode.scenes;
  const [shot] = scene?.shots ?? [];
  if (!scene || !shot?.source) throw new Error('没有镜头');
  const text = said.map(([who, words]) => say(who, words)).join('');
  let at = 0;
  const lines = said.map(([who, words, tone = '']) => {
    const start = text.indexOf(words, at);
    at = start + words.length;
    return { id: crypto.randomUUID(), characterId: idOf(who), text: words, tone, start };
  });
  scene.shots = [
    {
      ...shot,
      action,
      lines: lines.map(({ start, ...line }) => ({
        ...line,
        offscreen: false,
        pauseMs: 300,
        delivery: AUTO_LINE,
      })),
      source: {
        ...shot.source,
        paragraphs: [2],
        action: '',
        lines: lines.map(({ id, text: words, start }) => ({
          lineId: id,
          paragraph: 2,
          start,
          end: start + words.length,
        })),
      },
    },
  ];
  state.episode.scenes = [scene];
  const plan = planRescript(inputOf(state, [heading, text], [heading, next]));
  const nameOf = (id: string) => characters.find((one) => one.id === id)?.name;
  return plan.changes.map((change) =>
    change.kind === 'line' || change.kind === 'line_added'
      ? [change.kind, nameOf(change.after.characterId), change.after.text, ...change.problems]
      : [change.kind],
  );
}
const dash = (who: string, words: string) => `${who}——${words}`;
const later = (who: string, words: string) => `“${words}”${who}说。`;

test('用破折号代替冒号，一段里有几个人：不会带进别人的名字，换了人也看得出来', async () => {
  const said: [string, string][] = [
    ['阿栀', '把钥匙还给我。'],
    ['陆沉', '你怎么还在这里。'],
  ];
  const change = (next: string) => speakIn(dash, said, next);
  // 前面插一句，后面的一句没有变。
  expect(await change('阿栀——把钥匙还给我。陆沉——不，天亮之前走……陆沉——你怎么还在这里。')).toEqual([
    ['line_added', '陆沉', '不，天亮之前走……'],
  ]);
  expect(await change('陆沉——把钥匙还给我。陆沉——你怎么还在这里。')).toEqual([
    ['line', '陆沉', '把钥匙还给我。'],
  ]);
  expect(await change('阿栀——把钥匙还给我。阿栀——你怎么还不走。')).toEqual([
    ['line', '阿栀', '你怎么还不走。'],
  ]);
});

test('原来没有这样写过的称呼，不照着猜，只提醒主人看', async () => {
  const colon = (who: string, words: string) => `${who}：${words}`;
  const said: [string, string][] = [['阿栀', '把钥匙还给我。']];
  expect(await speakIn(colon, said, '阿栀：把钥匙快还给我。陆沉——你怎么还在这里。')).toEqual([
    ['line', '阿栀', expect.any(String), 'doubtful'],
  ]);
  // 话里提到别人，不算带进了名字。
  expect(await speakIn(colon, said, '阿栀：把钥匙还给陆沉吧。')).toEqual([
    ['line', '阿栀', '把钥匙还给陆沉吧。'],
  ]);
  expect(await speakIn(colon, said, '阿栀：‘把钥匙快还给我。’')).toEqual([
    ['line', '阿栀', expect.any(String), 'doubtful'],
  ]);
});

test.each([
  ['破折号', dash],
  ['空格', (who: string, words: string) => `${who} ${words}`],
  ['直接跟着引号', (who: string, words: string) => `${who}“${words}”`],
  ['方括号', (who: string, words: string) => `【${who}】${words}`],
  ['方括号和冒号', (who: string, words: string) => `【${who}】：${words}`],
])('不用冒号的写法，换了人又改了字，只问一处：%s', async (_, say) => {
  expect(await speakIn(say, [['阿栀', '他还没有来。']], say('陆沉', '她还没有来。'))).toEqual([
    ['line', '陆沉', '她还没有来。'],
  ]);
  expect(await speakIn(say, [['阿栀', '他还没有来。']], say('陆沉', '他还没有来。'))).toEqual([
    ['line', '陆沉', '他还没有来。'],
  ]);
});

test.each([
  ['林晚说，“话”', (who: string, words: string) => `${who}说，“${words}”`],
  ['“话”林晚说。', later],
  ['林晚（笑）话', (who: string, words: string) => `${who}（笑）${words}`],
  ['话（林晚）', (who: string, words: string) => `${words}（${who}）`],
])('认不准称呼的写法，换了人时在台词那一处写明，不给照新的改：%s', async (_, say) => {
  for (const words of ['他还没有来。', '她还没有来。']) {
    const found = await speakIn(say, [['阿栀', '他还没有来。']], say('陆沉', words));
    expect(found[0]?.slice(0, 2)).toEqual(['line', '阿栀']);
    expect(found[0]).toContain('speaker');
  }
  // 只改了字的不问是谁。
  expect(await speakIn(say, [['阿栀', '他还没有来。']], say('阿栀', '她还没有来。'))).toEqual([
    ['line', '阿栀', '她还没有来。'],
  ]);
});

test('后面写着“陆沉说”的，不当成前一个称呼接着说', async () => {
  const mixed = (who: string, words: string) =>
    who === '陆沉' ? later(who, words) : `${who}：“${words}”`;
  const said: [string, string][] = [['陆沉', '他还没有来。']];
  expect(await speakIn(mixed, said, '阿栀：“好吧。”“他还没有来。”陆沉说。')).toEqual([
    ['line_added', '阿栀', '好吧。'],
  ]);
});

test('一段里混着“谁：”和“谁说”：前面的换了人，后面写着是谁说的不跟着换；写的是别人就要主人选', async () => {
  const mixed = (who: string, words: string) =>
    words.startsWith('我忘') ? `${who}：${words}` : later(who, words);
  const said: [string, string][] = [
    ['阿栀', '我忘了。'],
    ['阿栀', '我从来没有骗过你。'],
  ];
  expect(await speakIn(mixed, said, '陆沉：我忘了。“我从来没有骗过你。”阿栀说。')).toEqual([
    ['line', '陆沉', '我忘了。'],
  ]);
  const found = await speakIn(mixed, said, '阿栀：我忘了。“我从来没有骗过你。”陆沉说。');
  expect(found[0]).toEqual(['line', '阿栀', '我从来没有骗过你。', 'speaker']);
});

test('删掉一句台词：前面那句后面的括号不当成新加的动作；真的多了括号的照样列出来', async () => {
  const pause = (who: string, words: string) =>
    who === '阿栀' ? `${who}：${words}（停了一下）` : `${who}：“${words}”`;
  const said: [string, string][] = [
    ['阿栀', '我忘了。'],
    ['陆沉', '你走吧。'],
  ];
  expect(await speakIn(pause, said, '阿栀：我忘了。（停了一下）')).toEqual([['line_gone']]);
  expect(await speakIn(pause, said, '阿栀：我忘了。（转身就走）')).toEqual([
    ['line_gone'],
    ['action'],
  ]);
  // 两句换了先后，也一样。
  expect(await speakIn(pause, said, '陆沉：“你走吧。”阿栀：我忘了。（停了一下）')).toEqual([
    ['line_order'],
  ]);
});

test('删掉一句台词，括号还留着、只记在那一句的语气里：照着改会丢，要问；别处还有的不问', async () => {
  const turn = (who: string, words: string) =>
    who === '阿栀' ? `${who}：${words}（转过身，把车票递过去）` : `${who}：${words}`;
  const said: [string, string, string?][] = [
    ['阿栀', '你来了。'],
    ['陆沉', '我来了。', '转过身，把车票递过去'],
  ];
  const next = '阿栀：你来了。（转过身，把车票递过去）';
  expect(await speakIn(turn, said, next)).toEqual([['line_gone'], ['action']]);
  // 挪到了最后，那一句的语气会跟着去掉，也一样。
  const moved = '阿栀：你来了。陆沉：我来了。（转过身，把车票递过去）';
  expect(await speakIn(turn, said, moved)).toEqual([['line', '陆沉', '我来了。'], ['action']]);
  // 动作里写着，或者留下的那一句的语气里也有，就不会丢。
  expect(await speakIn(turn, said, next, '阿栀转过身，把车票递过去。')).toEqual([['line_gone']]);
  const both: typeof said = [['阿栀', '你来了。', '转过身，把车票递过去'], ...said.slice(1)];
  expect(await speakIn(turn, both, next)).toEqual([['line_gone']]);
});

test('叙述改了：整句照抄的能照着改，主人改写过的只能自己来，一个字都不替他动', async () => {
  const change = (paragraphs: string[]) => {
    paragraphs[6] = '阿栀靠着车窗坐下。她望着窗外发呆。';
  };
  const { input, plan } = await setUp(change);
  const action = only(plan.changes, 'action');
  expect(action).toMatchObject({
    before: '阿栀靠着车窗坐下。她闭上了眼睛。',
    after: '阿栀靠着车窗坐下。她望着窗外发呆。',
  });

  const shot = shotWith(input, '闭上了眼睛');
  shot.action = `镜头缓缓推近。${shot.action}`;
  const rewritten = only(planRescript(input).changes, 'action');
  expect(rewritten).toMatchObject({
    after: null,
    problems: ['rewritten'],
    choices: ['keep', 'own'],
  });
  expect(() => applyRescript(input, [{ key: rewritten.key, choice: 'follow' }])).toThrow(
    RescriptError,
  );
  const kept = targetShots(input, [{ key: rewritten.key, choice: 'keep' }]);
  expect(kept.find((one) => one.id === shot.id)?.action).toBe(shot.action);
});

test('主人在镜头里改过的台词，写明改过，由他决定', async () => {
  const { input } = await setUp((paragraphs) => {
    paragraphs[3] = '阿栀：你怎么一个人在这里？';
  });
  const line = shotWith(input, '你怎么还在这里').lines[0];
  if (!line) throw new Error('没有台词');
  line.text = '你还没走？';
  expect(only(planRescript(input).changes, 'line')).toMatchObject({
    edited: true,
    before: { text: '你还没走？' },
  });
  line.text = '你怎么一个人在这里？';
  const { changes, unaffected } = planRescript(input);
  expect([changes, unaffected.map((one) => one.reason)]).toEqual([[], ['already']]);
});

test('删掉的默认保留镜头；决定删掉的才删', async () => {
  const { input, plan } = await setUp((paragraphs) => paragraphs.splice(1, 1));
  const gone = plan.changes.find((change) => change.kind === 'shot_gone');
  const shot = shotWith(input, '生锈的站牌');
  if (shot.source?.paragraphs.length !== 1) throw new Error('这个镜头应该只有一段');
  expect(gone).toMatchObject({ shotId: shot.id, preset: 'keep' });
  const ids = (decisions: RescriptDecision[]) => targetShots(input, decisions).map((one) => one.id);
  expect(ids([])).toContain(shot.id);
  expect(ids([{ key: gone?.key ?? '', choice: 'follow' }])).not.toContain(shot.id);
});

test('新加的：先按原文摆好，放在前一段的镜头后面；每一段都要有去处', async () => {
  const { input, plan } = await setUp((paragraphs) => {
    paragraphs.splice(4, 0, '远处传来汽笛声。', '阿栀：车来了。');
  });
  const added = only(plan.changes, 'added');
  const previous = shotWith(input, '你怎么还在这里');
  expect(added).toMatchObject({
    next: [5, 6],
    preset: null,
    place: { after: previous.id },
    draft: {
      groups: [
        { scene: null, shots: [{ action: '远处传来汽笛声。' }, { lines: [{ text: '车来了。' }] }] },
      ],
    },
  });
  const [group] = added.draft.groups;
  const partial = {
    ...added.draft,
    groups: [{ scene: null, shots: group?.shots.slice(0, 1) ?? [] }],
  };
  expect(() =>
    applyRescript(input, [{ key: added.key, choice: 'own', own: { shots: partial } }]),
  ).toThrow('第 6 段还没有放进镜头');

  const after = targetShots(input, [
    { key: added.key, choice: 'own', own: { shots: added.draft } },
  ]);
  const at = after.findIndex((shot) => shot.id === previous.id);
  expect(after.slice(at + 1, at + 3).map((shot) => [shot.id, shot.source?.paragraphs])).toEqual([
    [null, [5]],
    [null, [6]],
  ]);
});

test('标题标准的新场，先摆成新的一场', async () => {
  const { input, plan } = await setUp((paragraphs) => {
    paragraphs.push('1-3 医院天台 清晨 外', '阿栀推开铁门。');
  });
  const added = only(plan.changes, 'added');
  const { scenes } = applyRescript(input, [
    { key: added.key, choice: 'own', own: { shots: added.draft } },
  ]);
  expect(scenes.map(({ id, location, time }) => [id !== null, location, time])).toEqual([
    [true, '旧站台', '夜，外景'],
    [true, '末班车厢', '夜，内景'],
    [false, '医院天台', '清晨，外景'],
  ]);
});

test('场次标题改了地点和时间；主人改过时间的只作建议', async () => {
  const { input, plan } = await setUp((paragraphs) => {
    paragraphs[5] = '1-2 末班车厢 清晨 内';
  });
  const scene = only(plan.changes, 'scene');
  expect(scene).toMatchObject({
    before: { location: '末班车厢', time: '夜，内景' },
    after: { location: '末班车厢', time: '清晨，内景' },
    problems: [],
  });
  const target = applyRescript(input, [{ key: scene.key, choice: 'follow' }]);
  expect(target.scenes[1]?.time).toBe('清晨，内景');
  const second = input.episode.scenes[1];
  if (second) second.time = '雨夜，灯光昏黄';
  expect(only(planRescript(input).changes, 'scene')).toMatchObject({
    problems: ['heading'],
    choices: ['keep', 'own'],
  });
});

test('整场换了先后，一次挪一场；只挪几段的，挪镜头', async () => {
  const scenes = await setUp((paragraphs) => {
    paragraphs.unshift(...paragraphs.splice(5, 3));
  });
  const moved = only(scenes.plan.changes, 'moved');
  expect(moved.sceneId).not.toBeNull();
  const after = applyRescript(scenes.input, [{ key: moved.key, choice: 'follow' }]);
  expect(after.scenes.map((scene) => scene.location)).toEqual(['末班车厢', '旧站台']);

  const shots = await setUp((paragraphs) => {
    paragraphs.splice(3, 0, ...paragraphs.splice(1, 1));
  });
  const one = only(shots.plan.changes, 'moved');
  expect(one.sceneId).toBeNull();
  const order = targetShots(shots.input, [{ key: one.key, choice: 'follow' }]);
  const texts = order.map((shot) => shot.action || shot.lines[0]?.text);
  expect(texts.indexOf('雨水顺着生锈的站牌往下淌。')).toBeGreaterThan(
    texts.findIndex((text) => text?.startsWith('陆沉站在站牌下')),
  );
});

test('挪走、插进合成一段的镜头，都会分开，各自换成新的段', async () => {
  const { input, plan } = await setUp((paragraphs) => {
    paragraphs.splice(3, 0, '一只黑猫跑过铁轨。');
  });
  const [first, second, third] = shotsOf(input);
  if (!first || !second || !third) throw new Error('镜头不够');
  third.segmentId = second.segmentId;
  const added = only(plan.changes, 'added');
  expect(added.place).toMatchObject({ after: second.id });
  const after = targetShots(input, [
    { key: added.key, choice: 'own', own: { shots: added.draft } },
  ]);
  const segmentOf = (id: string) => after.find((shot) => shot.id === id)?.segmentId;
  expect(segmentOf(first.id)).toBe(first.segmentId);
  expect(segmentOf(second.id)).toMatch(/^new:/);
  expect(segmentOf(third.id)).toMatch(/^new:/);
  expect(segmentOf(third.id)).not.toBe(segmentOf(second.id));
});

test('手工加的镜头没有出处，一个字都不动，也不会被挪走', async () => {
  const { input } = await setUp((paragraphs) => {
    paragraphs.splice(1, 3, '天亮了，站台上空无一人。');
  });
  const [scene] = input.episode.scenes;
  const [first] = scene?.shots ?? [];
  if (!scene || !first) throw new Error('没有镜头');
  const mine = {
    ...structuredClone(first),
    id: crypto.randomUUID(),
    action: '主人自己加的',
    source: null,
  };
  scene.shots.splice(1, 0, mine);
  for (const choice of ['follow', 'keep', 'own'] as const) {
    const after = targetShots(
      input,
      decideAll(input, () => choice),
    );
    const now = after.find((shot) => shot.id === mine.id);
    expect(now).toMatchObject({ action: '主人自己加的', source: null });
    expect(now?.lines.map((line) => line.text)).toEqual(mine.lines.map((line) => line.text));
  }
});

test('照着改过之后换回旧剧本，会列出来再问；全部照旧剧本改，内容和原来一样', async () => {
  const { state, next, input } = await setUp((paragraphs) => {
    paragraphs[3] = '阿栀：你怎么一个人在这里？';
    paragraphs[6] = '阿栀靠着车窗坐下。她望着窗外发呆。';
  });
  const target = applyRescript(
    input,
    decideAll(input, () => 'follow'),
  );
  const back = inputOf(toEpisode(target, state.known), next, SCRIPT, target.omitted);
  expect(planRescript(back).changes.map((change) => change.kind)).toEqual(['line', 'action']);
  const again = applyRescript(
    back,
    decideAll(back, () => 'follow'),
  );
  const words = (shots: { action: string; lines: { text: string }[] }[]) =>
    shots.map((shot) => [shot.action, shot.lines.map((line) => line.text)]);
  expect(words(again.scenes.flatMap((scene) => scene.shots))).toEqual(words(shotsOf(input)));
});

test('同一处决定两次、处理不存在的、不能这样处理的，都不接受', async () => {
  const { input, plan } = await setUp((paragraphs) => {
    paragraphs[3] = '阿栀：你怎么一个人在这里？';
  });
  const { key } = only(plan.changes, 'line');
  const tryDecide =
    (...decisions: RescriptDecision[]) =>
    () =>
      applyRescript(input, decisions);
  expect(tryDecide({ key, choice: 'keep' }, { key, choice: 'follow' })).toThrow('决定了两次');
  expect(tryDecide({ key: 'line:没有', choice: 'keep' })).toThrow('已经不在了');
  expect(tryDecide({ key, choice: 'own' })).toThrow('没有写内容');
});

test('逐字比较不会切开表情符号，零碎的字合成一处', () => {
  expect(diffText('看📱吧', '看😀吧')).toEqual([
    { kind: 'same', text: '看' },
    { kind: 'removed', text: '📱' },
    { kind: 'added', text: '😀' },
    { kind: 'same', text: '吧' },
  ]);
});

/** 这一个线程真的算了多久，毫秒。等别的程序让出处理器的时间不算。 */
function cpuMs(act: () => void): number {
  const from = process.threadCpuUsage();
  act();
  const { user, system } = process.threadCpuUsage(from);
  return (user + system) / 1000;
}
/** 当尺子用的一段固定的计算：和比较剧本一样逐格填表，一共 1600 万格。机器慢多少，它也慢多少。 */
const SIDE = 4000;
const RULER = Array.from({ length: SIDE }, (_, index) => (index * 7919) % 300);
function fillTable() {
  const width = SIDE + 1;
  const best = new Float32Array(width * width);
  const at = (index: number) => best[index] ?? 0;
  for (let x = SIDE - 1; x >= 0; x -= 1) {
    for (let y = SIDE - 1; y >= 0; y -= 1) {
      const here = x * width + y;
      const take = RULER[x] === RULER[SIDE - 1 - y] ? 1 + at(here + width + 1) : 0;
      best[here] = Math.max(at(here + width), at(here + 1), take);
    }
  }
}

test('最长的一集，整份都改过，也不会算很久', { timeout: 60_000 }, async () => {
  const random = (seed: number) => {
    let state = seed;
    return () => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return String.fromCharCode(0x4e00 + (state % 300));
    };
  };
  const [a, b] = [random(1), random(2)];
  const texts = (next: () => string, count: number, length: number) =>
    Array.from({ length: count }, () => Array.from({ length }, next).join(''));
  for (const [count, length] of [
    [8000, 1],
    [1000, 8],
    [100, 80],
    [1, 8000],
  ] as const) {
    const old = texts(a, count, length);
    const next = texts(b, count, length);
    const input = inputOf(await confirmedEpisode(old.slice(0, 200)), old, next);
    // 不看几秒，看是尺子的几倍，轮流各算几次，取最快的。平常最多 1.9 倍；script-diff.ts 的步数没有上限时是 8 到 17
    // 倍。机器很忙时，头几次算得慢，多算几次才降下来，所以超过了就再算，最多十次；真的变慢了，算多少次都超过。
    const least = { ruler: Infinity, plan: Infinity };
    for (let round = 0; round < 3 || (round < 10 && least.plan >= least.ruler * 4); round += 1) {
      least.ruler = Math.min(least.ruler, cpuMs(fillTable));
      least.plan = Math.min(
        least.plan,
        cpuMs(() => planRescript(input)),
      );
    }
    expect(least.plan / least.ruler, `${count} 段，每段 ${length} 字`).toBeLessThan(4);
  }
});
