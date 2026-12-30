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

const STABILITY = IMAGE_MODELS.find(({ protocol }) => protocol === 'bedrock');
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
  expect(real.avoid.first).toContain('cgi, 3d character');
  const place = recipeOf('wide', 'realistic');
  expect(place).toMatchObject({ strength: 0.1, stylePreset: 'photographic' });
  expect(place.finish).toContain('everything in sharp focus');
  expect(place.avoid.last).toContain('blurry');
  expect(recipeOf('other', 'anime').layouts.woman).toContain('another angle');
});

test('最前面的很短，把地方留给人和衣服；最怕多画出来的，一定在看得清的长度里', () => {
  for (const target of ['sheet', 'wide', 'other'] as const) {
    for (const style of ['anime', 'realistic'] as const) {
      const { layouts, avoid } = recipeOf(target, style);
      for (const layout of Object.values(layouts)) expect(countTokens(layout)).toBeLessThan(28);
      expect(countTokens(avoid.first)).toBeLessThan(20);
      // 要画的内容里不提人，写了“没有人”反而会画出来，只写在不要出现的里。
      if (target === 'sheet') {
        expect(layouts.woman).toContain('front view, side view, face close-up');
        continue;
      }
      expect(layouts.woman).not.toMatch(/people|person|nobody|no one/);
      expect(avoid.first).toMatch(/^people, person/);
    }
  }
});

test('按 CLIP 的词表数长度：常用词算一个，少见的拆成几块', () => {
  expect(clipTokens('hello world!!!')).toEqual(['hello</w>', 'world</w>', '!!!</w>']);
  expect(clipTokens('White Turtleneck')).toEqual(['white</w>', 'turt', 'len', 'eck</w>']);
  expect(countTokens('a photo of a cat')).toBe(5);
  expect(countTokens('(red coat:1.5)')).toBe(8);
  expect(countTokens('')).toBe(0);
});

test('主人自己写的英文里，排得太靠后的写出来；特别长的也很快数完', () => {
  const layout = 'character sheet';
  const description = `young woman, ${Array.from({ length: 70 }, () => 'red').join(' ')}, white shoes`;
  const far = beyondReach({ layout, description, avoid: 'belt' });
  expect(far.avoid).toEqual([]);
  expect(far.description.at(-1)).toBe('white shoes');
  expect(far.description).not.toContain('young woman');
  const start = performance.now();
  for (const text of ['qzx'.repeat(1000), 'a,'.repeat(1500), '汉'.repeat(3000)]) {
    beyondReach({ layout: text, description: text, avoid: text });
  }
  expect(performance.now() - start).toBeLessThan(1000);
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
  expect(joinPrompt('', 'young woman', 'grey background')).toBe('young woman. grey background');
});

const { layouts } = recipeOf('sheet', 'anime');

test('整理提示词：把中文、不能写的称呼和主人的要求都交代清楚', () => {
  const first = writeImagePromptRequest('look', {
    basis,
    note: '',
    current: null,
    ...{ names: ['阿栀'], layouts },
  });
  // 告诉它 key 能写多长，比真的少一些。
  const room = Number(/"key最多多长": (\d+)/.exec(first.user)?.[1]);
  expect(room).toBeGreaterThan(35);
  expect(room + countTokens(`${layouts.woman}.`)).toBeLessThan(PROMPT_TOKENS_MAX);
  expect(first.user).toContain('深蓝长发');
  expect(first.user).toContain('"不能写进去的称呼"');
  expect(first.user).not.toContain('现在用的英文');
  expect(first.schema.json).toHaveProperty('properties.figure');
  const current = {
    ...{ description: 'young woman, coat', avoid: 'belt' },
    ...{ outdated: false, recolored: ['dark navy blue hair'] },
  };
  const again = writeImagePromptRequest('look', {
    ...{ basis, note: '领子立起来', current, names: [], layouts },
  });
  expect(again.user).toContain('只改下面说的地方');
  expect(again.user).toContain('young woman, coat');
  expect(again.user).toContain('领子立起来');
  expect(again.user).toContain('dark navy blue hair');
  expect(again.user).not.toContain('后来改过');
  const updated = writeImagePromptRequest('look', {
    ...{ basis, note: '', names: [], layouts },
    current: { ...current, outdated: true },
  });
  expect(updated.user).toContain('后来改过');
  const place = writeImagePromptRequest('location', {
    basis: { ...basis, appearance: null },
    ...{ note: '', current: null, names: [], layouts },
  });
  expect(place.schema.json).not.toHaveProperty('properties.figure');
  expect(isSameBasis(basis, structuredClone(basis))).toBe(true);
  expect(isSameBasis(basis, { ...basis, description: '灰色大衣' })).toBe(false);
});

