import { expect, test } from 'vitest';
import { describeAmount, describeTodo } from '../src/home/words.ts';

test('作品卡片上的金额：还在占用的写明是占用，不说成花掉的', () => {
  const amount = (reservedCents: number, settledCents: number) =>
    describeAmount({ reservedCents, settledCents });
  expect(amount(0, 0)).toBe('');
  expect(amount(0, 500)).toBe('5.00 元');
  expect(amount(250, 0)).toBe('占用 2.50 元');
  expect(amount(250, 500)).toBe('7.50 元，其中占用 2.50 元');
});

test('因为同一个原因暂停的合成一件，写明一共几个、占用多少', () => {
  const job = {
    id: 'a',
    kind: 'video',
    status: 'queued',
    shotId: 'b',
    shotNumber: 3,
    text: '',
    reference: null,
    isBusy: false,
  };
  const todo = (jobs: number) =>
    describeTodo({
      work: { id: 'w', name: '青果' },
      kind: 'job',
      why: 'paused',
      problem: '余额不足',
      job: { ...job, kind: 'video', status: 'queued', simulated: false },
      jobs,
      cents: 250 * jobs,
    });
  expect(todo(1).title).toBe('镜头 3 的视频暂停了');
  expect(todo(8)).toMatchObject({
    title: '镜头 3 等 8 个视频暂停了',
    reason: '占用 20.00 元 · 余额不足',
  });
});
