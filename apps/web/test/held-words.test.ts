import { expect, test } from 'vitest';
import { describeCancellation } from '../src/generate/held-words.ts';

const NOTHING = {
  ...{ cancelled: 0, submitting: 0, submitted: 0, submittedCents: 0, unknown: 0, ended: 0 },
  held: {
    jobs: [],
    atVendor: { jobs: 0, cents: 0, elsewhere: 0 },
    confirmCents: 0,
    fingerprint: null,
  },
};
const say = (changes: Partial<typeof NOTHING>) => describeCancellation({ ...NOTHING, ...changes });

test('全部取消了，只说取消了几个', () => {
  expect(say({ cancelled: 5 })).toEqual(['取消了 5 个，预算已经释放。']);
});

test('没有取消到的，每一种都写明几个、钱会不会花', () => {
  expect(say({ submitted: 1, submittedCents: 250 })).toEqual([
    '一个都没有取消到。',
    '1 个已经交上去了，取消不了，花费照算，一共 2.50 元。',
  ]);
  expect(say({ cancelled: 2, submitting: 1, unknown: 1, ended: 3 })).toEqual([
    '取消了 2 个，预算已经释放。',
    '1 个正好在提交，已经记下要取消：没有交成就取消，交成了会照常生成并扣费，弄不清的会请你决定。',
    '1 个不确定有没有交上去、有没有扣费，在下面“等你处理”里。',
    '3 个之前已经取消，或者没有做成。',
  ]);
});
