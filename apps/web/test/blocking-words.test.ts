import type { StandingSource } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { blockingTitle, describeBlocking, suggestsBlocking } from '../src/shot/blocking-words.ts';

const plain = (standing: StandingSource | null) => ({ standing, hasEnglish: false });
const ENGLISH = ['textAndEnglish', 'english', 'englishOnly'] as const;

test('英文写好了、“开场站位”空着：写明站位照英文，不劝人去填，也不说没有告诉模型', () => {
  const state = { standing: 'englishOnly' as const, hasEnglish: true };
  expect(describeBlocking(state)).toMatch(/站位照英文的拍摄说明.*空着就行/);
  expect(describeBlocking(state)).not.toMatch(/才会告诉|没有告诉/);
  expect(blockingTitle(state)).toBe('开场站位（空着就行，站位照英文的拍摄说明）');
  expect(suggestsBlocking(state, 3)).toBe(false);
});

test('写好了英文的都提醒：改了这里，英文就对不上；现在的模型不看英文也一样', () => {
  const warns = '英文的拍摄说明就和它对不上了';
  for (const standing of ENGLISH) expect(describeBlocking(plain(standing))).toContain(warns);
  for (const standing of ['empty', 'text', 'previz', null] as const) {
    expect(describeBlocking({ standing, hasEnglish: true })).toContain(warns);
    expect(describeBlocking(plain(standing))).not.toContain(warns);
    expect(blockingTitle({ standing, hasEnglish: true })).not.toContain('建议填写');
  }
});

test('没有英文的照旧：两人以上同场建议填；照白模、照开场图的写明这里写的不发', () => {
  expect(blockingTitle(plain('empty'))).toContain('两人以上同场时建议填写');
  expect([1, 2].map((cast) => suggestsBlocking(plain('empty'), cast))).toEqual([false, true]);
  expect(describeBlocking(plain('text'))).toBe('拍的时候，这句话会发给模型。');
  for (const standing of ['previz', 'opening'] as const) {
    expect(describeBlocking(plain(standing))).toContain('这里写的不发给模型');
  }
});
