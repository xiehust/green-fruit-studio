import {
  STAGE_ITEMS,
  STAGE_PEOPLE_MAX,
  STAGE_POSES,
  type StagePerson,
  type StageShot,
} from '@green-fruit/shared';
import { expect, test } from 'vitest';
import {
  completeStage,
  decodeTrack,
  encodeTrack,
  reviewStage,
  seenIn,
  spotsOf,
  stageTrack,
  VocabularyError,
} from '../src/index.ts';

const person = (characterId: string, x: number, facing: number): StagePerson => ({
  ...{ characterId, x, z: 0, facing, height: 1.7, color: 'tan' },
});
const PAIR = [person('甲', -0.7, 0), person('乙', 0.7, 180)];
const shot = (
  shotId: string,
  camera: Partial<StageShot['camera']> = {},
  actors: StageShot['actors'] = [],
): StageShot => ({
  shotId,
  camera: {
    ...{ aims: ['甲', '乙'], aimHeight: 1, angle: 0, distance: 5, height: 1.3, lens: 35 },
    ...camera,
  },
  actors,
});
const namesIn = (one: StageShot, people = PAIR) =>
  seenIn(stageTrack(people, one, '16:9'), people, one).map(({ characterId }) => characterId);

test('每种姿势和手里的东西都摆得出来，各不一样；存成文件再读出来一样', () => {
  const plain = stageTrack(PAIR, shot('1'), '16:9');
  expect(plain.frames).toBe(1);
  expect(decodeTrack(encodeTrack(plain))).toEqual(plain);
  const seen = new Set<string>();
  for (const pose of STAGE_POSES) {
    const { motion } = stageTrack(PAIR, shot('1', {}, [{ characterId: '甲', pose }]), '16:9');
    expect([...motion].every(Number.isFinite), pose).toBe(true);
    seen.add(motion.join());
  }
  expect(seen.size).toBe(STAGE_POSES.length);
  for (const item of STAGE_ITEMS) {
    const actors = [{ characterId: '甲', pose: 'stand' as const, item }];
    expect(stageTrack(PAIR, shot('1', {}, actors), '16:9').parts.length, item).toBeGreaterThan(
      plain.parts.length,
    );
  }
});

test('自己摆的关节叠在姿势上；写错了说明哪里不对', () => {
  const own = (joints: Record<string, Record<string, number>>) =>
    stageTrack(PAIR, shot('1', {}, [{ characterId: '甲', pose: 'sit', joints }]), '16:9');
  const sit = stageTrack(PAIR, shot('1', {}, [{ characterId: '甲', pose: 'sit' }]), '16:9');
  expect(own({ rightArm: { raise: 90 } }).motion).not.toEqual(sit.motion);
  expect(() => own({ tail: { raise: 90 } })).toThrow(VocabularyError);
});

test('画面里有谁：从左到右，近景只拍一个人时后面的人照样在，不在的、转到背后去的没有', () => {
  expect(namesIn(shot('1'))).toEqual(['甲', '乙']);
  // 从背后拍，左右反过来。
  expect(namesIn(shot('1', { angle: 180 }))).toEqual(['乙', '甲']);
  // 从甲的肩后拍乙，甲的背也在画面里。
  const over = shot('1', { aims: ['乙'], angle: -60, distance: 2.6, aimHeight: 1.4, height: 1.6 });
  expect(namesIn(over)).toEqual(expect.arrayContaining(['甲', '乙']));
  // 正面的特写，只有他一个。
  expect(namesIn(shot('1', { aims: ['乙'], distance: 1.2, lens: 85, aimHeight: 1.5 }))).toEqual([
    '乙',
  ]);
  expect(namesIn(shot('1', {}, [{ characterId: '甲', pose: 'stand', away: true }]))).toEqual([
    '乙',
  ]);
  // 只在这个镜头里站到右边去。
  const moved = [{ characterId: '甲', pose: 'stand' as const, x: 1.6, z: 0, facing: 180 }];
  expect(namesIn(shot('1', {}, moved))).toEqual(['乙', '甲']);
});

