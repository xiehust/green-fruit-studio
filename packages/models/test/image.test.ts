import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cropImage } from '@green-fruit/media';
import {
  beyondReach,
  checkImagePrompt,
  clipTokens,
  countTokens,
  describeRetirement,
  guessSheet,
  IMAGE_MODELS,
  type ImageRequest,
  isRetired,
  isRetirementUrgent,
  isSameBasis,
  joinPrompt,
  PROMPT_TOKENS_MAX,
  promptProblems,
  readImageAsset,
  readImagePrompt,
  recipeOf,
  restBeyond,
  sheetAsset,
  sheetCells,
  sourceProblem,
  styleAsset,
  type WrittenImagePrompt,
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

const basis = {
  appearance: '深蓝长发',
  description: '米色大衣',
  style: { type: 'anime' as const, description: '赛璐璐' },
};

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

test('要求像真人的不接受，写明在哪一栏；普通的说法不拦', () => {
  const written = (description: string) => sourceProblem('look', { ...basis, description });
  for (const text of [
    '长得像某某明星',
    '参考女演员的长相',
    '照着真人照片画',
    '酷似当红歌手',
    '脸照着某演员本人画',
    '照着明星的照片画',
    '照着偶像明星画',
    '长得像演员一样',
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
    // 只是打比方。
    '像演员一样的站姿',
    '手里拿着偶像明星的照片',
    '像真人照片一样的质感',
    '',
  ]) {
    expect(written(text), text).toBeNull();
  }
  const style = { type: 'anime' as const, description: '人物长得像某某明星' };
  expect(sourceProblem('location', { appearance: null, description: '', style })).toMatch(
    /^作品设置里的“画风描述”里写着“长得像某某明星”/,
  );
});

const { layouts } = recipeOf('sheet', 'anime');

const part = (en: string, asked = false) => ({ zh: `原文 ${en}`, en, asked });
const good = {
  ...{ realPerson: null, style: 'watercolor', avoid: 'belt', assumedOrigin: true },
  key: [part('young woman'), part('black hair,')],
  rest: [part('white shoes'), part('(long coat:1.5)', true)],
  ...{ figure: 'man', outfit: 'skirt', hair: 'long' },
};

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
  images: [Buffer.alloc(0)],
  ...changes,
});

test('模拟的三视图裁开之后，三张都能用，模拟画面也抠得出人', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-sheet-'));
  onTestFinished(() => rm(directory, { recursive: true }));
  for (const name of ['woman-coat-long', 'child-top-short', 'man-top-short']) {
    const image = await readImageAsset(`sheets/${name}.png`);
    const sheet = await drawImage(request({ images: [image] }));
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
  const place = await drawImage(
    request({ operation: 'place', aspectRatio: '9:16', images: [image] }),
  );
  expect(await sharp(place).metadata()).toMatchObject({ width: 768, height: 1365 });
  const recolored = await drawImage(request({ operation: 'recolor', images: [place] }));
  expect(await sharp(recolored).metadata()).toMatchObject({ width: 768, height: 1365 });
  expect(recolored.equals(place)).toBe(false);
});
