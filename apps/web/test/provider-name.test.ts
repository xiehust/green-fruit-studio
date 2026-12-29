import { expect, test } from 'vitest';
import { suggestName } from '../src/models/describe.ts';

test('添加供应商时先填好名称，和已有的不重复', () => {
  const suggest = (...names: string[]) =>
    suggestName(
      'anthropic',
      names.map((name) => ({ name })),
    );
  expect(suggest()).toBe('Claude');
  expect(suggest('Sand.ai')).toBe('Claude');
  expect(suggest('claude')).toBe('Claude 2');
  expect(suggest('Claude', 'Claude 2')).toBe('Claude 3');
});
