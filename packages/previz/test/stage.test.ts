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
  createRenderer,
  decodeTrack,
  encodeTrack,
  framePlate,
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
/** 每个镜头的出场都写着两个人。 */
const listed = (shots: readonly StageShot[], cast = ['甲', '乙']) =>
  shots.map(({ shotId }) => ({ shotId, cast }));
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

test('离镜头很近的人，身上各处的中间都在画面外，照样占着一大块，也算看得到', () => {
  const size = { width: 168, height: 96 };
  /** 真的画出来，他占画面的几成。影子也算在里面，所以只拿来看“占得多的都认出来了”。 */
  const shareOf = (one: StageShot, name: string) => {
    const track = stageTrack(PAIR, one, '16:9', { shows: [name] });
    const pixels = createRenderer(track, { ...size, isCutout: true }).draw(0);
    let on = 0;
    for (let index = 3; index < pixels.length; index += 4) if ((pixels[index] ?? 0) > 128) on += 1;
    return on / (size.width * size.height);
  };
  let found = 0;
  for (const angle of [-110, -75, -70, -65, -55]) {
    for (const distance of [1.3, 1.5, 1.7, 1.9]) {
      for (const lens of [28, 50]) {
        const one = shot('1', { aims: ['乙'], angle, distance, lens, aimHeight: 1.4, height: 1.5 });
        const share = shareOf(one, '甲');
        if (share > 0.05) {
          found += 1;
          expect(namesIn(one), `${angle} ${distance} ${lens} ${share}`).toContain('甲');
        }
        // 一点都没有拍到的，不能说看得到。
        if (share === 0) expect(namesIn(one), `${angle} ${distance} ${lens}`).not.toContain('甲');
      }
    }
  }
  expect(found).toBeGreaterThan(3);
});

test('只画其中几个人时，机位还是照全场的人算，不画的人手里的东西也不画', () => {
  const actors = [{ characterId: '甲', pose: 'stand' as const, item: STAGE_ITEMS[0] }];
  const all = stageTrack(PAIR, shot('1', {}, actors), '16:9');
  const only = stageTrack(PAIR, shot('1', {}, actors), '16:9', { shows: ['乙'] });
  expect(only.camera).toEqual(all.camera);
  const movingOf = ({ parts }: typeof all) => parts.filter(({ fixed }) => !fixed);
  const kept = movingOf(all).flatMap(({ person: own }, index) => (own === 1 ? index : []));
  expect(movingOf(only).map(({ person: own }) => own)).toEqual(kept.map(() => 1));
  // 剩下的部件都在原来的地方。
  expect([...only.motion]).toEqual(
    kept.flatMap((index) => [...all.motion.subarray(index * 8, index * 8 + 8)]),
  );
  // 少给一个人，机位就跟着变了，所以不能这样做。
  expect(stageTrack(PAIR.slice(1), shot('1', {}, []), '16:9').camera).not.toEqual(all.camera);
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
  expect(reviewStage({ people: PAIR, shots, infos: listed(shots) }, '16:9').flips).toEqual([
    { a: '甲', b: '乙', shotId: '1', flipped: '3', byCamera: true },
  ]);
  // 机位没有动，是人自己走到了另一边。
  const walked = shot('2', {}, [{ characterId: '甲', pose: 'stand', x: 1.6, z: 0, facing: 180 }]);
  const both = [shot('1'), walked];
  expect(
    reviewStage({ people: PAIR, shots: both, infos: listed(both) }, '16:9').flips,
  ).toMatchObject([{ flipped: '2', byCamera: false }]);
  const side = [shot('1'), shot('2', { angle: 90 })];
  expect(reviewStage({ people: PAIR, shots: side, infos: listed(side) }, '16:9').flips).toEqual([]);
});

