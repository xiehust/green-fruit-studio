import { readAnswer } from '@green-fruit/models';
import {
  applyOperations,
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
import {
  correctAnswer,
  MARKED_SCRIPTS,
  type MarkedScript,
} from '../../../test/support/marked-scripts.ts';
import { createRandom } from '../../../test/support/random.ts';

// 只用 CPU，CI 上的机器慢几倍。
vi.setConfig({ testTimeout: 120_000 });

/** 粗心的模型：不管有没有动作和叙述，都把冒号后面整个当成台词。 */
function careless(script: MarkedScript) {
  const source = readSource(script.lines.map(({ t }) => t));
  const answer = correctAnswer(script);
  for (const { shots } of answer.scenes) {
    for (const shot of shots) for (const line of shot.lines) line.quote = null;
  }
  return { source, content: readAnswer(source, '', answer).content };
}

test('每个问题给出的办法都做得了，做完之后这个问题就没有了', async () => {
  const tried = new Set<string>();
  const drafts = [
    ...(await Promise.all(RANDOM_EPISODES.map(({ paragraphs }) => breakDown(paragraphs)))),
    ...Object.values(MARKED_SCRIPTS).map(careless),
  ];
  for (const [index, { source, content: first }] of drafts.entries()) {
    const random = createRandom(5000 + index);
    let content = first;
    for (let step = 0; step < 8; step += 1) {
      const operation = randomOperation(random, source, content);
      try {
        content = applyOperations(source, content, [operation]);
      } catch (error) {
        if (!(error instanceof OperationError)) throw error;
      }
      for (const issue of check(source, content)) {
        // 合在一起问的，每一段单独的办法也试一遍。
        for (const option of [
          ...issue.options,
          ...(issue.items ?? []).flatMap((one) => one.options),
        ]) {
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
      'absent_in_action',
      'alias_unconfirmed',
      'empty_scene',
      'empty_shot',
      'left_in_action',
      'line_order',
      'location_differs',
      'location_not_in_script',
      'maybe_alias',
      'maybe_same_person',
      'missing_line',
      'name_not_in_script',
      'no_location',
      'no_speaker',
      'over_limit',
      'scene_spans_headings',
      'shot_order',
      'too_short',
      'uneven_duration',
      'possible_line',
      'speaker_differs',
      'speaker_not_visible',
      'speech_too_long',
      'uncovered',
      'without_shot',
      'aside_in_line',
      'not_dialogue',
      'outside_quotes',
      'unusual_duration',
    ].sort(),
  );
});
