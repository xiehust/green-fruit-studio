import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cropImage } from '@green-fruit/media';
import {
  describeRetirement,
  guessSheet,
  IMAGE_MODELS,
  type ImageRequest,
  isRetired,
  isRetirementUrgent,
  isSameBasis,
  joinPrompt,
  promptProblems,
  readImageAsset,
  readImagePrompt,
  recipeOf,
  sheetAsset,
  sheetCells,
  sourceProblem,
  styleAsset,
  writeImagePromptRequest,
} from '@green-fruit/models';
import {
  H3_IMAGE_LIMITS,
  hasSheet,
  imageProblem,
  SHEET_FIGURES,
  SHEET_HAIRS,
  SHEET_OUTFITS,
  SHEET_SIZE,
  YUAN_PER_USD,
} from '@green-fruit/shared';
import sharp from 'sharp';
import { expect, onTestFinished, test } from 'vitest';
import { cutOut } from '../src/simulated/cut-out.ts';
import { drawImage } from '../src/simulated/image.ts';

const [STABILITY] = IMAGE_MODELS;
if (!STABILITY) throw new Error('没有图片模型');

const basis = {
  appearance: '深蓝长发',
  description: '米色大衣',
  style: { type: 'anime' as const, description: '赛璐璐' },
};

test('按张收费，美元按偏高的汇率换算，不少算', () => {
  expect(YUAN_PER_USD).toBe(8);
  for (const operation of ['sheet', 'place', 'recolor'] as const) {
    expect(STABILITY.operations[operation]?.cents).toBe(56);
  }
  expect(STABILITY.priceNote).toBe('0.07 美元一张，按 1 美元 = 8 元算');
});

test('快停用时提醒，停用当天起不能用', () => {
  expect(isRetired(STABILITY, new Date('2027-05-08T23:00:00Z'))).toBe(false);
  expect(isRetired(STABILITY, new Date('2027-05-09T00:00:00Z'))).toBe(true);
  expect(describeRetirement(STABILITY, new Date('2026-10-01'))).toBeNull();
  expect(describeRetirement(STABILITY, new Date('2026-12-29'))).toContain('2027-05-09 停用');
  expect(describeRetirement(STABILITY, new Date('2027-06-01'))).toContain('已经');
  // 不到 60 天才写得显眼。
  expect(isRetirementUrgent(STABILITY, new Date('2027-03-01'))).toBe(false);
  expect(isRetirementUrgent(STABILITY, new Date('2027-03-20'))).toBe(true);
});

test.each([
  ['二十岁，黑色长直发，米色大衣', 'woman-coat-long'],
  ['女学生，齐耳短发，格子裙', 'woman-skirt-short'],
  ['三十五岁的男人，寸头，工装夹克', 'man-top-short'],
  ['男，长发束起，白色长衫', 'man-coat-long'],
  ['8 岁的小男孩，条纹 T 恤', 'child-top-short'],
  ['28 岁，马尾，衬衫', 'woman-top-long'],
  ['', 'woman-top-long'],
])('按描述先选底图：%s', (text, name) => {
  expect(sheetAsset(guessSheet(text))).toBe(`sheets/${name}.png`);
});

test('每一种底图和画风图都在，尺寸和版式对得上', async () => {
  for (const figure of SHEET_FIGURES) {
    for (const outfit of SHEET_OUTFITS) {
      for (const hair of SHEET_HAIRS) {
        const sheet = { figure, outfit, hair };
        if (!hasSheet(sheet)) continue;
        const { width, height } = await sharp(await readImageAsset(sheetAsset(sheet))).metadata();
        expect({ width, height }).toEqual(SHEET_SIZE);
      }
    }
  }
  for (const style of ['anime', 'realistic'] as const) {
    expect((await readImageAsset(styleAsset(style))).length).toBeGreaterThan(1000);
  }
  await expect(readImageAsset('../package.json')).rejects.toThrow('没有底图');
});

