import { expect, test } from 'vitest';
import { firstStage, fitTiles, toggled, withNew } from '../src/shot/tiles.ts';

const room = { width: 566, height: 600, gap: 14, below: 60 };

test('竖屏的横着排，横屏的竖着排，画面都尽量大，不会超出地方', () => {
  expect(fitTiles({ ...room, count: 3, ratio: 9 / 16 }).columns).toBe(3);
  expect(fitTiles({ ...room, count: 2, ratio: 16 / 9 }).columns).toBe(1);
  for (const ratio of [9 / 16, 16 / 9]) {
    for (let count = 1; count <= 6; count += 1) {
      const { columns, width } = fitTiles({ ...room, count, ratio });
      const rows = Math.ceil(count / columns);
      expect(columns * width + (columns - 1) * room.gap).toBeLessThanOrEqual(room.width);
      expect(rows * (width / ratio + room.below) + (rows - 1) * room.gap).toBeLessThanOrEqual(
        room.height + 1,
      );
      expect(width).toBeGreaterThan(100);
    }
  }
});

const choices = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, expired: id === 'e' }));

test('刚打开时先放选用的，再放新的、没有过期的', () => {
  expect(firstStage(choices, 'a')).toEqual({
    side: ['a', 'd', 'c'],
    single: ['a'],
    overlay: ['a', 'd'],
  });
  expect(firstStage(choices, null).side).toEqual(['d', 'c', 'b']);
  expect(firstStage([], null)).toEqual({ side: [], single: [], overlay: [] });
});

test('又生成好一个：有空位才放上来，不换掉正在看的', () => {
  const two = firstStage(choices.slice(0, 2), null);
  expect(two.side).toEqual(['b', 'a']);
  const three = withNew(two, ['a', 'b', 'c']);
  expect(three).toEqual({ side: ['b', 'a', 'c'], single: ['b'], overlay: ['b', 'a'] });
  expect(withNew(three, ['a', 'b', 'c', 'd']).side).toEqual(['b', 'a', 'c']);
});

test('拿下去的不会因为又来了新的而自己回来', () => {
  const stage = toggled(firstStage(choices.slice(0, 3), null), 'side', 'a');
  expect(stage.side).toEqual(['c', 'b']);
  // a 在“单个”和“重叠”里也没有放着，但它不是新来的。
  expect(withNew(stage, ['a', 'b', 'c', 'd'], ['a', 'b', 'c']).side).toEqual(['c', 'b', 'd']);
});

test('点一下换进来，满了换掉最早放的；至少留一个', () => {
  const stage = firstStage(choices, null);
  expect(toggled(stage, 'side', 'a').side).toEqual(['c', 'b', 'a']);
  expect(toggled(stage, 'overlay', 'a').overlay).toEqual(['c', 'a']);
  expect(toggled(stage, 'single', 'a').single).toEqual(['a']);
  const one = { ...stage, side: ['a'] };
  expect(toggled(one, 'side', 'a')).toBe(one);
  expect(toggled(stage, 'overlay', 'd')).toBe(stage);
});
