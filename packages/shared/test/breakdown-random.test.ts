import {
  applyOperations,
  type BreakdownContent,
  breakdownOperationSchema,
  OperationError,
  readSource,
} from '@green-fruit/shared';
import { expect, test, vi } from 'vitest';
import {
  breakDown,
  check,
  expectSound,
  RANDOM_EPISODES,
  randomOperation,
} from '../../../test/support/breakdowns.ts';
import { createRandom } from '../../../test/support/random.ts';

// 只用 CPU，CI 上的机器慢几倍。
vi.setConfig({ testTimeout: 120_000 });

test('随机连续执行编辑操作：原文都有去处，台词不变，不会改动之前的内容', async () => {
  const counts = new Map<string, number>();
  for (const [index, { paragraphs }] of RANDOM_EPISODES.entries()) {
    const random = createRandom(1000 + index);
    const { source, content: first } = await breakDown(paragraphs);
    expectSound(source, first, [index, 'start']);
    const history = [first];
    const copies = [JSON.stringify(first)];
    for (let step = 0; step < 60; step += 1) {
      const content = history.at(-1) as BreakdownContent;
      const operation = randomOperation(random, source, content);
      // 都是界面能提交的操作。
      breakdownOperationSchema.parse(operation);
      try {
        const next = applyOperations(source, content, [operation]);
        history.push(next);
        copies.push(JSON.stringify(next));
        counts.set(operation.type, (counts.get(operation.type) ?? 0) + 1);
        expectSound(source, next, [index, step, operation]);
        // 同样的操作再做一次，结果完全一样，所以界面可以先显示，再等服务器保存。
        expect(applyOperations(source, content, [operation])).toEqual(next);
      } catch (error) {
        if (!(error instanceof OperationError)) throw error;
      }
    }
    expect(history.map((content) => JSON.stringify(content))).toEqual(copies);
  }
  // 每种操作都真的做成过，不是一直被拒绝。
  expect([...counts.values()].every((count) => count > 10)).toBe(true);
  expect(counts.size).toBe(27);
});

test('没有镜头时，每一段原文都列出来', () => {
  const source = readSource(['1-1 站台 夜 外', '雨。', '陆沉：走吧。', '第二场', '风。']);
  const content: BreakdownContent = {
    title: '',
    nextId: 1,
    scenes: [],
    characters: [],
    props: [],
    skipped: [],
    withoutShot: [],
    notDialogue: [],
    dismissed: [],
  };
  const [first, ...others] = check(source, content);
  expect(first?.code).toBe('no_shots');
  expect(others.map((issue) => issue.paragraphs)).toEqual([[1, 2, 3, 4, 5]]);
});