test('站位图上只有写了出场的人：同场照得到的另外记着，左右反了也不拿他来比', () => {
  const shots = [shot('1'), shot('2', { aims: ['乙'] }), shot('3', { angle: 180 }), shot('4')];
  const infos = [
    { shotId: '1', cast: ['甲', '乙'] },
    { shotId: '2', cast: ['乙'] },
    { shotId: '3', cast: ['乙'] },
    { shotId: '4', cast: [] },
  ];
  const { seen, inFrame, flips } = reviewStage({ people: PAIR, shots, infos }, '16:9');
  const names = (own: typeof seen) =>
    [...own.values()].map((people) => people.map(({ characterId }) => characterId));
  expect(names(seen)).toEqual([['甲', '乙'], ['乙'], ['乙'], []]);
  expect(names(inFrame)).toEqual([
    ['甲', '乙'],
    ['甲', '乙'],
    ['乙', '甲'],
    ['甲', '乙'],
  ]);
  expect(flips).toEqual([]);
  // 空镜头也画得出来，里面一个人都没有。
  const empty = stageTrack(PAIR, shot('4'), '16:9', { shows: [] });
  expect(empty.parts.some(({ person: own }) => own !== undefined)).toBe(false);
  expect(decodeTrack(encodeTrack(empty))).toEqual(empty);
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
      const { seen, flips } = reviewStage({ ...stage, infos: shots }, aspectRatio);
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

test('背后的空景：不出图的边；从右边拍背景往左挪，镜头越长取得越小，俯拍的往下取；绕到背后用反方向的', () => {
  for (const ratio of ['16:9', '9:16'] as const) {
    const frame = (camera: Partial<StageShot['camera']>) => framePlate(shot('1', camera), ratio);
    for (const angle of [-180, -120, -60, 0, 60, 120, 180]) {
      for (const lens of [18, 35, 100]) {
        for (const height of [0.2, 1.4, 6]) {
          const { crop } = frame({ angle, lens, height });
          // 空景和画幅一样宽高，所以高和宽占的一样多。
          expect(crop.x).toBeGreaterThanOrEqual(0);
          expect(crop.y).toBeGreaterThanOrEqual(0);
          expect(crop.x + crop.width).toBeLessThanOrEqual(1);
          expect(crop.y + crop.width).toBeLessThanOrEqual(1);
          expect(crop.width).toBeGreaterThan(0.25);
        }
      }
    }
    const plain = frame({ lens: 50 });
    expect(plain.side).toBe('front');
    expect(frame({ lens: 85 }).crop.width).toBeLessThan(plain.crop.width);
    expect(frame({ lens: 50, angle: 15 }).crop.x).toBeLessThan(plain.crop.x);
    expect(frame({ lens: 50, angle: -15 }).crop.x).toBeGreaterThan(plain.crop.x);
    expect(frame({ lens: 50, height: 2 }).crop.y).toBeGreaterThan(plain.crop.y);
    expect(frame({ angle: 170 }).side).toBe('back');
    expect(frame({ angle: -170 }).side).toBe('back');
  }
  // 自己定过的照自己的，太大的收进来。
  const own = {
    ...shot('1'),
    plate: { side: 'back' as const, crop: { x: 0.9, y: 0, width: 0.5 } },
  };
  expect(framePlate(own, '16:9')).toEqual({ side: 'back', crop: { x: 0.5, y: 0, width: 0.5 } });
});

test('只画人的那种：地面和天空是透明的，人不透明，边上没有灰圈', () => {
  const track = stageTrack(PAIR, shot('1'), '16:9');
  const size = { width: 224, height: 128, fine: true };
  const cut = createRenderer(track, { ...size, isCutout: true }).draw(0);
  const full = createRenderer(track, size).draw(0);
  const count = { clear: 0, solid: 0, edge: 0 };
  for (let at = 0; at < cut.length; at += 4) {
    const alpha = cut[at + 3] ?? 0;
    if (alpha === 0) count.clear += 1;
    else if (alpha === 255) {
      count.solid += 1;
      expect([cut[at], cut[at + 1]]).toEqual([
        expect.toSatisfy((one: number) => Math.abs(one - (full[at] ?? 0)) <= 1),
        expect.toSatisfy((one: number) => Math.abs(one - (full[at + 1] ?? 0)) <= 1),
      ]);
    } else count.edge += 1;
  }
  expect(cut[3]).toBe(0);
  expect(cut[cut.length - 1]).toBe(0);
  expect(count.solid).toBeGreaterThan(400);
  expect(count.clear).toBeGreaterThan(count.solid * 3);
  expect(count.edge).toBeGreaterThan(50);
  expect(full.every((one, at) => at % 4 !== 3 || one === 255)).toBe(true);
});
