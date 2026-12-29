import type { ActiveJob, Stall } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { describeActive, describeAmount, describeTodo } from '../src/home/words.ts';
import { ACTIVITY_LABELS } from '../src/stages.ts';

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
      job: { ...job, kind: 'video', status: 'queued', simulated: false, free: false },
      jobs,
      cents: 250 * jobs,
    });
  expect(todo(1).title).toBe('镜头 3 的视频暂停了');
  expect(todo(8)).toMatchObject({
    title: '镜头 3 等 8 个视频暂停了',
    reason: '占用 20.00 元 · 余额不足',
  });
});

test('供应商暂停的写明是供应商；要确认的镜头已经删掉时，只说去取消', () => {
  const job = {
    ...{ id: 'a', shotId: 'b' as string | null, shotNumber: 3 },
    ...{ text: '', simulated: false, free: false, reference: null, isBusy: false },
  };
  const say = (why: 'paused' | 'confirm', status: 'queued' | 'submitted', shotId: string | null) =>
    describeTodo({
      work: { id: 'w', name: '青果' },
      kind: 'job',
      why,
      problem: '余额不足',
      job: { ...job, kind: 'video', status, shotId },
      jobs: 1,
      cents: 250,
    });
  expect(say('paused', 'submitted', 'b').title).toBe('镜头 3 的视频被供应商暂停了');
  expect(say('confirm', 'queued', 'b').action).toBe('去确认');
  expect(say('confirm', 'queued', null)).toEqual({
    title: '镜头 3 的视频停着，镜头已经删掉，只能取消',
    reason: '占用 2.50 元 · 做出来也没有镜头能选用',
    action: '去取消',
  });
});

test('自己的机器上的任务：不说占用和花了多少，写明能做什么', () => {
  const job = {
    ...{ id: 'a', shotId: 'b', shotNumber: 3, text: '', reference: null, isBusy: false },
    ...{ kind: 'video' as const, status: 'submitted' as const, simulated: false, free: true },
  };
  const say = (why: 'unknown' | 'undelivered' | 'stuck', problem = '') => {
    const { title, reason } = describeTodo({
      ...{ work: { id: 'w', name: '青果' }, kind: 'job', why, problem, job, jobs: 1, cents: 0 },
    });
    return `${title}：${reason}`;
  };
  expect(say('stuck')).toBe('镜头 3 的视频一直没有结果：看看机器，或者结束它');
  expect(say('undelivered')).toBe('镜头 3 的视频已经生成，没有下载好：可以重新下载');
  for (const why of ['unknown', 'undelivered', 'stuck'] as const) {
    expect(say(why, '取消暂时失败')).not.toMatch(/占用|已花|计费|扣费/);
  }
});

test('首页写的进展和列表、记录里一样：没开就是没开，查不到就是查不到', () => {
  const say = (stall: Stall | null) =>
    describeActive({ stall, status: 'submitted', mode: 'realtime', receivedChars: 0 } as ActiveJob);
  expect(say('off')).toBe(ACTIVITY_LABELS.off);
  expect(say('error')).toBe(ACTIVITY_LABELS.stalled);
  expect(say('missing')).toBe(ACTIVITY_LABELS.stalled);
  expect(say(null)).not.toMatch(/没开|查不到/);
});
