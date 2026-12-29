import { applyRescript, planRescript, type RescriptChange } from '@green-fruit/shared';
import { describe, expect, test } from 'vitest';
import {
  followAll,
  mixedUnits,
  PEOPLE,
  type PlainParagraph,
  plainEpisode,
  plainHeading,
  plainParagraph,
  plainScript,
  plainText,
  storyOf,
} from '../../../test/support/plain-episode.ts';
import { createRandom, type Random } from '../../../test/support/random.ts';
import { inputOf, toEpisode } from '../../../test/support/rescripts.ts';

/** 全部照新的改，和直接照新剧本做的比一比。 */
function follow(old: PlainParagraph[], next: PlainParagraph[], mark = '：') {
  const state = plainEpisode(old);
  // 剧本里用别的符号代替冒号，认好的镜头和台词不变。
  const write = (paragraph: PlainParagraph) => plainText(paragraph).replaceAll('：', mark);
  const input = inputOf(state, old.map(write), next.map(write));
  const plan = planRescript(input);
  const target = applyRescript(input, followAll(plan));
  const after = toEpisode(target, state.known);
  return {
    input,
    plan,
    after,
    got: storyOf(after.episode),
    want: storyOf(plainEpisode(next).episode),
    omitted: target.omitted,
  };
}
/** 有程序做不了、要主人自己来的。 */
const isHeld = (change: RescriptChange) =>
  change.kind !== 'added' && !change.choices.includes('follow');

const SEEDS = Array.from({ length: Number(process.env.SEEDS ?? 300) }, (_, index) => index + 1);
const TURNS = 3;

/** 挪、加、删，标题也一样。不改字。 */
function shuffle(random: Random, old: readonly string[]): string[] {
  const { int, chance } = random;
  const next = [...old];
  for (let time = 1 + int(3); time > 0; time -= 1) {
    const at = 1 + int(next.length);
    switch (int(5)) {
      case 0:
        next.splice(at, 0, chance(0.5) ? plainHeading(random) : plainParagraph(random));
        break;
      case 1:
        if (next.length > 2) next.splice(Math.min(at, next.length - 1), 1);
        break;
      case 2:
        next[Math.min(at, next.length - 1)] = plainHeading(random);
        break;
      default: {
        const block = next.splice(at, 1 + int(3));
        next.splice(1 + int(next.length), 0, ...block);
      }
    }
  }
  return next;
}

describe('照新的改完，和直接照新剧本做的一样', () => {
  test('挪、加、删段落和标题：每个镜头都在对的场、对的先后', () => {
    let held = 0;
    for (const seed of SEEDS.flatMap((one) =>
      Array.from({ length: TURNS }, (_, at) => one * TURNS + at),
    )) {
      const random = createRandom(seed);
      const old = plainScript(random);
      const next = shuffle(random, old);
      const { got, want, plan } = follow(old, next);
      if (plan.changes.some(isHeld)) held += 1;
      else expect([seed, old, next, got]).toEqual([seed, old, next, want]);
    }
    expect(held).toBeLessThan(SEEDS.length / 20);
  });

  test.each([
    ['都写了引号', 1, '：'],
    ['都没有写引号', 0, '：'],
    ['有的写了，有的没有', 0.5, '：'],
    ['都写了引号，没有冒号', 1, '—'],
    ['都没有写引号，也没有冒号', 0, '—'],
  ])(
    '一段里有叙述和几个人的话，改一处，%s：不会带进别人的名字，分不清的不给照新的改',
    (_, quoted, mark) => {
      let followed = 0;
      let given = 0;
      for (const seed of SEEDS.flatMap((one) =>
        Array.from({ length: TURNS }, (_unused, at) => one * TURNS + at),
      )) {
        const random = createRandom(seed);
        const units = mixedUnits(random, 2 + random.int(4), quoted);
        if (!units.some((unit) => unit.includes('：'))) continue;
        const next = [...units];
        const at = random.int(units.length);
        const [added = ''] = mixedUnits(random, 1, quoted);
        const how = random.int(4);
        if (how === 0) next.splice(at, 0, added);
        if (how === 1) next.splice(at, 1, added);
        if (how === 2) next.splice(at, 1);
        if (how === 3) next.splice(random.int(next.length), 0, ...next.splice(at, 1));
        const [heading, rest] = ['1-1 天台 夜 外', '黑猫停在了门口。'];
        const after = next.length > 0 ? next : [rest];
        const { plan, got, want } = follow([heading, units, rest], [heading, after, rest], mark);
        const said = next.map((unit) => unit.replace(/^..：“?|”$/g, ''));
        for (const change of plan.changes) {
          if (!change.choices.includes('follow')) continue;
          given += 1;
          if (change.kind === 'action') {
            expect([seed, PEOPLE.filter((name) => change.after?.includes(name))]).toEqual([
              seed,
              [],
            ]);
          }
          // 照着改的，一定是新剧本里完整的一句。
          if (change.kind === 'line' || change.kind === 'line_added') {
            expect([seed, said]).toEqual([seed, expect.arrayContaining([change.after.text])]);
          }
        }
        if (plan.changes.some((change) => isHeld(change) || change.kind === 'shot_gone')) continue;
        followed += 1;
        // 一个镜头里叙述的先后不算，它们都在动作里。
        expect([seed, units, next, toBag(got)]).toEqual([seed, units, next, toBag(want)]);
      }
      expect(followed).toBeGreaterThan(SEEDS.length);
      expect(given).toBeGreaterThan(SEEDS.length / 2);
    },
  );
});
/** 台词的先后要一样，动作只看写了哪些字。 */
const toBag = (story: ReturnType<typeof storyOf>) =>
  story.map(([place, ...shots]) => [
    place,
    ...shots.map((shot) => [[...(shot[0] ?? '')].sort().join(''), ...shot.slice(1)]),
  ]);