test('换成“开场站位”的写法：左右、远近、朝向都照画面，不照舞台', () => {
  const read = (one: StageShot) =>
    spotsOf(seenIn(stageTrack(PAIR, one, '16:9'), PAIR, one), (id) => id);
  expect(read(shot('1')).map(({ name, facing, isBack }) => [name, facing, isBack])).toEqual([
    ['甲', '朝右', false],
    ['乙', '朝左', false],
  ]);
  // 从甲那一头看过去：甲背对镜头、在前面，乙朝着镜头、靠后。
  const along = read(shot('1', { angle: -80, distance: 3 }));
  expect(along.find(({ name }) => name === '甲')).toMatchObject({
    ...{ facing: '背对镜头', isBack: false },
  });
  expect(along.find(({ name }) => name === '乙')).toMatchObject({
    ...{ facing: '面向镜头', isBack: true },
  });
});

test('左右反了的写明是和哪个镜头比；叠在一起分不出左右的不算', () => {
  const shots = [shot('1'), shot('2', { angle: 40 }), shot('3', { angle: 170 })];
  expect(reviewStage({ people: PAIR, shots }, '16:9').flips).toEqual([
    { a: '甲', b: '乙', shotId: '1', flipped: '3', byCamera: true },
  ]);
  // 机位没有动，是人自己走到了另一边。
  const walked = shot('2', {}, [{ characterId: '甲', pose: 'stand', x: 1.6, z: 0, facing: 180 }]);
  expect(reviewStage({ people: PAIR, shots: [shot('1'), walked] }, '16:9').flips).toMatchObject([
    { flipped: '2', byCamera: false },
  ]);
  const side = [shot('1'), shot('2', { angle: 90 })];
  expect(reviewStage({ people: PAIR, shots: side }, '16:9').flips).toEqual([]);
});

test('程序先排的：没有越轴，写了出场的都看得到；几个人、横竖屏、哪种景别都是', () => {
  const sizes = ['extreme_wide', 'wide', 'medium', 'medium_close', 'close', null] as const;
  for (const aspectRatio of ['16:9', '9:16'] as const) {
    for (const count of [1, 2, 3, 5, STAGE_PEOPLE_MAX]) {
      const cast = Array.from({ length: count }, (_, index) => `人${index}`);
      const shots = sizes.flatMap((size) => [
        { shotId: `${size} 全部`, size, cast },
        { shotId: `${size} 一个`, size, cast: cast.slice(-1) },
      ]);
      const stage = completeStage(null, { shots, aspectRatio });
      const { seen, flips } = reviewStage(stage, aspectRatio);
      expect(flips).toEqual([]);
      for (const one of shots) {
        const visible = seen.get(one.shotId)?.map(({ characterId }) => characterId);
        expect(visible, `${aspectRatio} ${count} 个人 ${one.shotId}`).toEqual(
          expect.arrayContaining(one.cast),
        );
      }
    }
  }
});

test('存过的照存的；后来加的人站到边上，不出场了的、删掉的镜头去掉', () => {
  const scene = {
    shots: [
      { shotId: '1', size: null, cast: ['甲', '丙'] },
      { shotId: '3', size: null, cast: ['甲'] },
    ],
    aspectRatio: '16:9' as const,
  };
  const old = { ...shot('1'), actors: [{ characterId: '乙', pose: 'sit' as const }] };
  const stage = completeStage({ people: PAIR, shots: [old, shot('2')] }, scene);
  expect(stage.people.map(({ characterId }) => characterId)).toEqual(['甲', '丙']);
  expect(stage.people[0]).toEqual(PAIR[0]);
  expect(stage.people[1]?.x).toBeGreaterThan(PAIR[0]?.x ?? 0);
  expect(stage.shots.map(({ shotId }) => shotId)).toEqual(['1', '3']);
  expect(stage.shots[0]).toMatchObject({ camera: { aims: ['甲'] }, actors: [] });
  // 一个人也没有的镜头也有机位。
  expect(completeStage(null, { ...scene, shots: [{ shotId: '1', size: null, cast: [] }] })).toEqual(
    {
      people: [],
      shots: [expect.objectContaining({ actors: [] })],
    },
  );
});
