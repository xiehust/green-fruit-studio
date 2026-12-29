import { expect, test } from 'vitest';
import { dropIndex, type LayoutInput, layoutCanvas, shotToward } from '../src/canvas/layout.ts';

const shot = (id: string, segmentId = id, lookIds = ['zhi']) => ({ id, segmentId, lookIds });
const input = (scenes: LayoutInput['scenes'], changes: Partial<LayoutInput> = {}): LayoutInput => ({
  scenes,
  references: [
    { kind: 'look', id: 'zhi' },
    { kind: 'look', id: 'lu' },
    { kind: 'location', id: 'station' },
    { kind: 'location', id: 'cabin' },
  ],
  hasScript: true,
  landscape: false,
  paneWidth: 1276,
  ...changes,
});
const scene = (id: string, locationId: string, shots: LayoutInput['scenes'][number]['shots']) => ({
  id,
  locationId,
  shots,
});
const many = (count: number, prefix = '') =>
  Array.from({ length: count }, (_, index) => shot(`${prefix}${index + 1}`));

const overlaps = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('镜头都在自己的场里，按先后排，谁也不压着谁；场从上往下排', () => {
  for (const landscape of [false, true]) {
    for (const paneWidth of [600, 876, 1036, 1276, 2400]) {
      const scenes = [
        scene('a', 'station', many(15, 'a')),
        scene('b', 'cabin', []),
        scene('c', 'station', many(3, 'c')),
      ];
      const layout = layoutCanvas(input(scenes, { landscape, paneWidth }));
      expect(layout.shots.map(({ id }) => id)).toEqual(
        scenes.flatMap(({ shots }) => shots.map(({ id }) => id)),
      );
      for (const [index, one] of layout.shots.entries()) {
        const frame = layout.scenes.find(({ id }) => id === one.sceneId)?.box;
        expect(frame && one.box.x >= frame.x && one.box.y >= frame.y).toBe(true);
        expect(frame && one.box.x + one.box.width <= frame.x + frame.width).toBe(true);
        expect(frame && one.box.y + one.box.height <= frame.y + frame.height).toBe(true);
        for (const other of layout.shots.slice(index + 1)) {
          expect(overlaps(one.box, other.box)).toBe(false);
        }
      }
      const boxes = [layout.script, ...layout.references.map(({ box }) => box)];
      boxes.push(...layout.scenes.map(({ box }) => box));
      for (const [index, box] of boxes.entries()) {
        for (const other of boxes.slice(index + 1)) expect(overlaps(box, other)).toBe(false);
        expect(box.x + box.width).toBeLessThanOrEqual(layout.width);
        expect(box.y + box.height).toBeLessThanOrEqual(layout.height);
      }
    }
  }
});

test('画布越宽，一行放得越多，但不会比最长的一场还宽', () => {
  const columns = (paneWidth: number, count: number) => {
    const { shots } = layoutCanvas(input([scene('a', 'station', many(count))], { paneWidth }));
    return shots.filter(({ box }) => box.y === shots[0]?.box.y).length;
  };
  expect(columns(1276, 15)).toBeGreaterThan(columns(900, 15));
  expect(columns(4000, 5)).toBe(5);
  // 场的标题栏要放得下，所以再窄也有四个的宽度。
  expect(columns(300, 15)).toBe(4);
});

test('接口只有这一场用到的定稿，先后和左边一列一样', () => {
  const layout = layoutCanvas(
    input([
      scene('a', 'station', [shot('1'), shot('2', '2', ['lu', 'zhi'])]),
      scene('b', 'cabin', [shot('3', '3', [])]),
    ]),
  );
  const ports = layout.scenes.map((one) => one.ports.map(({ key }) => key));
  expect(ports).toEqual([
    ['script', 'look:zhi', 'look:lu', 'location:station'],
    ['script', 'location:cabin'],
  ]);
  const byHand = layoutCanvas(input([scene('a', 'station', [shot('1')])], { hasScript: false }));
  expect(byHand.scenes[0]?.ports.map(({ key }) => key)).toEqual(['look:zhi', 'location:station']);
  for (const { box, ports: own } of layout.scenes) {
    for (const { y } of own) expect(y > box.y && y < box.y + box.height).toBe(true);
  }
});

test('合成一段的镜头外面有框，换行时每行一个；单独的镜头没有', () => {
  const shots = [shot('1'), shot('2', 's'), shot('3', 's'), shot('4', 's'), shot('5', 's')];
  const layout = layoutCanvas(input([scene('a', 'station', shots)], { paneWidth: 300 }));
  const [segment, ...others] = layout.segments;
  expect(others).toEqual([]);
  expect(segment).toMatchObject({ id: 's', shotIds: ['2', '3', '4', '5'] });
  expect(segment?.boxes).toHaveLength(2);
  for (const id of segment?.shotIds ?? []) {
    const box = layout.shots.find((one) => one.id === id)?.box;
    expect(segment?.boxes.filter((frame) => box && overlaps(frame, box))).toHaveLength(1);
  }
  const first = layout.shots[0]?.box;
  expect(segment?.boxes.some((frame) => first && overlaps(frame, first))).toBe(false);
});

test('方向键：左右按先后走，能走到别的场；上下走到邻近一行里最近的；到头了就不动', () => {
  const { shots } = layoutCanvas(
    input([scene('a', 'station', many(6, 'a')), scene('b', 'cabin', many(2, 'b'))], {
      paneWidth: 300,
    }),
  );
  // 一行四个：a1 a2 a3 a4 / a5 a6 / b1 b2
  const walk = (from: string, ...keys: string[]) =>
    keys.reduce<string | undefined>((at, key) => at && shotToward(shots, at, `Arrow${key}`), from);
  expect(walk('a6', 'Right')).toBe('b1');
  expect(walk('b1', 'Left')).toBe('a6');
  expect(walk('a2', 'Down')).toBe('a6');
  expect(walk('a4', 'Down')).toBe('a6');
  expect(walk('a5', 'Down')).toBe('b1');
  expect(walk('b2', 'Up', 'Up')).toBe('a2');
  expect(walk('a1', 'Left')).toBeUndefined();
  expect(walk('a1', 'Up')).toBeUndefined();
  expect(walk('b2', 'Down')).toBeUndefined();
  expect([shotToward(shots, 'a3', 'Home'), shotToward(shots, 'a3', 'End')]).toEqual(['a1', 'b2']);
  expect(shotToward(shots, 'a3', 'x')).toBeUndefined();
});

test('拖到哪里：离哪个位置最近就排到哪里，拖到一行后面的空处也算最后一个', () => {
  const { shots } = layoutCanvas(input([scene('a', 'station', many(6))], { paneWidth: 300 }));
  for (const [index, { box }] of shots.entries()) {
    expect(dropIndex(shots, { x: box.x + 30, y: box.y - 20 })).toBe(index);
  }
  const last = shots[5]?.box;
  expect(dropIndex(shots, { x: (last?.x ?? 0) + 300, y: last?.y ?? 0 })).toBe(5);
});
