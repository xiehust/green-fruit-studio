import {
  applyOperations,
  type BreakdownContent,
  type BreakdownOperation,
  breakdownChangesSchema,
  checkBreakdown,
  DRAFT_DISMISSED_MAX,
  mentionedNames,
  OPERATION_PARAGRAPHS_MAX,
  OPERATIONS_MAX,
  readSource,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { breakDown, LIMITS, NOTHING_KNOWN } from '../../../test/support/breakdowns.ts';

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

/** 角色、别名、镜头和动作都到上限的拆分稿。 */
function largest(): BreakdownContent {
  const nameOf = (index: number) => `甲${String.fromCharCode(0x4e00 + index)}`.padEnd(50, '乙');
  const characters = Array.from({ length: 100 }, (_, index) => ({
    id: `character${index}`,
    name: nameOf(index * 11),
    aliases: Array.from({ length: 10 }, (_, at) => ({
      name: nameOf(index * 11 + at + 1),
      confirmed: true,
    })),
    lookId: null,
  }));
  const shots = Array.from({ length: 500 }, (_, index) => ({
    id: `shot${100 + index}`,
    durationMs: 3000,
    size: null,
    cameraMove: null,
    action: '甲'.repeat(1000),
    paragraphs: [1],
    lines: [],
    cast: ['character0'],
  }));
  return {
    title: '',
    nextId: 1000,
    scenes: [{ id: 'scene700', location: '站台', time: '', setting: null, shots }],
    characters,
    props: [],
    skipped: [],
    dismissed: [],
  };
}

test('内容到上限的拆分稿，核对、改名和分开别名也不会卡住服务', () => {
  const source = readSource(['甲'.repeat(8000)]);
  const content = largest();
  const [first] = content.characters;
  const alias = first?.aliases[0]?.name ?? '';
  const started = performance.now();
  checkBreakdown({ source, content, known: NOTHING_KNOWN, limits: LIMITS });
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
  expect(performance.now() - started).toBeLessThan(8000);
});

test('提到的名字：长的优先，不重叠', () => {
  const names = ['小雨', '小雨点', '雨点', '点', '', '😀'];
  expect([...mentionedNames('小雨点走了，小雨和😀留下', names)]).toEqual(['小雨点', '小雨', '😀']);
  expect([...mentionedNames('下雨点名', names)]).toEqual(['雨点']);
  expect(mentionedNames('没有人', names).size).toBe(0);
});