test('参数是真接口试出来的那一组', () => {
  const anime = recipeOf('sheet', 'anime');
  expect(anime.strength).toBe(0.6);
  expect(anime.layouts.woman).toMatch(/^character turnaround sheet of the same character/);
  const real = recipeOf('sheet', 'realistic');
  expect(real.strength).toBe(0.5);
  expect(real.layouts.man).toMatch(/^three separate photos of the same man side by side/);
  expect(real.layouts.child).toContain('same child');
  expect(real.avoid).toContain('cgi, 3d character, big eyes');
  const place = recipeOf('wide', 'realistic');
  expect(place).toMatchObject({ strength: 0.1, stylePreset: 'photographic' });
  expect(place.layouts.woman).toContain('everything in sharp focus');
  expect(place.avoid).toContain('blurry');
  expect(recipeOf('other', 'anime').layouts.woman).toContain('another angle');
});

test('要求像真人的不接受，写明在哪一栏；普通的说法不拦', () => {
  const written = (description: string) => sourceProblem('look', { ...basis, description });
  for (const text of [
    '长得像某某明星',
    '参考女演员的长相',
    '照着真人照片画',
    '酷似当红歌手',
    '脸照着某演员本人画',
  ]) {
    expect(written(text), text).toContain('造型的“外观描述”里写着“');
    expect(written(text), text).toContain('只能画虚构的人物');
  }
  for (const text of [
    '像猫一样的眼睛',
    '职业是演员，二十岁',
    '职业演员，长相清秀',
    '真人质感，脸部皮肤有毛孔',
    '像真人一样的皮肤',
    '参考真人电影的布光',
    '墙上贴着明星海报和照片',
    '墙上的画像是一位明星',
    '似乎当过演员',
    '眼睛像星星，曾经是歌手',
    '',
  ]) {
    expect(written(text), text).toBeNull();
  }
  const style = { type: 'anime' as const, description: '人物长得像某某明星' };
  expect(sourceProblem('location', { appearance: null, description: '', style })).toMatch(
    /^作品设置里的“画风描述”里写着“长得像某某明星”/,
  );
});

test('要发出去的只能是英文，没有称呼，不像真人', () => {
  const names = [
    { name: '阿栀', characterId: '1', current: true },
    { name: 'Rose', characterId: '2', current: true },
  ];
  expect(promptProblems(['young woman, (rose dress:1.3)'], names)).toEqual([]);
  expect(promptProblems(['阿栀, young woman'], names)).toEqual([
    '提示词要用英文，还有中文：“阿栀”',
  ]);
  expect(promptProblems(['Rose, young woman'], names)[0]).toContain('称呼：“Rose”');
  expect(promptProblems(['woman who looks like a famous actress'], [])[0]).toContain('虚构');
});

test('提示词先写版式，再写内容，不留多余的标点', () => {
  expect(joinPrompt('layout, ', ' young woman. ')).toBe('layout. young woman');
  expect(joinPrompt('', 'young woman')).toBe('young woman');
});

test('整理提示词：把中文、不能写的称呼和主人的要求都交代清楚', () => {
  const first = writeImagePromptRequest('look', {
    basis,
    note: '',
    current: null,
    names: ['阿栀'],
  });
  expect(first.user).toContain('深蓝长发');
  expect(first.user).toContain('"不能写进去的称呼"');
  expect(first.user).not.toContain('现在用的英文');
  expect(first.schema.json).toHaveProperty('properties.figure');
  const current = {
    ...{ description: 'young woman, coat', avoid: 'belt' },
    ...{ outdated: false, recolored: ['dark navy blue hair'] },
  };
  const again = writeImagePromptRequest('look', { basis, note: '领子立起来', current, names: [] });
  expect(again.user).toContain('只改下面说的地方');
  expect(again.user).toContain('young woman, coat');
  expect(again.user).toContain('领子立起来');
  expect(again.user).toContain('dark navy blue hair');
  expect(again.user).not.toContain('后来改过');
  const updated = writeImagePromptRequest('look', {
    ...{ basis, note: '', names: [] },
    current: { ...current, outdated: true },
  });
  expect(updated.user).toContain('后来改过');
  const place = writeImagePromptRequest('location', {
    basis: { ...basis, appearance: null },
    note: '',
    current: null,
    names: [],
  });
  expect(place.schema.json).not.toHaveProperty('properties.figure');
  expect(isSameBasis(basis, structuredClone(basis))).toBe(true);
  expect(isSameBasis(basis, { ...basis, description: '灰色大衣' })).toBe(false);
});

