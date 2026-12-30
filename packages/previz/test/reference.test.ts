import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ACTION_NAMES, CAMERA_OPTIONS, COLORS, ITEM_KINDS } from '../src/vocabulary.ts';
import { make } from './support.ts';

vi.setConfig({ testTimeout: 60_000 });
const guide = readFileSync(
  join(
    import.meta.dirname,
    '../../../plugins/green-fruit/skills/green-fruit-studio/references/previz.md',
  ),
  'utf8',
);
const [example = '', joints = ''] = [...guide.matchAll(/```js\n([\s\S]*?)```/g)].map(
  ([, code]) => code ?? '',
);

test('说明里的例子真的能用，没有出画', async () => {
  const { notes, people, beats } = await make(example, 5);
  expect(people.map(({ name }) => name)).toEqual(['孙悟空', '白骨精']);
  expect(beats).toHaveLength(3);
  // 白骨精一开始在画面外面，等孙悟空冲过去才看到。
  expect(notes.filter((note) => !note.startsWith('白骨精'))).toEqual([]);
  await make(`${example}\n${joints}`, 5);
});

test('能用的词都写在说明里', () => {
  const words = [
    ...ACTION_NAMES,
    ...CAMERA_OPTIONS,
    ...ITEM_KINDS,
    ...['box', 'wall', 'slope', 'stairs', 'rock', 'rocks', 'tree', 'pole', 'item', 'beat'],
    ...['leftLeg', 'rightArm', 'weapon', 'shake', 'grow', 'fall', 'against', 'amount'],
  ];
  // 灰的几种给场景用，不写也行。
  const colors = Object.keys(COLORS).filter(
    (name) => !['grey', 'light', 'dark', 'bone'].includes(name),
  );
  expect([...words, ...colors].filter((word) => !new RegExp(`\\b${word}\\b`).test(guide))).toEqual(
    [],
  );
});

test('说明里写到的每种写法都跑得通', async () => {
  const uses = `
    const a = person('甲', { color: 'red', at: [-1, 0], face: 'camera' }); const b = person('乙', { at: [1, 0], face: 'left' })
    const c = person('丙', { at: [3, 0], face: 90 })
    a.walk([0, 1], b, { gap: 0.6 }); a.sneak([1, 1.5], [0, 1], { via: [[-1, 1]], face: b }); a.jump([2, 2.6], { up: 0.5, flip: 'back' })
    a.turn([3, 3.3], 'away'); a.look([3, 3.4], b); a.look([3.6, 4], [0, 2, 0]); a.look([4.5, 5])
    b.crouch([1, 1.4], { depth: 0.6 }); b.kneel([1.5, 2], { both: true }); b.sit([2.1, 2.5], { height: 0.4 }); b.stand([2.6, 3]); b.fall([4, 4.5], { to: 'front' })
    b.punch([3, 3.4], 'hook', { hand: 'left', at: a.head }); b.kick([3.4, 3.9], { leg: 'left', height: 0.8, style: 'side' }); b.hit([0.2, 0.6], { from: 'back', amount: 0.5 })
    const jar = item('jar', { at: [3.4, 0] }); c.take([0, 0.8], jar); c.give([1, 1.8], b); b.throw([2, 2.6], [2, 0, 2], { up: 1 }); c.hold('blade'); c.swing([2, 3], 'spin', { amount: 0.8 }); a.swing([3.4, 4], 'left', { against: b }); c.drop([4, 5])
    c.point([3, 3.5], a); c.reach([3.6, 4], jar, { hands: 1 })
    slope([4, 0], [6, 1, 0], { width: 2 }); stairs([-4, 0], [-2, 1, 0], { width: 1, steps: 5 }); tree([5, -3], { height: 3 }).move([2, 3], { fall: 'left' }); wall([-5, -4], [5, -4], { height: 2, color: 'light' })
    box([5, 2], { size: [2, 1, 1], turn: 30, color: 'blue' }).move([1, 3], { to: [2, 3], turn: 90 }); pole([0, 0, -1], [2, 2, -1], { width: 0.1 }).move([0, 1], { grow: 1 }); rock([4, -2], { size: [2, 1, 1] })
    camera(1, { look: [a, b], at: [0, 2, 6], lens: 24, roll: 5 }).to([1, 2], { look: { at: a, up: 0.4 }, angle: 10, distance: 5, height: 1 }).shake([3, 4], 0.5)
    for (const { start, end } of shots) beat([start, end], '几个人')`;
  const { track } = await make(uses, 5);
  expect(track.motion.every(Number.isFinite)).toBe(true);
  expect(track.camera.every(Number.isFinite)).toBe(true);
});
