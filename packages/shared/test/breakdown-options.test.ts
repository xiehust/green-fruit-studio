import { applyOperations, breakdownOperationSchema, OperationError } from '@green-fruit/shared';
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
vi.setConfig({ testTimeout: 60_000 });

test('每个问题给出的办法都做得了，做完之后这个问题就没有了', async () => {
  const tried = new Set<string>();
  for (const [index, { paragraphs }] of RANDOM_EPISODES.entries()) {
    const random = createRandom(5000 + index);
    const { source, content: first } = await breakDown(paragraphs);
    let content = first;
    for (let step = 0; step < 12; step += 1) {
      const operation = randomOperation(random, source, content);
      try {
        content = applyOperations(source, content, [operation]);
      } catch (error) {
        if (!(error instanceof OperationError)) throw error;
      }
      for (const issue of check(source, content)) {
        for (const option of issue.options) {
          if (!('operations' in option)) continue;
          const where = [index, step, issue.key, option.label];
          for (const one of option.operations) breakdownOperationSchema.parse(one);
          const next = applyOperations(source, content, option.operations);
          expectSound(source, next, where);
          const left = check(source, next).find((one) => one.key === issue.key);
          // 特别长的台词拆开一次还是念不完，会接着提示，但一定短了一些。
          const isShorter = issue.code === 'speech_too_long' && left?.detail !== issue.detail;
          expect([where, left === undefined || isShorter]).toEqual([where, true]);
          tried.add(issue.code);
        }
      }
    }
  }
  expect([...tried].sort()).toEqual(
    [
      'empty_scene',
      'empty_shot',
      'line_order',
      'location_not_in_script',
      'maybe_alias',
      'maybe_same_person',
      'missing_line',
      'name_not_in_script',
      'no_location',
      'no_speaker',
      'over_limit',
      'possible_line',
      'speaker_differs',
      'speaker_not_visible',
      'speech_too_long',
      'uncovered',
      'unusual_duration',
    ].sort(),
  );
});
