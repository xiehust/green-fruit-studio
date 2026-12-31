import { expect, test } from 'vitest';
import {
  completeEnglish,
  englishSourceOf,
  type ShotEnglish,
  shotEnglishSchema,
  staleSources,
} from '../src/index.ts';

const texts = {
  ...{ action: '林晚推门', cameraPosition: '', lens: '', composition: '', eyeline: '', focus: '' },
};
const around = { time: '雨夜', blocking: '林晚在左' };
const FIRST = { isFirst: true };
const writtenFor = (shot: Parameters<typeof englishSourceOf>[0]): ShotEnglish => ({
  ...{ text: 'She shoves the door open.', sound: 'rain' },
  source: englishSourceOf(shot, around),
});

test('写好英文之后改了景别或者运镜，算对不上：它们不再自动加进提示词，悄悄改了没有人知道', () => {
  const shot = { ...texts, size: 'close', cameraMove: null };
  const english = writtenFor(shot);
  const after = (changes: object) =>
    staleSources(english, englishSourceOf({ ...shot, ...changes }, around), FIRST);
  expect(after({})).toEqual([]);
  expect(after({ size: 'wide' })).toEqual(['size']);
  expect(after({ size: null, cameraMove: 'push_in' })).toEqual(['size', 'cameraMove']);
  // 表单里没有选是空的字，和 null 一样。
  expect(after({ cameraMove: '' })).toEqual([]);
});

test('可以只写声音：没有什么要对；两样都是空的不收', () => {
  const only = { ...writtenFor(texts), text: '' };
  expect(shotEnglishSchema.parse(only)).toEqual(only);
  expect(
    staleSources(only, englishSourceOf({ ...texts, action: '林晚关门' }, around), FIRST),
  ).toEqual([]);
  expect(shotEnglishSchema.safeParse({ ...only, sound: ' ' }).success).toBe(false);
});

test('早先写的英文没有记景别和运镜：照旧能用，读出来也不会多出两样；别的改了照样算对不上', () => {
  const english = writtenFor(texts);
  expect(completeEnglish(english)).toEqual(english);
  expect(Object.keys(completeEnglish(english)?.source ?? {})).not.toContain('size');
  expect(shotEnglishSchema.parse(english)).toEqual(english);
  const now = englishSourceOf({ ...texts, size: 'wide', cameraMove: 'static' }, around);
  expect(staleSources(english, now, FIRST)).toEqual([]);
  expect(staleSources(english, { ...now, action: '林晚关门' }, FIRST)).toEqual(['action']);
});
