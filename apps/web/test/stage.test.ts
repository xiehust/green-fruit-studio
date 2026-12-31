import { cameraSpot, completeStage, isLeftOf, reviewStage, standingIn } from '@green-fruit/previz';
import type { StageContent, StagePerson, StageShot } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import { axisOf, boundsOf, type Spot } from '../src/stage/top-view.ts';

const person = (characterId: string, x: number, facing: number): StagePerson => ({
  ...{ characterId, x, z: 0, facing, height: 1.7, color: 'tan' },
});
const PEOPLE = [person('甲', -0.7, 0), person('乙', 0.7, 180)];
const shot = (shotId: string, camera: Partial<StageShot['camera']>): StageShot => ({
  shotId,
  camera: {
    ...{ aims: ['甲', '乙'], aimHeight: 1, angle: 0, distance: 5, height: 1.3, lens: 35 },
    ...camera,
  },
  actors: [],
});
/** 点在不在四边形里。 */
const isInside = ({ x, z }: Spot, corners: readonly Spot[]) => {
  const signs = corners.map((a, index) => {
    const b = corners[(index + 1) % corners.length] as Spot;
    return Math.sign((b.x - a.x) * (z - a.z) - (b.z - a.z) * (x - a.x));
  });
  return signs.every((one) => one === signs[0]);
};
const isRed = ({ people, shots }: StageContent, own: StageShot) => {
  const axis = axisOf(
    people,
    own,
    reviewStage({ people, shots }, '16:9'),
    boundsOf(people, own, 1.2),
  );
  return axis && isInside(cameraSpot(own.camera, standingIn(people, own)), axis.wrong);
};

test('提醒左右反了的镜头，机位一定在红的那一边；没有反的一定不在。标准是最早看得清两个人的镜头', () => {
  // 第一个镜头从背后只拍一个人，不能拿它当标准。
  const shots = [
    shot('1', { aims: ['甲'], angle: 180, distance: 1.2, lens: 85, aimHeight: 1.5 }),
    shot('2', {}),
    shot('3', { angle: -40 }),
    shot('4', { angle: 170 }),
  ];
  const stage = { note: '', people: PEOPLE, shots };
  expect(reviewStage(stage, '16:9').flips).toMatchObject([{ shotId: '2', flipped: '4' }]);
  expect(shots.slice(1).map((own) => isRed(stage, own))).toEqual([false, false, true]);
});

test('随便怎么摆，提醒和红的那一边都对得上', () => {
  let seed = 7;
  const random = (from: number, to: number) => {
    seed = (seed * 48271) % 2147483647;
    return from + (seed / 2147483647) * (to - from);
  };
  let flipped = 0;
  for (let round = 0; round < 300; round += 1) {
    const people = [person('甲', random(-2, 2), 0), person('乙', random(-2, 2), 180)].map(
      (one) => ({ ...one, z: random(-1.5, 1.5) }),
    );
    const shots = Array.from({ length: 5 }, (_, index) =>
      shot(String(index), {
        aims: [['甲', '乙'], ['甲'], ['乙']][Math.floor(random(0, 3))] ?? [],
        angle: random(-180, 180),
        distance: random(1.2, 6),
      }),
    );
    const { flips, sides } = reviewStage({ people, shots }, '16:9');
    if (sides.size === 0) continue;
    for (const own of shots) {
      const flip = flips.find((one) => one.flipped === own.shotId);
      if (!flip) continue;
      flipped += 1;
      expect([round, own.shotId, isRed({ note: '', people, shots }, own)]).toEqual([
        ...[round, own.shotId, true],
      ]);
      expect(flip.byCamera).toBe(true);
    }
  }
  expect(flipped).toBeGreaterThan(50);
});

test('从正面看，站在左边的在左边', () => {
  const [a, b] = PEOPLE as [StagePerson, StagePerson];
  expect(isLeftOf(a, b, { x: 0, z: 5 })).toBe(true);
  expect(isLeftOf(a, b, { x: 0, z: -5 })).toBe(false);
  const plain = completeStage(null, {
    shots: [{ shotId: '1', size: 'wide', cast: ['甲', '乙'] }],
    aspectRatio: '16:9',
  });
  expect(reviewStage(plain, '16:9').sides.get('乙 甲')).toEqual({ left: '甲', shotId: '1' });
});
