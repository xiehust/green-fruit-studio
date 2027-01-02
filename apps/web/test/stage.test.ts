import { cameraSpot, completeStage, isLeftOf, reviewStage, standingIn } from '@green-fruit/previz';
import type { StageContent, StagePerson, StageShot } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import {
  axisOf,
  boundsOf,
  CAMERA_BEYOND,
  cameraAt,
  dragTo,
  type Spot,
} from '../src/stage/top-view.ts';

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
/** 每个镜头的出场都写着两个人。 */
const listed = (shots: readonly StageShot[]) =>
  shots.map(({ shotId }) => ({ shotId, cast: ['甲', '乙'] }));
const isRed = (
  { people, shots }: StageContent,
  own: StageShot,
  infos: { shotId: string; cast: string[] }[] = listed(shots),
) => {
  const axis = axisOf(
    people,
    own,
    infos.find(({ shotId }) => shotId === own.shotId)?.cast ?? [],
    reviewStage({ people, shots, infos }, '16:9'),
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
  expect(reviewStage({ ...stage, infos: listed(shots) }, '16:9').flips).toMatchObject([
    { shotId: '2', flipped: '4' },
  ]);
  expect(shots.slice(1).map((own) => isRed(stage, own))).toEqual([false, false, true]);
});

test('只写了一个人出场的镜头：没有左右可反，不提醒，也不画红的', () => {
  const shots = [shot('1', {}), shot('2', { angle: 170 })];
  const stage = { note: '', people: PEOPLE, shots };
  const infos = [
    { shotId: '1', cast: ['甲', '乙'] },
    { shotId: '2', cast: ['乙'] },
  ];
  expect(reviewStage({ ...stage, infos }, '16:9').flips).toEqual([]);
  expect(shots.map((own) => isRed(stage, own, infos))).toEqual([false, null]);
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
    const { flips, sides } = reviewStage({ people, shots, infos: listed(shots) }, '16:9');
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
  expect(reviewStage({ ...plain, infos: listed(plain.shots) }, '16:9').sides.get('乙 甲')).toEqual({
    left: '甲',
    shotId: '1',
  });
});

test('机位往外拖，越拖越远；往里拖越近；一次拖不出太远', () => {
  for (const angle of [0, 35, -90, 140, 180]) {
    let own = shot('1', { angle, distance: 1.7 });
    // 从最近一直拖到最远，每次松手之后图都跟着重新取。
    for (let step = 0; step < 12; step += 1) {
      const standing = standingIn(PEOPLE, own);
      const bounds = boundsOf(PEOPLE, own, 1.2);
      const at = cameraSpot(own.camera, standing);
      const turned = (angle * Math.PI) / 180;
      const drag = (far: number) =>
        cameraAt(
          dragTo(
            { x: at.x + Math.sin(turned) * far, z: at.z + Math.cos(turned) * far },
            bounds,
            CAMERA_BEYOND,
          ),
          own.camera,
          standing,
        );
      const { distance } = own.camera;
      expect(drag(-0.4).distance, `${angle} 度，${distance} 米`).toBeLessThan(distance);
      const next = drag(0.6);
      expect(next.distance, `${angle} 度，${distance} 米`).toBeCloseTo(distance + 0.6, 1);
      expect(drag(100).distance).toBeLessThan(distance + 12);
      own = { ...own, camera: next };
    }
  }
});
