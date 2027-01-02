import { expect, test } from 'vitest';
import { OLD_BILL, OLD_LABELS } from '../../../test/support/old-bedrock.ts';
import {
  describeBasis,
  editPrompt,
  findImageModel,
  freeImageModelOf,
  imageConsoleOf,
  joinPrompt,
  markPictures,
  promptProblems,
  recipeOf,
  sheetCells,
  sizeOf,
} from '../src/index.ts';
import { imageCents } from '../src/minimax/image-model.ts';

const basis = {
  appearance: '深蓝长发',
  description: '米色大衣',
  style: { type: 'anime' as const, description: '' },
};

test('提示词：先写画什么、图1 只管什么，再是同一个人的图，然后是主人写的中文，空的不写', () => {
  const { layouts, finish, avoid } = recipeOf('sheet', basis.style);
  const text = joinPrompt(
    {
      ...{ layout: layouts.man, description: describeBasis(basis) },
      ...{ finish, avoid },
    },
    2,
  );
  expect(text.split('\n')).toEqual([
    expect.stringMatching(/^画一张角色三视图.*男.*图1 只用来定/),
    expect.stringMatching(/^图2、图3 是这个人已经定稿的样子/),
    '长相：深蓝长发',
    '造型：米色大衣',
    expect.stringMatching(/^现代日本动画电影的精致画面：.*图1 是粗糙的草图.*背景是纯浅灰色$/),
    expect.stringMatching(/^画面里不要出现：多出来的人/),
  ]);
  expect(describeBasis({ ...basis, appearance: null })).toBe('地方：米色大衣');
});

test('主人写了画风的，动漫的默认画法写明排在它后面；没有写的、写实的照旧', () => {
  const finishOf = (type: 'anime' | 'realistic', description: string) =>
    recipeOf('sheet', { type, description }).finish;
  expect(finishOf('anime', '水墨')).toMatch(/^画风以上面写的“画风”为准，.*：现代日本动画电影/);
  expect(finishOf('anime', ' ')).toMatch(/^现代日本动画电影/);
  expect(finishOf('realistic', '胶片感')).toMatch(/^真人写实照片/);
});

test('报价不比真的花掉的少，也只多几分；国际站按同样的用量推', () => {
  const centsOf = (site: 'cn' | 'intl') => {
    const { operations, referenceCents } = findImageModel('minimax:h3-image', site) ?? {};
    const names = ['sheet', 'place', 'angle', 'edit', 'recolor'] as const;
    return [...names.map((name) => operations?.[name]?.cents), referenceCents];
  };
  // 2026-12-30 国内站实际：0.19～0.20、0.18、0.20、0.23、0.23 元；三视图带两张参考图 0.30 元。
  expect(centsOf('cn')).toEqual([22, 20, 22, 25, 25, 5]);
  expect(centsOf('intl')).toEqual([27, 25, 27, 31, 31, 6]);
});

test('只改一处：三视图要三格一起改，地点不提三格', () => {
  expect(editPrompt('sheet', '毛衣换成黑色')).toContain('三格要一起改');
  expect(editPrompt('wide', '灯再暗一点')).not.toContain('三格');
});

test('尺寸都在供应商的范围里，三视图的比例和底图一样，裁得准', () => {
  for (const size of [sizeOf('sheet', '9:16'), sizeOf('wide', '16:9'), sizeOf('other', '9:16')]) {
    const [width = 0, height = 0] = size.split('x').map(Number);
    expect(width * height).toBeGreaterThan(655_360);
    expect(width * height).toBeLessThan(20_000_000);
  }
  const [width = 0, height = 0] = sizeOf('sheet', '9:16').split('x').map(Number);
  expect(width / height).toBeCloseTo(1.5, 5);
  for (const cell of sheetCells(width, height)) {
    expect(cell.left + cell.width).toBeLessThanOrEqual(width);
    expect(cell.top + cell.height).toBeLessThanOrEqual(height);
  }
});

test('按用量算钱：两个站点单价不同；没有给或者不对的，不猜', () => {
  const usage = {
    input_tokens_details: { text_tokens: 10_000, image_tokens: 2000 },
    output_tokens_details: { image_tokens: 4096 },
  };
  expect(imageCents('cn', usage)).toBe(28);
  expect(imageCents('intl', usage)).toBe(34);
  for (const bad of [undefined, {}, { ...usage, output_tokens_details: { image_tokens: -1 } }]) {
    expect(imageCents('cn', bad)).toBeNull();
  }
});

test('换了站点不用重新选，名字和去哪里核对跟着站点', () => {
  const id = 'minimax:h3-image';
  expect(findImageModel(id)?.label).toBe('MiniMax-H3-Image');
  const intl = findImageModel(id, 'intl');
  expect(intl?.label).toBe('MiniMax-H3-Image（国际站）');
  expect(imageConsoleOf(intl?.label ?? '')).toContain('minimax.io');
  expect(imageConsoleOf('MiniMax-H3-Image')).toContain('minimax.cn');
});

test.each(OLD_LABELS)('以前用 Bedrock 出的“%s”，已经不能选，还要写明去哪里核对', (label) => {
  expect(findImageModel('bedrock:stability')).toBeUndefined();
  expect(imageConsoleOf(label)).toBe(OLD_BILL);
});

test('自己改过的中文，只查有没有要求像真人', () => {
  expect(promptProblems(['黑色长发，穿 cape'])).toEqual([]);
  expect(promptProblems(['长得像某明星'])[0]).toContain('只能画虚构的人物');
});

test('自己部署的 H3-Image：图写成 <Picture 1>，只换真的有的几张；不收钱；官方的不变', () => {
  const own = findImageModel('self-hosted:h3-image');
  if (!own) throw new Error('没有自己部署的图片模型');
  const text = '图1 只学画法，和图2、图3 一样。墙上挂着地图1，图12 不存在';
  expect(markPictures(own, text, 3)).toBe(
    '<Picture 1> 只学画法，和<Picture 2>、<Picture 3> 一样。墙上挂着地图1，图12 不存在',
  );
  const official = findImageModel('minimax:h3-image', 'cn');
  expect(official && markPictures(official, text, 3)).toBe(text);
  expect(own).toMatchObject({ free: true, simulated: false, consoleUrl: null });
  expect(official?.free).toBe(false);
  expect(freeImageModelOf({ model: 'self-hosted-h3-image', simulated: false })?.free).toBe(true);
  expect(freeImageModelOf({ model: 'MiniMax-H3-Image', simulated: false })).toBeUndefined();
});
