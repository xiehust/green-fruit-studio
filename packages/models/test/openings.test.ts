import { compareOpenings, type OpeningSnapshot, toStable } from '@green-fruit/shared';
import { expect, test } from 'vitest';
import {
  findImageModel,
  markPictures,
  type OpeningFigure,
  openingPrompt,
  platePrompt,
  reviseOpeningPrompt,
} from '../src/index.ts';

const STYLE = { type: 'anime' as const, description: '清爽的赛璐璐' };
const figure = (name: string, own: Partial<OpeningFigure> = {}): OpeningFigure => ({
  ...{ name, color: 'tan', pose: 'stand', isOwnPose: false, appearance: '黑发', look: '白衬衫' },
  images: 2,
  ...own,
});

test('开场图的提示词：谁是哪个小人、在第几个、照哪几张图，都对得上；动作写明是之后才发生的', () => {
  const text = openingPrompt({
    people: [
      figure('阿栀'),
      figure('陆沉', { color: 'navy', images: 1, pose: 'sit', item: 'jar' }),
      figure('黑衣人', { color: 'red', isOwnPose: true }),
    ],
    action: '阿栀伸手拉住陆沉',
    style: STYLE,
    note: '',
  });
  expect(text).toContain(
    'The tan mannequin, first from the left becomes 阿栀, the person of 图2 and 图3',
  );
  expect(text).toContain(
    'The navy mannequin, second from the left becomes 陆沉, the person of 图4:',
  );
  expect(text).toContain(
    'The red mannequin, third from the left becomes 黑衣人, the person of 图5 and 图6',
  );
  expect(text).toMatch(/陆沉.*坐着.*罐子/);
  expect(text).toMatch(/黑衣人.*Pose: exactly the gesture/);
  expect(text).toContain('Exactly three people');
  expect(text).toContain('before the action happens');
  expect(text).toContain('Art style: 清爽的赛璐璐');
  expect(text).not.toContain('Also:');
  const model = findImageModel('self-hosted:h3-image');
  if (!model) throw new Error('要有这个模型');
  const marked = markPictures(model, text, 6);
  expect(marked).not.toMatch(/图\d/);
  expect(marked).toContain('<Picture 6>');
});

test('没有人的镜头只求清楚；空景写明没有人，反方向的写明从另一头看', () => {
  const empty = openingPrompt({ people: [], action: '', style: STYLE, note: '' });
  expect(empty).toContain('Nobody in the picture');
  expect(empty).not.toContain('mannequin');
  const wish = { time: '黄昏', style: STYLE, note: '把伞拿走' };
  const front = platePrompt({ ...wish, side: 'front' });
  expect(front).toContain('Remove every person');
  expect(front).toContain('Time and light: 黄昏');
  expect(front).toContain('Also: 把伞拿走');
  expect(platePrompt({ ...wish, side: 'back' })).toContain('from the opposite side');
});

test('一共几个人：不写就照舞台；写了照写的，多的是谁看另外说的；改一处也写得清', () => {
  const wish = { people: [figure('阿栀')], action: '', style: STYLE };
  const note = '他左右各站着一个长得一样的人';
  const usual = openingPrompt({ ...wish, note });
  expect(usual).toContain('Exactly one person in the picture');
  for (const same of [null, 1]) {
    expect(openingPrompt({ ...wish, note, peopleCount: same })).toBe(usual);
  }
  const three = openingPrompt({ ...wish, note, peopleCount: 3 });
  expect(three).toContain('Exactly three people in the picture');
  expect(three).not.toContain('Exactly one person');
  expect(three).toContain('图1 only shows where 1 of them stands; the other 2 are not in 图1');
  expect(three).toContain(`Also: ${note}`);
  expect(openingPrompt({ ...wish, note, peopleCount: 9 })).toContain('Exactly 9 people');

  const empty = openingPrompt({ ...wish, people: [], note: '地上一把断刀' });
  expect(empty).toContain('Also: 地上一把断刀');
  expect(empty).toContain('is the only change: draw it into the picture');
  expect(empty).toContain('Nobody in the picture');
  expect(openingPrompt({ ...wish, people: [], note: '远处走来两个人', peopleCount: 2 })).toContain(
    'Exactly two people in the picture',
  );
  expect(reviseOpeningPrompt('右边再加一个人', 2)).toContain(
    'Exactly two people in the picture afterwards',
  );
  expect(reviseOpeningPrompt('手再高一点')).not.toContain('afterwards');
});