const A = ['1-1 咖啡馆 夜 内', '林晚：我在等一个人。', '雨水落下来，灯灭了。'];
const B = ['1-2 天台 日 外', '陆沉：天亮之前必须离开。'];
const [headA = '', waiting = '', rain = ''] = A;
const [headB = '', leave = ''] = B;
const kindsOf = (changes: RescriptChange[]) => changes.map((change) => change.kind);

test('镜头换了场都要问：隔着标题挪动、标题删掉、中间加了标题、标题整个换掉', () => {
  const old = [...A, ...B];
  const moved = follow(old, [headA, waiting, headB, rain, leave]);
  expect(moved.plan.changes).toMatchObject([
    { kind: 'moved', cause: 'heading', to: { sceneId: moved.input.episode.scenes[1]?.id } },
  ]);
  expect(moved.got).toEqual(moved.want);

  const merged = follow(old, [headA, waiting, rain, leave]);
  expect(merged.plan.changes).toMatchObject([{ kind: 'moved', cause: 'heading', old: [4, 5] }]);
  expect(merged.got).toEqual(merged.want);
  expect(merged.after.episode.scenes).toHaveLength(1);

  const parted = follow(A, [headA, waiting, headB, rain]);
  expect(parted.plan.changes).toMatchObject([
    { kind: 'added', choices: ['follow', 'keep', 'own'], joins: [expect.any(String)] },
  ]);
  expect(parted.got).toEqual(parted.want);

  const renamed = follow(old, [...A, '1-2 医院走廊 黄昏 内', leave]);
  expect(renamed.plan.changes).toMatchObject([
    { kind: 'scene', old: [4], next: [4], after: { location: '医院走廊', time: '黄昏，内景' } },
  ]);
  expect(renamed.got).toEqual(renamed.want);
});

test('新的一场里又有新镜头、又有挪进来的镜头，一起问，新镜头排在前面', () => {
  const { plan, got, want } = follow(A, [headA, waiting, headB, '陆沉：是我。', rain]);
  expect(plan.changes).toMatchObject([{ kind: 'added', next: [3, 4], choices: ['keep', 'own'] }]);
  expect(got).toEqual(want);
});

test('标题删掉、前面又加了一个：旧标题写明它后面的镜头在哪里问，不说成没有做成镜头', () => {
  const { plan, got, want } = follow([...A, ...B], [headA, waiting, '1-2 小路 夜 外', rain, leave]);
  expect(kindsOf(plan.changes)).toEqual(['added']);
  expect(plan.unaffected).toEqual([{ old: 4, next: null, reason: 'heading_asked' }]);
  expect(got).toEqual(want);
});