const part = (en: string, asked = false) => ({ zh: `原文 ${en}`, en, asked });
const good = {
  ...{ realPerson: null, style: 'watercolor', avoid: 'belt', assumedOrigin: true },
  key: [part('young woman'), part('black hair,')],
  rest: [part('white shoes'), part('(long coat:1.5)', true)],
  ...{ figure: 'man', outfit: 'skirt', hair: 'long' },
};

test('不相信文字模型的回答；主人这一次要求的都算要紧的', () => {
  expect(readImagePrompt('look', good)).toEqual({
    description: 'watercolor, young woman, black hair, (long coat:1.5), white shoes',
    avoid: 'belt',
    assumedOrigin: true,
    sheet: { figure: 'man', outfit: 'coat', hair: 'long' },
    key: [
      { zh: '画风', en: 'watercolor' },
      { zh: '原文 young woman', en: 'young woman' },
      { zh: '原文 black hair,', en: 'black hair' },
      { zh: '原文 (long coat:1.5)', en: '(long coat:1.5)' },
    ],
    rest: [{ zh: '原文 white shoes', en: 'white shoes' }],
  });
  const real = { ...good, realPerson: '像刘某某', key: [] };
  expect(readImagePrompt('look', real)).toEqual({
    problem: '只能画虚构的人物，请改掉“像刘某某”，直接写长什么样',
  });
  const fields = [{ where: '造型的“外观描述”', text: '二十岁，像刘某某' }];
  expect(readImagePrompt('look', real, fields)).toEqual({
    problem: '只能画虚构的人物，请改掉造型的“外观描述”里的“像刘某某”，直接写长什么样',
  });
  const bads = [null, [], {}, { ...good, hair: 'bald' }, { ...good, key: [] }];
  for (const bad of [...bads, { ...good, key: [part(' , ')] }]) {
    expect(readImagePrompt('look', bad)).toHaveProperty('problem');
  }
  const { figure, outfit, hair, assumedOrigin, ...place } = good;
  expect(readImagePrompt('location', place)).toMatchObject({ sheet: null, assumedOrigin: false });
});

test('要紧的排不进图片模型看得清的长度，就不能用；不太要紧的只提醒', () => {
  const input = {
    ...{ kind: 'look' as const, basis, note: '', names: [], layouts, manual: false },
  };
  const long = Array.from({ length: 60 }, () => 'red').join(' ');
  const written = checkImagePrompt(input, { ...good, rest: [part(long), part('shoes')] });
  expect(written).not.toHaveProperty('problem');
  expect(restBeyond(layouts, written as WrittenImagePrompt)).toEqual([
    `原文 ${long}`,
    '原文 shoes',
  ]);
  const tooLong = {
    ...good,
    rest: [],
    key: [part('young woman'), part(long), part('white shirt')],
  };
  expect(checkImagePrompt(input, tooLong)).toMatchObject({
    problem: expect.stringContaining('请把外观描述或关键外貌删短一些'),
    tooLong: { zh: [`原文 ${long}`, '原文 white shirt'] },
  });
  expect(checkImagePrompt({ ...input, manual: true }, tooLong)).not.toHaveProperty('problem');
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
