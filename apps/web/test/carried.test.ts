import type { BatchItem, BatchOptions, BatchQuote } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { type Carried, carriedAfter } from '../src/batch/carried.ts';

const scope = { kind: 'episode', id: 'e' } as const;
const item = (segmentId: string, what: 'later' | 'video' | 'remake', included = true): BatchItem =>
  ({
    ...{ segmentId, included, videoLater: what === 'later' },
    video: what === 'later' ? null : { remake: what === 'remake' },
  }) as unknown as BatchItem;
const quote = (items: BatchItem[], blocked: string[] = []): BatchQuote =>
  ({ items, blocked: blocked.map((segmentId) => ({ segmentId })) }) as unknown as BatchQuote;
const options: BatchOptions = { scope, candidates: 2, videoModel: 'm', mode: null };
const after = (before: Carried | null, one: BatchQuote, changes: Partial<BatchOptions> = {}) =>
  carriedAfter(before, { ...options, ...changes }, one, '看过的');

test('只配了音的都出过视频之前一直带着，分几次交也一样；在别处做好的不再等', () => {
  const first = after(null, quote([item('1', 'later'), item('2', 'later'), item('3', 'video')]));
  expect(first).toMatchObject({ candidates: 2, videoModel: 'm', waiting: ['1', '2'], exclude: [] });
  const second = after(first, quote([item('1', 'video'), item('2', 'video', false)]));
  expect(second?.waiting).toEqual(['2']);
  expect(after(second, quote([item('2', 'video')]))).toBeNull();
  // 正在别处生成的还没有做完；已经有了的，报价里就没有它。
  expect(after(second, quote([item('4', 'video')], ['2']))?.waiting).toEqual(['2']);
  expect(after(second, quote([item('4', 'video')]))).toBeNull();
  // 这次没有勾视频，看不出来还要不要，先留着。
  expect(after(second, quote([]), { video: false })?.waiting).toEqual(['2']);
});

test('可能过期的也再做：勾着的带到第二步；第一步已经再出过视频的先勾掉，不会又花一次钱', () => {
  const first = after(null, quote([item('1', 'later'), item('2', 'remake')]), {
    remakeExpired: true,
  });
  expect(first).toMatchObject({ remakeExpired: true, waiting: ['1'], exclude: ['2'] });
  // 没有只配音的，就没有第二步。
  expect(after(null, quote([item('2', 'remake')]), { remakeExpired: true })).toBeNull();
});