test('用这一场自己的空景时，光线和天色只照它：定稿图的光、画风里写的天气都不算；没有用的一个字都不多', () => {
  const wish = {
    ...{ people: [figure('阿栀'), figure('陆沉')], action: '阿栀回头' },
    ...{ style: { ...STYLE, description: '阴天柔光的赛璐璐' }, note: '' },
  };
  const usual = openingPrompt(wish);
  expect(openingPrompt({ ...wish, hasOwnPlate: false })).toBe(usual);
  expect(usual).not.toContain('图1 alone');
  expect(usual).not.toContain('ignore that');
  const own = openingPrompt({ ...wish, hasOwnPlate: true });
  expect(own).toContain('图1 alone decides the light: keep its sky, weather, time of day');
  expect(own).toContain('take nothing of its background, its light or its colour cast');
  expect(own).toContain('The light on the people is the light of 图1');
  expect(own).toContain('keep the colours they have in the pictures of that person');
  expect(usual).not.toContain('keep the colours they have');
  // 写在画风后面，说的才是它。
  expect(own.indexOf('ignore that and follow 图1')).toBeGreaterThan(own.indexOf('阴天柔光'));
  expect(openingPrompt({ ...wish, people: [], hasOwnPlate: true })).toContain('follow 图1');

  // 反方向的照着自己的正面画：天色照图，场里写的光线不再写。
  const back = { side: 'back' as const, time: '阴天', style: STYLE, note: '' };
  expect(platePrompt({ ...back, isFrontOwn: false })).toBe(platePrompt(back));
  expect(platePrompt(back)).toContain('Time and light: 阴天');
  expect(platePrompt({ ...back, isFrontOwn: true })).not.toContain('阴天');
  expect(platePrompt({ ...back, isFrontOwn: true })).toContain('exactly those of 图1');
});

const SNAPSHOT: OpeningSnapshot = {
  aspectRatio: '16:9',
  camera: { at: [0, 1.4, 5], aim: [0, 1, 0], lens: 35 },
  people: [
    {
      ...{ characterId: 'a', name: '阿栀', x: -0.7, z: 0, facing: 0, height: 1.7, pose: 'stand' },
      ...{ lookId: 'l1', approvedId: 'v1' },
    },
    {
      ...{ characterId: 'b', name: '陆沉', x: 0.7, z: 0, facing: 180, height: 1.8, pose: 'sit' },
      ...{ lookId: 'l2', approvedId: 'v2' },
    },
  ],
  plate: { mediaId: 'm1', view: null, side: 'front', crop: { x: 0.1, y: 0.1, width: 0.8 } },
};
type Person = OpeningSnapshot['people'][number];
const withPerson = (own: Partial<Person>): OpeningSnapshot => ({
  ...SNAPSHOT,
  people: SNAPSHOT.people.map((one) => (one.characterId === 'a' ? { ...one, ...own } : one)),
});

test('变了哪样说哪样；存进数据库再读出来，先后变了不算', () => {
  // 像数据库一样，把字段的先后打乱。
  const shuffle = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(shuffle)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value)
              .toReversed()
              .map(([name, one]) => [name, shuffle(one)]),
          )
        : value;
  expect(compareOpenings(shuffle(SNAPSHOT) as OpeningSnapshot, SNAPSHOT)).toEqual([]);
  expect(toStable(shuffle(SNAPSHOT))).toBe(toStable(SNAPSHOT));
  const { camera, plate, people } = SNAPSHOT;
  const cases: [OpeningSnapshot | null, string[]][] = [
    [withPerson({ x: 0.1 }), ['阿栀的站位改过']],
    [withPerson({ pose: 'reach' }), ['阿栀的姿势改过']],
    [withPerson({ joints: { head: { nod: 5 } } }), ['阿栀的姿势改过']],
    [withPerson({ lookId: 'l9', approvedId: 'v9' }), ['阿栀换了造型']],
    [withPerson({ approvedId: 'v9' }), ['阿栀重新定稿过']],
    [{ ...SNAPSHOT, people: people.slice(1) }, ['画面里没有阿栀了']],
    [{ ...SNAPSHOT, plate: { ...plate, mediaId: 'm2' } }, ['空景换过']],
    [{ ...SNAPSHOT, plate: { ...plate, crop: { ...plate.crop, x: 0.2 } } }, ['取景框改过']],
    // 取景框跟着机位走，不说两遍。
    [
      {
        ...SNAPSHOT,
        camera: { ...camera, lens: 50 },
        plate: { ...plate, crop: { ...plate.crop, width: 0.5 } },
      },
      ['机位改过'],
    ],
    [null, ['现在缺空景或者定稿']],
  ];
  for (const [now, changes] of cases) expect(compareOpenings(SNAPSHOT, now)).toEqual(changes);
});
