import { expect, test } from 'vitest';
import {
  BLOCKING_FACINGS,
  BLOCKING_PLACES,
  type BlockingSpot,
  defaultBlocking,
  fillBlocking,
  readBlocking,
  writeBlocking,
} from '../src/blocking.ts';

const spot = (name: string, place: number, more: Partial<BlockingSpot> = {}): BlockingSpot => ({
  name,
  place,
  isBack: false,
  facing: '面向镜头',
  ...more,
});

test('写成一句话：从左到右，写明朝向、前后和间距', () => {
  expect(
    writeBlocking([
      spot('陆沉', 3, { facing: '朝左', isBack: true }),
      spot('阿栀', 1, { facing: '朝右' }),
    ]),
  ).toBe('阿栀在左侧，朝右；陆沉在右侧靠后，朝左。阿栀和陆沉相隔两步。');
  expect(writeBlocking([spot('阿栀', 2)])).toBe('阿栀在中间，面向镜头。');
  expect(writeBlocking([])).toBe('');
});

test('写出来的都能原样读回来，包括站在同一处的、名字里带“在”和标点的', () => {
  const names = ['阿栀', '在在', '小雨，点'];
  for (let index = 0; index < 5 ** 3 * 8; index += 1) {
    const spots = names.map((name, at) =>
      spot(name, Math.floor(index / 5 ** at) % 5, {
        isBack: ((index >> at) & 1) === 1,
        facing: BLOCKING_FACINGS[(index + at) % 4] ?? '朝左',
      }),
    );
    const text = writeBlocking(spots);
    const read = readBlocking(text, names);
    expect(read && writeBlocking(read), text).toBe(text);
    expect(new Set(read?.map((one) => JSON.stringify(one)))).toEqual(
      new Set(spots.map((one) => JSON.stringify(one))),
    );
  }
});

test('主人自己写的、改过一个字的、写了不认识的人的，都读不出来', () => {
  const text = '阿栀在左侧，朝右；陆沉在右侧，朝左。阿栀和陆沉相隔两步。';
  expect(readBlocking(text, ['阿栀', '陆沉'])).not.toBeNull();
  for (const [changed, names] of [
    ['阿栀站在左侧朝右看，陆沉在右侧背对镜头', ['阿栀', '陆沉']],
    [text.replace('两步', '三步'), ['阿栀', '陆沉']],
    [`${text}中间有一张长椅`, ['阿栀', '陆沉']],
    [text, ['阿栀']],
    [text, ['小栀', '陆沉']],
    ['', ['阿栀']],
    ['。', ['阿栀']],
    ['阿栀在左侧，朝右；阿栀在右侧，朝左。', ['阿栀', '陆沉']],
  ] as [string, string[]][]) {
    expect(readBlocking(changed, names), changed).toBeNull();
  }
});

test('还没写站位时先均匀摆开，两边的人朝里看，不会摆到外面', () => {
  expect(defaultBlocking(['甲', '乙']).map(({ place, facing }) => [place, facing])).toEqual([
    [1, '朝右'],
    [3, '朝左'],
  ]);
  for (const count of [1, 2, 3, 5, 8, 20]) {
    for (const { place } of defaultBlocking(Array.from({ length: count }, (_, at) => `${at}`))) {
      expect(BLOCKING_PLACES[place]).toBeDefined();
    }
  }
});

test('摆好之后又加了人、去掉了人：摆好的都不动，新来的站到空的地方，朝里看', () => {
  const placed = [
    spot('阿栀', 0, { isBack: true, facing: '背对镜头' }),
    spot('陆沉', 2, { facing: '朝左' }),
  ];
  const everyone = ['阿栀', '陆沉', '小雨', '老周'];
  // 只写了其中两个人，也读得出来。
  const read = readBlocking(writeBlocking(placed), everyone);
  expect(read).toEqual(placed);
  expect(fillBlocking(placed, ['小雨', '阿栀', '陆沉'])).toEqual([
    spot('小雨', 1, { facing: '朝右' }),
    ...placed,
  ]);
  expect(fillBlocking(placed, everyone).slice(0, 2)).toEqual(placed);
  expect(new Set(fillBlocking(placed, everyone).map(({ place }) => place)).size).toBe(4);
  expect(fillBlocking(placed, ['陆沉'])).toEqual([placed[1]]);
  // 五处都有人了，也有地方站。
  const many = Array.from({ length: 9 }, (_, index) => `${index}`);
  for (const { place } of fillBlocking([spot('0', 2)], many)) {
    expect(BLOCKING_PLACES[place]).toBeDefined();
  }
  expect(fillBlocking(placed, ['小雨', '老周'])).toEqual(defaultBlocking(['小雨', '老周']));
});