test('换了场又保持原样，再换回旧剧本，不用再问；照着合并之后换回来，要再问一次', () => {
  const old = [...A, ...B];
  const next = [headA, waiting, rain, leave];
  const state = plainEpisode(old);
  const input = inputOf(state, old, next);
  const [change] = planRescript(input).changes;
  const kept = applyRescript(input, [{ key: change?.key ?? '', choice: 'keep' }]);
  const back = inputOf(toEpisode(kept, state.known), next, old, kept.omitted);
  expect(planRescript(back).changes).toEqual([]);

  const merged = follow(old, next);
  const again = inputOf(merged.after, next, old, merged.omitted);
  const plan = planRescript(again);
  expect(kindsOf(plan.changes)).toEqual(['added']);
  const restored = toEpisode(applyRescript(again, followAll(plan)), state.known);
  expect(storyOf(restored.episode)).toEqual(storyOf(state.episode));
});

test('第一个标题删掉，前面没有别的场：不用决定，写明镜头留在原来的场', () => {
  const { plan } = follow(A, [waiting, rain]);
  expect(plan.changes).toEqual([]);
  expect(plan.unaffected).toEqual([{ old: 1, next: null, reason: 'no_heading' }]);
});

test('手工加的镜头，整场合并时一起走；只挪几个时留在原处', () => {
  const old = [...A, ...B];
  const state = plainEpisode(old);
  const [, scene] = state.episode.scenes;
  const [shot] = scene?.shots ?? [];
  if (!scene || !shot) throw new Error('没有镜头');
  scene.shots.push({ ...structuredClone(shot), id: crypto.randomUUID(), lines: [], source: null });
  const input = inputOf(state, old, [headA, waiting, rain, leave]);
  const target = applyRescript(input, followAll(planRescript(input)));
  expect(target.scenes.map((one) => one.shots.length)).toEqual([4]);
  const parted = inputOf(state, old, [headA, waiting, rain, leave, headB]);
  const kept = applyRescript(parted, followAll(planRescript(parted)));
  expect(kept.scenes.map((one) => one.shots.length)).toEqual([3, 1]);
});

test('一个镜头照着的几段到了两场，不能整个挪，只列出来', () => {
  const old = [...A, ...B];
  const state = plainEpisode(old);
  const [scene] = state.episode.scenes;
  const [first, second] = scene?.shots ?? [];
  if (!scene || !first?.source || !second?.source) throw new Error('没有镜头');
  first.source.paragraphs = [2, 3];
  first.source.action = first.action = second.action;
  scene.shots = [first];
  const plan = planRescript(inputOf(state, old, [headA, waiting, headB, rain, leave]));
  expect(plan.changes).toMatchObject([
    { kind: 'moved', problems: ['partial'], choices: ['keep'], shotIds: [first.id] },
  ]);
});

const MIXED = '林晚：“你怎么还在这里？”雨水落下来。';
test('一段里插一句别人的话：只多一句台词，动作不变', () => {
  const { plan, got } = follow(
    [headA, MIXED],
    [headA, '林晚：“你怎么还在这里？”陆沉（小声）：“我在等人。”雨水落下来。'],
  );
  expect(plan.changes).toMatchObject([
    { kind: 'line_added', after: { text: '我在等人。', tone: '小声' }, problems: [] },
  ]);
  expect(got).toEqual([
    ['咖啡馆 夜，内景', ['雨水落下来', '林晚：你怎么还在这里？', '陆沉：我在等人。']],
  ]);
});

test('没有写引号的两个人，只把第二句换给别人：第一句不问，也不会多一个名字', () => {
  for (const [before, after] of [
    ['陆沉：我再等一会儿。', '阿栀：我再等一会儿。'],
    ['陆沉：“我再等一会儿。”', '阿栀：“我再等一会儿。”'],
  ] as const) {
    const first = '林晚：走吧，车要开了。';
    const { plan, got, want } = follow([headA, [first, before]], [headA, [first, after]]);
    expect(kindsOf(plan.changes)).toEqual(['line']);
    expect(got).toEqual(want);
  }
});

