import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cropImage } from '@green-fruit/media';
import {
  guessSheet,
  type ImageRequest,
  readImageAsset,
  sheetAsset,
  sheetCells,
  sourceProblem,
  styleAsset,
} from '@green-fruit/models';
import {
  H3_IMAGE_LIMITS,
  hasSheet,
  imageProblem,
  SHEET_FIGURES,
  SHEET_HAIRS,
  SHEET_OUTFITS,
  SHEET_SIZE,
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
  // 写了年龄的，“女孩”“男孩”按年龄算。
  ['十八岁的女孩，黑色长直发', 'woman-top-long'],
  ['女孩，１８岁，短卷发', 'woman-top-short'],
  ['二十出头的大男孩，卫衣', 'man-top-short'],
  ['十五六岁的女孩，直发及肩，校服裙', 'woman-skirt-long'],
  ['二十几岁的女孩子', 'woman-top-long'],
  ['三岁丧母，今年十八岁，男', 'man-top-short'],
  ['七八岁的女孩，长卷发', 'child-top-long'],
  ['十二岁的男孩，平头', 'child-top-short'],
  ['小女孩，羊角辫', 'child-top-long'],
  ['几岁的孩子', 'child-top-short'],
  ['看不出岁数的男人', 'man-top-short'],
  // 头发。
  ['男，长长的风衣，黑发', 'man-coat-short'],
  ['男，黑长直，衬衫', 'man-top-long'],
  ['男，长着黑发，短袖', 'man-top-short'],
  ['女，短裙，长的棕色卷发', 'woman-skirt-long'],
  ['女，长裙，短的银色碎发', 'woman-skirt-short'],
  ['男，头发很长，披在肩上', 'man-top-long'],
  // 别人的年龄、以前的年龄和差几岁，都不算这个人是孩子；认不准的选成人。
  ['女，照顾五岁的弟弟，马尾', 'woman-top-long'],
  ['有个女儿，今年三岁，短发，围裙', 'woman-top-short'],
  ['男，三岁女儿的父亲', 'man-top-short'],
  ['她的弟弟五岁，她自己二十岁', 'woman-top-long'],
  ['男，养了一只五岁的猫', 'man-top-short'],
  ['比妹妹大三岁，女，长发', 'woman-top-long'],
  ['五岁时父母双亡，女剑客，长发', 'woman-top-long'],
  ['从八岁起学武的男人', 'man-top-short'],
  ['男，七岁学琴，长发', 'man-top-long'],
  ['幼儿园老师，温柔，长发', 'woman-top-long'],
  ['保护小女孩的男保镖，寸头', 'man-top-short'],
  ['他的妹妹，十八岁，马尾', 'woman-top-long'],
  ['女主的父亲，五十岁，灰色夹克', 'man-top-short'],
  ['有八岁的双胞胎儿子，自己三十五岁，男', 'man-top-short'],
  ['男，和六岁的女儿相依为命', 'man-top-short'],
  ['阿宝今年八岁，圆脸', 'child-top-short'],
  ['她只有七岁，羊角辫', 'child-top-long'],
  ['才六岁的小和尚，光头', 'child-top-short'],
  ['妹妹，五岁，双马尾', 'child-top-long'],
  ['看起来像八岁的男孩', 'child-top-short'],
  ['初中女孩，马尾', 'woman-top-long'],
  ['少年，黑色碎发', 'man-top-short'],
  ['男，不是短发，是长发', 'man-top-long'],
  ['男，头发不短，束起', 'man-top-long'],
  ['有双大眼睛的小女孩', 'child-top-short'],
  ['带着草帽的小男孩，七岁', 'child-top-short'],
  ['抱着布娃娃的六岁女孩', 'child-top-short'],
  ['有一头长发的女孩，八岁', 'child-top-long'],
  ['背着书包的小学生，短发', 'child-top-short'],
  ['和弟弟一起生活的十岁女孩，短发', 'child-top-short'],
  ['教八岁孩子弹琴的女老师', 'woman-top-long'],
  ['单亲妈妈，带着可爱的孩子，长发', 'woman-top-long'],
  ['退休教师，男，六十岁，有个五岁孙子', 'man-top-short'],
  // 没有写性别的，先写到的称呼是本人，后面提到的儿子、弟弟不是。
  ['妈妈，三十二岁，儿子上小学三年级，长发', 'woman-top-long'],
  ['妈妈，儿子上小学三年级，围裙，短发', 'woman-top-short'],
  ['母亲，四十岁，丈夫早逝，长发', 'woman-top-long'],
  ['奶奶，七十岁，儿子在外地打工，短发', 'woman-top-short'],
  ['姐姐，二十岁，弟弟还在上小学，马尾', 'woman-top-long'],
  ['姐姐今年二十岁，她弟弟很调皮', 'woman-top-long'],
  ['她，三十岁，哥哥是警察', 'woman-top-long'],
  ['爸爸，四十岁，女儿上小学，寸头', 'man-top-short'],
  ['爷爷，七十岁，奶奶，短发', 'man-top-short'],
  ['弟弟，十八岁，姐姐，卫衣', 'man-top-short'],
  // 开头就是儿子、弟弟的，说的是本人。
  ['弟弟穿着校服，八岁，短发', 'child-top-short'],
  ['弟弟穿着校服，十八岁', 'man-top-short'],
  ['儿子上小学三年级，短发', 'child-top-short'],
  ['儿子是警察，三十岁，短发', 'man-top-short'],
  ['妹妹很调皮，五岁，双马尾', 'child-top-long'],
  ['短发，弟弟穿着校服，八岁', 'child-top-short'],
  ['奶奶带大的少年，黑色碎发', 'man-top-short'],
  ['男，二十岁，奶奶，妈妈', 'man-top-short'],
  // 评审 #86 时写的。
  ['十八岁的女孩，黑色长直发，白衬衫牛仔裤', 'woman-top-long'],
  ['18岁少女，双马尾，水手服百褶裙', 'woman-skirt-long'],
  ['今年１６岁，短发，运动服', 'woman-top-short'],
  ['十岁的小男孩，寸头，背心短裤', 'child-top-short'],
  ['六七岁的女孩，扎两个小辫子，碎花裙', 'child-skirt-long'],
  ['十二三岁的男孩，头发很短', 'child-top-short'],
  ['十三四岁的少年，黑色碎发', 'man-top-short'],
  ['十几岁的男生，刘海遮眼，校服', 'man-top-short'],
  ['二十五岁，看起来像十岁，娃娃脸，齐肩短发', 'woman-top-short'],
  ['看起来像十岁的小女孩，其实活了三百年，银色长发', 'child-top-long'],
  ['十岁，但比同龄人高，马尾', 'child-top-long'],
  ['比同龄人高一头的初中男生，平头', 'man-top-short'],
  ['三十出头的男人，西装，短发', 'man-top-short'],
  ['年近五十的男人，花白头发', 'man-top-short'],
  ['六十多岁的老太太，头发盘成发髻，棉袄', 'woman-top-long'],
  ['七十岁的老头，光头，长袍', 'man-coat-short'],
  ['她是一位母亲，有个三岁的女儿，长卷发', 'woman-top-long'],
  ['带着五岁儿子的单身父亲，胡茬，夹克', 'man-top-short'],
  ['三岁丧母，今年十八岁，男，黑发', 'man-top-short'],
  ['两个孩子的妈妈，微胖，围裙', 'woman-top-long'],
  ['小孩子气的成年女人，波波头', 'woman-top-short'],
  ['像个孩子一样爱笑的青年男子，卷发', 'man-top-short'],
  ['女，长裙，黑色短发', 'woman-skirt-short'],
  ['男，长风衣，黑发', 'man-coat-short'],
  ['女，短裙，头发及腰', 'woman-skirt-long'],
  ['男，白发披肩，道袍', 'man-coat-long'],
  ['女，头发很长，一直到腰', 'woman-top-long'],
  ['女，头发不长，刚到下巴', 'woman-top-short'],
  ['男，长长的黑发束在脑后，长衫', 'man-coat-long'],
  ['女，中长发，微卷', 'woman-top-long'],
  ['女，长发剪短了，现在是齐耳', 'woman-top-short'],
  ['男，留着长头发，皮衣', 'man-top-long'],
  ['女，短短的头发，大眼睛', 'woman-top-short'],
  ['女，狼尾短发，工装裤', 'woman-top-short'],
  ['女，大波浪卷发', 'woman-top-long'],
  ['男，头发扎成小揪，短袖', 'man-top-long'],
  ['小学三年级学生，男，书包', 'child-top-short'],
  ['婴儿，包在襁褓里', 'child-top-short'],
  ['８岁半的男孩，西瓜头', 'child-top-short'],
  ['十周岁生日的女孩，公主裙，长发', 'child-skirt-long'],
  ['一百二十岁的老爷爷，白胡子', 'man-top-short'],
  ['高中女生，长筒袜，短发', 'woman-top-short'],
  ['青年男人，25-30岁，短发', 'man-top-short'],
  ['他，外卖员，头盔，黄色外套', 'man-top-short'],
  ['小伙子，寸头，工服', 'man-top-short'],
  ['少年，十七，白衬衫', 'man-top-short'],
  ['女孩，黑长直，风衣', 'child-coat-long'],
  ['三个人里最小的弟弟，九岁，短发', 'child-top-short'],
  ['半大小子，十来岁，短发', 'child-top-short'],
  ['外婆，80岁，银白短发，对襟衫', 'woman-top-short'],
])('按描述先选底图：%s', (text, name) => {
  // 前面总有“角色 · 造型”那一行。写在外貌里和写在这一身里都一样，分开写在两处也一样。
  const title = '小满 · 日常';
  const [first = '', ...rest] = text.split('，');
  for (const [appearance, description] of [
    [null, text],
    ['', text],
    [text, ''],
    [first, rest.join('，')],
  ] as const) {
    const sheet = guessSheet({ title, appearance, description });
    expect(sheetAsset(sheet), `${appearance} / ${description}`).toBe(`sheets/${name}.png`);
  }
});

test('标题里写着是谁的，也认得，但是不当作描述里已经写了本人', () => {
  const guess = (title: string, description: string) =>
    guessSheet({ title, appearance: '', description }).figure;
  expect(guess('单亲妈妈 · 日常', '三十二岁，儿子刚上小学')).toBe('woman');
  expect(guess('弟弟 · 校服', '弟弟穿着校服，八岁')).toBe('child');
  expect(guess('妈妈的儿子 · 校服', '儿子上小学三年级')).toBe('child');
});

test('描述写得特别长、特别怪，也很快选好', () => {
  const started = performance.now();
  for (const text of [
    '有',
    '，儿子',
    '，儿子上学',
    '妈妈',
    '照顾带着',
    '一',
    '三岁',
    '有一个',
    '像孩子',
    '长直发',
  ]) {
    const description = text.repeat(Math.ceil(8000 / text.length));
    guessSheet({ title: '小满 · 日常', appearance: '妈妈', description });
  }
  expect(performance.now() - started).toBeLessThan(1000);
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

const request = (changes: Partial<ImageRequest>): ImageRequest => ({
  jobId: 'job',
  operation: 'sheet',
  prompt: 'young woman',
  seed: 7,
  aspectRatio: null,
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
