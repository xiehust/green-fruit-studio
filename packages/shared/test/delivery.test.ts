import { describe, expect, test } from 'vitest';
import {
  AUTO_LINE,
  AUTO_VOICE,
  describeDelivery,
  insertSounds,
  lineDeliverySchema,
  markSounds,
  moveSounds,
  type PlacedSound,
  readMarkedSounds,
  spokenDelivery,
  storedDelivery,
} from '../src/index.ts';

const gasp = (at: number): PlacedSound => ({ at, sound: 'gasp' });

describe('最后怎么念', () => {
  test('一句里设的优先，没有设的照角色的；和原来一样的不写，全都自动时是空的', () => {
    const usual = { speed: 110, pitch: 2, volume: null };
    expect(spokenDelivery('好', AUTO_LINE, AUTO_VOICE)).toEqual({});
    expect(spokenDelivery('好', AUTO_LINE, usual)).toEqual({ speed: 110, pitch: 2 });
    const line = { ...AUTO_LINE, emotion: 'angry' as const, speed: 90, pitch: 0 };
    expect(spokenDelivery('好', line, usual)).toEqual({ emotion: 'angry', speed: 90 });
  });

  test('只存设过的，取值超出范围的不收', () => {
    expect(storedDelivery(AUTO_LINE)).toEqual({});
    expect(storedDelivery({ ...AUTO_LINE, speed: 120, sounds: [gasp(0)] })).toEqual({
      speed: 120,
      sounds: [gasp(0)],
    });
    expect(lineDeliverySchema.parse({})).toEqual(AUTO_LINE);
    for (const wrong of [{ speed: 49 }, { pitch: 13 }, { volume: 0 }, { emotion: 'whisper' }]) {
      expect(lineDeliverySchema.safeParse(wrong).success).toBe(false);
    }
  });
});

describe('插在台词里的声音', () => {
  test.each([
    ['【倒吸一口气】你怎么在这里！', '你怎么在这里！', [gasp(0)]],
    [
      '好，【大笑】【叹气】走吧【轻笑】',
      '好，走吧',
      [
        { at: 2, sound: 'laugh' },
        { at: 2, sound: 'sigh' },
        { at: 4, sound: 'chuckle' },
      ],
    ],
    // 台词里本来就有一样的字。
    ['【叹气】是什么【叹气】', '【叹气】是什么', [{ at: 7, sound: 'sigh' }]],
    ['没有加', '没有加', []],
  ])('%s：读出来放在哪里，写回去一样', (marked, text, sounds) => {
    expect(readMarkedSounds(marked, text)).toEqual(sounds);
    expect(markSounds(text, sounds as PlacedSound[])).toBe(marked);
  });

  test.each([
    ['【大笑】你在哪里', '你怎么在这里'],
    ['【狂笑】你好', '你好'],
    ['你好 【大笑】', '你好'],
  ])('%s：字和原文不一样，或者没有这种声音，不收', (marked, text) => {
    expect(readMarkedSounds(marked, text)).toBeNull();
  });

  test('台词改了字，还在原来那几个字旁边；改短了不会丢，也不切开一个字', () => {
    const text = '你来了，快坐';
    expect(moveSounds(text, '阿栀，你来了，快坐', [gasp(4)])).toEqual([gasp(7)]);
    expect(moveSounds(text, '你来了，快坐下喝茶', [gasp(4)])).toEqual([gasp(4)]);
    expect(moveSounds(text, '你', [gasp(4), gasp(6)])).toEqual([gasp(1), gasp(1)]);
    expect(moveSounds(text, text, [gasp(0), gasp(6)])).toEqual([gasp(0), gasp(6)]);
    expect(insertSounds('好😀吧', [gasp(2)], () => '|')).toBe('好|😀吧');
  });
});

test('用一句话说怎么念，不出现英文', () => {
  expect(describeDelivery(AUTO_LINE)).toBe('');
  const all = {
    ...{ emotion: 'fearful' as const, speed: 120, pitch: -2, volume: 80 },
    sounds: [gasp(0), { at: 2, sound: 'laugh' as const }, { at: 2, sound: 'laugh' as const }],
  };
  expect(describeDelivery(all, '救命')).toBe(
    '害怕，语速 1.2 倍，音高 -2，音量 0.8 倍，开头倒吸一口气，最后大笑 2 次',
  );
});
