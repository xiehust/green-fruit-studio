import { expect, test } from 'vitest';
import {
  type CheckedLine,
  findCutOff,
  isShortLine,
  judgeSpeech,
  splitBySpeaker,
  worstOf,
} from '../src/index.ts';

const line = (changes: Partial<CheckedLine> = {}): CheckedLine => ({
  ...{ lineId: 'a', said: '末班车还有七分钟', missed: '', startMs: 0, endMs: 2000 },
  ...{ total: 8, wrong: 0, wrongInRow: 0, ...changes },
});
const judge = (check: Partial<Parameters<typeof judgeSpeech>[0]> = {}) =>
  judgeSpeech({ lines: [line()], extra: '', alike: 0.78, ...check }, () => '镜头 3 第 1 句');

test('字对得上、像本人才算好；听错一个字不算，连着错两个、多说了话、不像本人的说清楚', () => {
  expect(judge()).toEqual({ verdict: 'ok', problems: [], details: [] });
  expect(judge({ lines: [line({ wrong: 1, wrongInRow: 1, missed: '七' })] }).verdict).toBe('ok');
  expect(judge({ extra: '嗯' }).verdict).toBe('ok');
  // 字都对，也像本人，但是轻得像耳语。
  expect(judge({ lines: [line({ quieterDb: 9 })] }).verdict).toBe('ok');
  expect(judge({ lines: [line({ quieterDb: 10 })] })).toMatchObject({
    ...{ verdict: 'bad', problems: ['镜头 3 第 1 句声音太轻，像耳语'] },
  });
  // 说得太短、量不准的不算不像。
  expect(judge({ alike: null }).verdict).toBe('ok');

  const missed = judge({
    lines: [line({ said: '末班车还有', missed: '七分钟', wrong: 3, wrongInRow: 3 })],
  });
  expect(missed.problems).toEqual(['镜头 3 第 1 句像是漏了字或者说错了']);
  // 台词的内容只写在 details 里。
  expect(missed.problems.join()).not.toContain('七');
  expect(missed.details[0]).toContain('七分钟');
  // 只有一个字的，一声没出、说成别的，都不能算过。
  const shout = line({ said: '', missed: '长', total: 1, wrong: 1, wrongInRow: 1 });
  expect(judge({ lines: [shout], alike: null }).verdict).toBe('bad');
  expect(judge({ lines: [line(), { ...shout, said: '小' }] }).verdict).toBe('bad');
  expect(judge({ lines: [{ ...shout, said: '常', wrong: 0, wrongInRow: 0 }] }).verdict).toBe('ok');
  // 没有汉字的对不了，不能当成核对过。
  const english = line({ said: '', missed: '', total: 0 });
  expect(judge({ lines: [line(), english] })).toMatchObject({
    ...{ verdict: 'unchecked', problems: ['镜头 3 第 1 句没有汉字，听写核对不了'] },
  });
  expect(judge({ lines: [english, shout] }).verdict).toBe('bad');
  expect(['长！', '小', '罢，罢！', '别过去！'].map(isShortLine)).toEqual([
    true,
    true,
    true,
    false,
  ]);
  const scattered = line({ total: 20, wrong: 4, wrongInRow: 1 });
  expect(judge({ lines: [scattered] }).verdict).toBe('bad');
  expect(judge({ extra: '再见了' }).problems).toEqual(['像是多说了台词里没有的话']);
  expect(judge({ alike: 0.649 }).problems[0]).toContain('相似度 0.64，低于 0.65');
  expect(judge({ alike: 0.65 }).verdict).toBe('ok');
  expect(judgeSpeech(null, () => '').verdict).toBe('unchecked');
  expect(worstOf(['ok', 'unchecked', 'bad'])).toBe('bad');
  expect(worstOf(['ok', 'unchecked'])).toBe('unchecked');
});

test('前一个人还没有说完、后一个人就开口的写明是哪几句；同一个人接着说的、只差一点的不算', () => {
  const said = (lineId: string, speakerId: string, startMs: number, endMs: number) => ({
    ...{ lineId, speakerId, startMs, endMs },
  });
  const [first, second] = [said('一', '甲', 500, 2000), said('二', '乙', 1700, 3000)];
  expect(findCutOff([first, second, said('三', '乙', 2000, 4000)])).toEqual([
    { line: first, next: second },
  ]);
  expect(findCutOff([first, { ...second, startMs: 1900 }])).toEqual([]);
  expect(findCutOff([first])).toEqual([]);
});

test('几个人的声音在两句之间的空隙中间换；同一个人接着说的不换；没有空隙的从后一句开口换', () => {
  const said = (speakerId: string, startMs: number, endMs: number) => ({
    speakerId,
    startMs,
    endMs,
  });
  expect(
    splitBySpeaker(
      [
        said('甲', 500, 1500),
        said('甲', 1800, 2000),
        said('乙', 3000, 4000),
        said('甲', 4000, 5000),
      ],
      6000,
    ),
  ).toEqual([said('甲', 0, 2500), said('乙', 2500, 4000), said('甲', 4000, 6000)]);
  expect(splitBySpeaker([said('甲', 500, 1500)], 3000)).toEqual([said('甲', 0, 3000)]);
  expect(splitBySpeaker([], 3000)).toEqual([]);
});