test.each([
  ['不认识的称呼隔开的，不知道前一句到哪里为止', '林晚：走吧。', '她看着远处说：再等等。'],
  ['没有写引号的话后面又有一句引号', '林晚：走吧。', '“再等等。”'],
  ['引号里只有一个词，后面还有字', '林晚：“嗯”灯灭了。', '陆沉：“好。”'],
])('一段里几个人的话分不清：%s，整段都不给照新的改，写明原因', (_, first, second) => {
  const old = [headA, ['林晚：走吧。', '陆沉：“好。”']];
  const texts = [headA, `${first}${second}灯又亮了。`];
  const input = inputOf(plainEpisode(old), old.map(plainText), texts);
  const { changes } = planRescript(input);
  expect(changes.length).toBeGreaterThan(0);
  for (const change of changes) {
    expect(change.choices).toEqual(['keep', 'own']);
    expect(change.problems).toEqual(['mixed']);
    // 说不准的时候不给建议，免得主人照着点。
    if (change.kind === 'line') expect(change.after).toEqual(change.before);
  }
});

test.each([
  ['只剩一个字', '林晚：你怎么还在这里？', '林晚：你'],
  ['句首多了称呼', '林晚：你怎么还在这里？', '林晚：陆沉，你怎么还在这里？'],
  ['句尾多了称呼', '林晚：你怎么还在这里？', '林晚：你怎么还在这里？陆沉'],
  ['多了一句，不知道是不是叙述', '林晚：你怎么还在这里？', '林晚：你怎么还在这里？灯灭了。'],
])('照着改之前再检查结果：%s，要主人核对，写好建议', (_, before, after) => {
  const { plan } = follow([headA, before], [headA, after]);
  expect(plan.changes).toMatchObject([
    { kind: 'line', choices: ['keep', 'own'], problems: ['doubtful'] },
  ]);
});

test('一段里两句对调：只问先后，台词和动作一个字不变', () => {
  const words = ['阿栀：“他们找到这里了，不！”', '老周：“他们找到这里了？”', '黑猫一动不动。'];
  const [one, other, rest] = words;
  const { plan, got, want } = follow([headA, words.join('')], [headA, `${other}${one}${rest}`]);
  expect(kindsOf(plan.changes)).toEqual(['line_order']);
  expect(got).toEqual(want);
});

test('看不出新加的话是谁说的时，动作也不给照新的改，写明为什么', () => {
  const next = [headA, '林晚：“你怎么还在这里？”雨水落下来，墙上写着“归鸟站。”灯灭了。'];
  const { changes } = planRescript(inputOf(plainEpisode([headA, MIXED]), [headA, MIXED], next));
  expect(changes.map(({ kind, choices, problems }) => [kind, choices, problems])).toEqual([
    ['line_added', ['keep', 'own'], ['speaker']],
    ['action', ['keep', 'own'], ['mixed']],
  ]);
});

test('一段拆给了几个镜头，段里的先后变了：写明要主人自己挪', () => {
  const old = [headA, '林晚：“你怎么还在这里？”陆沉：“我在等人。”'];
  const state = plainEpisode(old);
  const [scene] = state.episode.scenes;
  const [shot] = scene?.shots ?? [];
  const [first, second] = shot?.source?.lines ?? [];
  if (!scene || !shot?.source || !first || !second) throw new Error('没有镜头');
  const part = (lineId: string) => {
    const copy = structuredClone(shot);
    copy.id = crypto.randomUUID();
    copy.lines = copy.lines.filter((line) => line.id === lineId);
    if (copy.source) copy.source.lines = copy.source.lines.filter((one) => one.lineId === lineId);
    return copy;
  };
  scene.shots = [part(first.lineId), part(second.lineId)];
  const next = [headA, '陆沉：“我在等人。”林晚：“你怎么还在这里？”'];
  const { changes } = planRescript(inputOf(state, old, next));
  expect(changes).toMatchObject([{ kind: 'moved', problems: ['within'], choices: ['keep'] }]);
});

