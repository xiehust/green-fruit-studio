import type { SegmentStanding, StandingSource } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { BLOCKING_SENT, describeStanding, isInEnglish } from '../src/stage/standing.ts';

const say = (
  source: StandingSource,
  own: Partial<SegmentStanding> = {},
  where: Partial<Parameters<typeof describeStanding>[1]> = {},
) =>
  describeStanding(
    { source, inEnglish: [], blocking: '阿栀在左侧，朝右。', opening: null, ...own },
    { shotId: '1', first: null, hasCast: true, ...where },
  );
const ALL = Object.keys(BLOCKING_SENT) as StandingSource[];

test('舞台页：每种情况说的都不一样，说得出站位照什么', () => {
  expect(new Set(ALL.map((source) => say(source))).size).toBe(ALL.length);
  expect(say('text')).toContain('站位只用“开场站位”这句话告诉它：“阿栀在左侧，朝右。”');
  expect(say('textAndEnglish')).toMatch(/“阿栀在左侧，朝右。”还有英文的拍摄说明/);
  expect(say('english')).toContain('站位照英文的拍摄说明，“开场站位”那句中文这一次不发');
  expect(say('opening', { opening: 2 })).toContain('选好的开场图（第 2 张）开始拍');
  expect(say('previz')).toContain('站位照白模');
  expect(say('empty')).toContain('谁站哪里没有告诉模型');
  expect(say('text', { blocking: '长'.repeat(200) })).toContain(`“${'长'.repeat(80)}…”`);
});

test('英文写好了、“开场站位”空着：照英文，不说没有告诉模型，也不劝人去填', () => {
  for (const text of [say('englishOnly', { blocking: '' }), BLOCKING_SENT.englishOnly]) {
    expect(text).toContain('站位照英文的拍摄说明，那里没写的由模型自己定');
    expect(text).toContain('空着就行');
    expect(text).not.toMatch(/没有告诉|才会告诉/);
  }
  // 用着英文的，都写明改了那句英文会对不上。
  for (const source of ALL.filter(isInEnglish)) {
    expect(BLOCKING_SENT[source]).toContain('英文就对不上了');
  }
});

test('合成一段的后面几个镜头：自己有英文的照自己的，没有的说明站哪里没有发', () => {
  const second = { shotId: '2', first: 7 };
  expect(say('text', {}, second)).toBe(
    '它和镜头 7 合成一段拍，只发镜头 7 的“开场站位”，这个镜头站哪里不发。',
  );
  for (const source of ['textAndEnglish', 'english', 'englishOnly', 'empty'] as const) {
    expect(say(source, { inEnglish: ['1', '2'] }, second)).toContain('照它自己的英文的拍摄说明');
  }
  expect(say('englishOnly', { inEnglish: ['1'] }, second)).toContain('没有告诉模型，由它自己定');
  // 照白模、照开场图的是整段。
  expect(say('previz', { inEnglish: ['2'] }, second)).toBe(say('previz'));
});

test('没有人出场的，没有站位要说', () => {
  for (const source of ['empty', 'englishOnly'] as const) {
    expect(say(source, {}, { hasCast: false })).toContain('没有人出场');
  }
});
