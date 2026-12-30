import { AUTO_LINE } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { nextSpeaker } from '../src/ShotFields.tsx';

const cast = (...ids: string[]) => ids.map((characterId) => ({ characterId, lookId: 'x' }));
const lines = (...ids: string[]) =>
  ids.map((characterId, index) => ({
    id: String(index),
    characterId,
    text: '',
    tone: '',
    offscreen: false,
    pauseMs: 300,
    delivery: AUTO_LINE,
  }));

test.each([
  ['没有台词时是第一个出场的', cast('甲', '乙'), lines(), '甲'],
  ['两人轮换', cast('甲', '乙'), lines('甲'), '乙'],
  ['再换回来', cast('甲', '乙'), lines('甲', '乙'), '甲'],
  ['三人时回到上一个说话的人', cast('甲', '乙', '丙'), lines('甲', '丙'), '甲'],
  ['画外的人也算', cast('甲'), lines('甲', '丁'), '甲'],
  ['只有一个人时还是这个人', cast('甲'), lines('甲'), '甲'],
  ['没有人出场也没有台词', cast(), lines(), undefined],
])('新加一句台词默认由谁说：%s', (_name, people, spoken, expected) => {
  expect(nextSpeaker({ cast: people, lines: spoken })).toBe(expected);
});