describe('同一个镜头的动作有两处', () => {
  const old = [headA, '雨停了。窗外很亮。', '灯灭了。猫跑了。'];
  const next = [headA, '雨停了。窗外很黑。', '灯灭了。狗跑了。'];
  const action = '雨停了。窗外很亮。\n灯灭了。猫跑了。';
  function setUp() {
    const state = plainEpisode(old);
    const [scene] = state.episode.scenes;
    const [shot] = scene?.shots ?? [];
    if (!scene || !shot?.source) throw new Error('没有镜头');
    shot.action = action;
    shot.source = { ...shot.source, paragraphs: [2, 3], action };
    scene.shots = [shot];
    const input = inputOf(state, old, next);
    const [one, other] = planRescript(input).changes;
    if (one?.kind !== 'action' || other?.kind !== 'action') throw new Error('应该是两处动作');
    const decide = (first: string, second: string | null) =>
      applyRescript(input, [
        { key: one.key, choice: 'own', own: { action: first } },
        second === null
          ? { key: other.key, choice: 'follow' }
          : { key: other.key, choice: 'own', own: { action: second } },
      ]).scenes[0]?.shots[0]?.action;
    return decide;
  }

  test('一处自己写、一处照新的改，都留着', () => {
    expect(setUp()('雨停了。窗外黑得吓人。\n灯灭了。猫跑了。', null)).toBe(
      '雨停了。窗外黑得吓人。\n灯灭了。狗跑了。',
    );
  });
  test('自己写的里面已经一起改好了，不会改两遍', () => {
    const both = '窗外黑得吓人。灯灭了。狗跑了。';
    expect(setUp()(both, null)).toBe(both);
  });
  test('两处都自己写，合在一起；写成一样的就用它', () => {
    const decide = setUp();
    expect(
      decide('雨停了。窗外黑得吓人。\n灯灭了。猫跑了。', '雨停了。窗外很亮。\n灯灭了。狼来了。'),
    ).toBe('雨停了。窗外黑得吓人。\n灯灭了。狼来了。');
    expect(decide('全都重写了。', '全都重写了。')).toBe('全都重写了。');
  });
  test('改到了同一个地方，不会悄悄丢掉一处', () => {
    const decide = setUp();
    expect(() => decide('雨停了。窗外很亮。\n灯灭了。猫睡着了。', null)).toThrow('合不起来');
    expect(() => decide('全都重写了。', null)).toThrow('合不起来');
  });
});

test('新剧本里没有写集名：列出来，默认留着', () => {
  const state = plainEpisode(A);
  state.episode.title = '重逢';
  const titles = { old: { title: '重逢', paragraphs: A }, next: { title: '', paragraphs: A } };
  const input = inputOf(state, titles.old, titles.next);
  expect(planRescript(input).changes).toMatchObject([{ kind: 'title', preset: 'keep', after: '' }]);
  expect(applyRescript(input, []).title).toBe('重逢');
  expect(applyRescript(input, [{ key: 'title', choice: 'follow' }]).title).toBe('');
});

describe('写满 8000 字的一集，比较一次也很快', () => {
  const word = (at: number) => String.fromCharCode(0x4e00 + ((at * 7919) % 18_000));
  const words = (length: number, from = 0) =>
    Array.from({ length }, (_, at) => word(at + from)).join('');
  const withHeading = (paragraphs: string[]) => [headA, ...paragraphs];
  /** 每一段平均分给几个镜头。 */
  function split(paragraphs: string[], parts: number) {
    const state = plainEpisode(paragraphs);
    const [scene] = state.episode.scenes;
    if (!scene) throw new Error('没有场');
    scene.shots = scene.shots.flatMap((shot) => {
      const size = Math.ceil(shot.action.length / parts);
      return Array.from({ length: parts }, (_, at) => {
        const action = shot.action.slice(at * size, (at + 1) * size);
        const source = shot.source && { ...shot.source, action };
        return { ...shot, id: crypto.randomUUID(), action, source };
      });
    });
    return state;
  }
  const long = Array.from({ length: 4 }, (_, at) => words(1900, at * 1900));
  const short = Array.from({ length: 800 }, (_, at) => words(9, at * 9));
  const commas = Array.from(
    { length: 4 },
    (_, at) => `${at}${'啊。'.repeat(440)}甲${'，'.repeat(1000)}乙。`,
  );
  test.each([
    ['四大段各拆成 50 个镜头', long, long.map((text) => `改${text.slice(1, -1)}尾`), 50],
    ['800 段倒过来，每段一个镜头', short, [...short].reverse(), 1],
    ['很长的一串逗号', commas, commas.map((text) => `改。${text.replace('乙', '丙')}`), 1],
  ] as const)('%s', (_, old, next, parts) => {
    const [before, after] = [withHeading([...old]), withHeading([...next])];
    const input = inputOf(split(before, parts), before, after);
    // 机器很忙时不看钟，看用了多少处理器时间。
    const from = process.cpuUsage();
    planRescript(input);
    const { user, system } = process.cpuUsage(from);
    expect((user + system) / 1000).toBeLessThan(3000);
  });
});