test('不相信文字模型的回答', () => {
  const good = {
    realPerson: null,
    description: 'young woman',
    avoid: 'belt',
    figure: 'man',
    outfit: 'skirt',
    hair: 'long',
  };
  expect(readImagePrompt('look', good)).toEqual({
    description: 'young woman',
    avoid: 'belt',
    sheet: { figure: 'man', outfit: 'coat', hair: 'long' },
  });
  expect(readImagePrompt('look', { ...good, realPerson: '像刘某某', description: '' })).toEqual({
    problem: '只能画虚构的人物，请改掉“像刘某某”，直接写长什么样',
  });
  const fields = [{ where: '造型的“外观描述”', text: '二十岁，像刘某某' }];
  expect(
    readImagePrompt('look', { ...good, realPerson: '像刘某某', description: '' }, fields),
  ).toEqual({
    problem: '只能画虚构的人物，请改掉造型的“外观描述”里的“像刘某某”，直接写长什么样',
  });
  for (const bad of [null, [], {}, { ...good, hair: 'bald' }, { ...good, description: ' ' }]) {
    expect(readImagePrompt('look', bad)).toHaveProperty('problem');
  }
  const { figure, outfit, hair, ...place } = good;
  expect(readImagePrompt('location', place)).toMatchObject({ sheet: null });
});

const request = (changes: Partial<ImageRequest>): ImageRequest => ({
  jobId: 'job',
  operation: 'sheet',
  prompt: 'young woman',
  avoid: '',
  seed: 7,
  strength: 0.6,
  stylePreset: null,
  aspectRatio: null,
  search: null,
  scenario: 'success',
  image: Buffer.alloc(0),
  ...changes,
});

test('模拟的三视图裁开之后，三张都能用，模拟画面也抠得出人', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-sheet-'));
  onTestFinished(() => rm(directory, { recursive: true }));
  for (const name of ['woman-coat-long', 'child-top-short', 'man-top-short']) {
    const image = await readImageAsset(`sheets/${name}.png`);
    const sheet = await drawImage(request({ image }));
    const path = join(directory, name);
    await writeFile(path, sheet);
    const cells = sheetCells(SHEET_SIZE.width, SHEET_SIZE.height);
    expect(cells.map(({ purpose }) => purpose)).toEqual(['front', 'side', 'face']);
    for (const { purpose, ...region } of cells) {
      const { data, info } = await sharp(await cropImage(path, region))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const { width, height } = info;
      expect(imageProblem({ width, height })).toBeNull();
      expect(Math.max(width, height) / Math.min(width, height)).toBeLessThan(
        H3_IMAGE_LIMITS.maxRatio,
      );
      const figure = cutOut({ data, width, height });
      expect(figure, `${name} ${purpose}`).not.toBeNull();
      // 头和脚都没有被裁掉。
      if (purpose !== 'face' && figure) {
        expect(figure.top).toBeGreaterThan(5);
        expect(figure.bottom).toBeLessThan(height - 5);
      }
    }
  }
});

test('模拟的地点是要的画幅；换颜色后一样大，颜色不同', async () => {
  const image = await readImageAsset('styles/anime.jpg');
  const place = await drawImage(request({ operation: 'place', aspectRatio: '9:16', image }));
  expect(await sharp(place).metadata()).toMatchObject({ width: 768, height: 1365 });
  const recolored = await drawImage(request({ operation: 'recolor', image: place }));
  expect(await sharp(recolored).metadata()).toMatchObject({ width: 768, height: 1365 });
  expect(recolored.equals(place)).toBe(false);
});
