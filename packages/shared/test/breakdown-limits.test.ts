import {
  applyOperations,
  type BreakdownContent,
  type BreakdownOperation,
  breakdownChangesSchema,
  checkBreakdown,
  DRAFT_DISMISSED_MAX,
  DRAFT_SHOTS_MAX,
  DRAFT_WRITTEN_MAX,
  type IssueCode,
  mentionedNames,
  OPERATION_PARAGRAPHS_MAX,
  OPERATIONS_MAX,
  readSource,
  type ScriptSource,
  SHOT_LINES_MAX,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { breakDown, check, LIMITS, NOTHING_KNOWN } from '../../../test/support/breakdowns.ts';

const isAccepted = (operations: BreakdownOperation[]) =>
  breakdownChangesSchema.safeParse({ version: 1, saveId: crypto.randomUUID(), operations }).success;
const place = (count: number): BreakdownOperation => ({
  type: 'place_paragraphs',
  shotId: 'shot1',
  paragraphs: Array.from({ length: count }, (_, index) => index + 1),
});

test('一次保存的操作个数，和一共涉及的段落数，都有上限', () => {
  const rename: BreakdownOperation = { type: 'edit_title', title: '重逢' };
  expect(isAccepted(Array(OPERATIONS_MAX).fill(rename))).toBe(true);
  expect(isAccepted(Array(OPERATIONS_MAX + 1).fill(rename))).toBe(false);
  expect(isAccepted([place(OPERATION_PARAGRAPHS_MAX)])).toBe(true);
  expect(isAccepted([place(OPERATION_PARAGRAPHS_MAX), place(1)])).toBe(false);
});

test('“不用处理”的编号有长度上限，一份拆分稿里的个数也有', async () => {
  expect(isAccepted([{ type: 'dismiss', key: `location:${'台'.repeat(50)}` }])).toBe(true);
  expect(isAccepted([{ type: 'dismiss', key: 'x'.repeat(200) }])).toBe(false);
  expect(isAccepted([{ type: 'dismiss', key: 'a\0' }])).toBe(false);

  const { source, content } = await breakDown(['陆沉：走吧。']);
  const full = {
    ...content,
    dismissed: Array.from({ length: DRAFT_DISMISSED_MAX }, (_, index) => `name:${index}`),
  };
  // 已经标过的可以再标一次，不会变多。
  const again = applyOperations(source, full, [{ type: 'dismiss', key: 'name:0' }]);
  expect(again.dismissed).toEqual(full.dismissed);
  expect(() => applyOperations(source, full, [{ type: 'dismiss', key: 'name:新的' }])).toThrow(
    '不用处理',
  );
});

const personOf = (index: number) => `甲${String.fromCharCode(0x4e00 + index)}`;

/** 角色、别名、旧称呼、镜头、台词和动作都到上限的拆分稿。 */
function largest({ paragraphs }: ScriptSource): BreakdownContent {
  const nameOf = (index: number) => personOf(index).padEnd(50, '乙');
  const characters = Array.from({ length: 100 }, (_, index) => ({
    id: `character${index}`,
    name: nameOf(index * 11),
    aliases: Array.from({ length: 10 }, (_, at) => ({
      name: nameOf(index * 11 + at + 1),
      confirmed: true,
    })),
    written: Array.from({ length: DRAFT_WRITTEN_MAX }, (_, at) => nameOf(2000 + index * 20 + at)),
    lookId: null,
  }));
  const shots = Array.from({ length: DRAFT_SHOTS_MAX }, (_, index) => {
    // 倒着放，所以先后也都不对。
    const paragraph = paragraphs.length - (index % paragraphs.length);
    const from = Math.floor(index / paragraphs.length) * SHOT_LINES_MAX;
    const words = [...(paragraphs[paragraph - 1] ?? '')].slice(from, from + SHOT_LINES_MAX);
    return {
      id: `shot${100 + index}`,
      durationMs: 3000,
      size: null,
      cameraMove: null,
      action: '甲'.repeat(1000),
      paragraphs: [paragraph],
      // 一个字一句，是最多的。
      lines: words.flatMap((word, at) =>
        word.trim() === ''
          ? []
          : {
              id: `line${10_000 + index * SHOT_LINES_MAX + at}`,
              paragraph,
              start: from + at,
              end: from + at + 1,
              characterId: `character${(index + at) % 100}`,
              tone: '甲'.repeat(100),
              offscreen: false,
            },
      ),
      cast: ['character0'],
    };
  });
  return {
    title: '',
    nextId: 100_000,
    scenes: [{ id: 'scene700', location: '站台', time: '', setting: null, shots }],
    characters,
    props: [],
    skipped: [],
    withoutShot: [],
    notDialogue: [],
    dismissed: [],
  };
}

/** 各种很长的原文，每一种都让程序的某一步要处理的东西最多。 */
const LONG_EPISODES: Record<string, string[]> = {
  只有一段: ['甲'.repeat(8000)],
  一行几个字: Array.from({ length: 4000 }, () => '甲乙'),
  都是台词: Array.from({ length: 1300 }, (_, index) => `${personOf(index % 200)}：走。`),
  每个人都不同: Array.from({ length: 1600 }, (_, index) => `${personOf(index)}：走`),
  都是场次标题: Array.from({ length: 800 }, (_, index) =>
    index % 2 ? `第${index}场 站台${index} 夜 内` : '甲走了。',
  ),
  一行有很多引号: ['甲说：“走。”'.repeat(1100)],
  一行有很多人说话: ['甲一：好。乙二：走。'.repeat(800)],
};

test.each(Object.entries(LONG_EPISODES))(
  '内容到上限的拆分稿，核对和编辑也不会卡住服务；每个办法都能保存：%s',
  (_, paragraphs) => {
    // 看用了多少处理器时间，不看钟：和别的重测试挤在一台机器上时，钟量的是排队。
    const from = process.cpuUsage();
    const source = readSource(paragraphs);
    const content = largest(source);
    const [first] = content.characters;
    const alias = first?.aliases[0]?.name ?? '';
    const issues = checkBreakdown({ source, content, known: NOTHING_KNOWN, limits: LIMITS });
    applyOperations(source, content, [
      ...Array.from({ length: OPERATIONS_MAX - 2 }, (_, index) => ({
        type: 'rename_character' as const,
        characterId: 'character0',
        name: `新名字${index}`,
      })),
      { type: 'remove_character', characterId: 'character99' },
      { type: 'separate_alias', characterId: 'character0', alias },
    ]);
    // 以前要几分钟。
    const { user, system } = process.cpuUsage(from);
    expect((user + system) / 1000).toBeLessThan(8000);

    for (const { options, code } of issues) {
      for (const option of options) {
        if ('operations' in option)
          expect([code, isAccepted(option.operations)]).toEqual([code, true]);
      }
    }
  },
);

test('一场里有很多个场次标题、一段里有很多句没有放好的台词，分几次也能处理完', async () => {
  const headings = Array.from({ length: 60 }, (_, index) => [
    `第${index + 1}场 地方${personOf(index)} 夜 内`,
    '陆沉走了。',
  ]).flat();
  const { source, content } = await breakDown(headings);
  const [kept, ...others] = content.scenes;
  if (!kept) throw new Error('没有场');
  const merged = {
    ...content,
    scenes: [{ ...kept, shots: [kept, ...others].flatMap((scene) => scene.shots) }],
  };
  expect(settle(source, merged, 'scene_spans_headings').scenes).toHaveLength(60);

  const speech = await breakDown([`陆沉：${'“走吧。”他说：'.repeat(50)}`, '陆沉走了。']);
  const without = {
    ...speech.content,
    scenes: speech.content.scenes.map((scene) => ({
      ...scene,
      shots: scene.shots.map((shot) => ({ ...shot, lines: [] })),
    })),
  };
  const [ask] = check(speech.source, without).filter((issue) => issue.code === 'possible_line');
  const [add] = ask?.options ?? [];
  if (!add || !('operations' in add)) throw new Error('没有办法');
  expect(isAccepted(add.operations)).toBe(true);
  applyOperations(speech.source, without, add.operations);
});

/** 一直点第一个办法，直到不再提醒。 */
function settle(source: ScriptSource, start: BreakdownContent, code: IssueCode) {
  let content = start;
  for (let step = 0; step < 10; step += 1) {
    const option = check(source, content).find((issue) => issue.code === code)?.options[0];
    if (!option) return content;
    if (!('operations' in option)) throw new Error('要自己填');
    expect(isAccepted(option.operations)).toBe(true);
    content = applyOperations(source, content, option.operations);
  }
  throw new Error('一直在提醒');
}

test('提到的名字：长的优先，不重叠', () => {
  const names = ['小雨', '小雨点', '雨点', '点', '', '😀'];
  expect([...mentionedNames('小雨点走了，小雨和😀留下', names)]).toEqual(['小雨点', '小雨', '😀']);
  expect([...mentionedNames('下雨点名', names)]).toEqual(['雨点']);
  expect(mentionedNames('没有人', names).size).toBe(0);
});
