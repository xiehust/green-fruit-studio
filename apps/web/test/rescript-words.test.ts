import type { ChangeEffect, RescriptSummary } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { describeEffect, describeSummary } from '../src/rescript/words.ts';

const none = {
  simulated: { reservedCents: 0, settledCents: 0 },
  real: { reservedCents: 0, settledCents: 0 },
};
const effect = (changes: Partial<ChangeEffect>): string[] =>
  describeEffect({
    ...{ takes: 0, candidates: 0, selected: 0, unusable: 0, active: 0, held: 0 },
    redo: { simulated: 0, real: 0 },
    spent: null,
    ...changes,
  });

test('停着的视频写成停着，不写成正在生成', () => {
  const [gone] = effect({ held: 1, spent: none });
  expect(gone).toBe('还有 1 个停着，钱已经占着，删掉之后只能去“生成记录”里处理');
  expect(effect({ held: 2 })).toEqual(['还有 2 个停着，接着做完之后也可能过期']);
  expect(effect({ active: 1, held: 1 })).toEqual([
    '还有 1 个正在生成，做完之后也可能过期',
    '还有 1 个停着，接着做完之后也可能过期',
  ]);
});

test('以前的记录里没有分开数停着的，照样能看', () => {
  const summary = (expiring: RescriptSummary['expiring']): RescriptSummary => ({
    ...{ followed: 1, written: 0, kept: 0, title: null, scenes: [], shots: [] },
    ...{ newCharacters: [], newLocations: [], unusable: { candidates: 0, selected: 0 } },
    redo: { simulated: 0, real: 0 },
    create: { simulated: 0, real: 0 },
    removed: none,
    expiring,
  });
  const old = { takes: 0, candidates: 0, selected: 0, active: 1 };
  expect(describeSummary(summary(old))).toEqual([
    '没有配音和候选会过期',
    '1 个正在生成的，做完之后也可能过期',
  ]);
  expect(describeSummary(summary({ ...old, active: 0, held: 1 }))).toEqual([
    '没有配音和候选会过期',
    '1 个停着的，接着做完之后也可能过期',
  ]);
});

test('用自己部署的模型重做：写明不另外计费，不写成 0 元，也不和花钱的混在一起', () => {
  const again = (redo: ChangeEffect['redo']) => effect({ candidates: 1, redo })[0];
  expect(again({ simulated: 0, real: 0, free: true })).toBe(
    '1 个视频候选会变成可能过期，各重做一次不另外计费',
  );
  expect(again({ simulated: 0, real: 200, free: true })).toContain(
    '约 2.00 元，用自己部署的模型的不另外计费',
  );
  expect(again({ simulated: 0, real: 200 })).toBe(
    '1 个视频候选会变成可能过期，各重做一次约 2.00 元',
  );
});
