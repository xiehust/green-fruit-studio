import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { inStudio, PICKING, SPEECH_KEY } from './studios.ts';
import {
  answer,
  approveButton,
  choose,
  clickPaid,
  createItem,
  createLook,
  fillBudget,
  openStep,
  signIn,
  uploadLookImages,
} from './support.ts';

/** 用照官方文档写的假 MiniMax 出图。这一套 studio 从还没有选图片模型开始。 */
test.use(inStudio(PICKING));
// 第一条添加供应商、选好模型，后面的都要用它。
test.describe.configure({ mode: 'serial' });

const SLOW = { timeout: 30_000 };
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const bar = (page: Page) => region(page, '出图');
const results = (page: Page) => region(page, '出好的图');
const thumb = (page: Page, number: number) =>
  results(page).getByRole('button', { name: new RegExp(`^第 ${number} [套张]`) });
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });
const slot = (page: Page, name: string) => page.getByRole('img', { name, exact: true });

/** 定稿好一个造型，再给同一个角色建一个新的，停在新的那一页。 */
async function openSecondLook(page: Page, work: string) {
  await signIn(page);
  await createLook(page, work);
  await uploadLookImages(page);
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();
  await page.getByRole('link', { name: '← 阿栀' }).click();
  await createItem(page, '新建造型', '冬装', '灰色长大衣，红围巾');
}

test('加 MiniMax、选给角色和地点，直接用中文描述出图，用中文说改哪里，换颜色', async ({ page }) => {
  test.slow();
  await signIn(page);
  await createLook(page, '国内出图');
  const look = page.url();
  await page.getByRole('link', { name: '去选真实的图片模型' }).click();
  await region(page, '角色定稿图').getByRole('link', { name: '添加图片供应商' }).click();
  const choice = page.getByRole('main').getByRole('listitem').first();
  await expect(choice).toContainText('直接看中文描述，一张大约两毛钱。和配音是同一个密钥');
  await choice.getByRole('link', { name: 'MiniMax' }).click();
  await expect(page.getByRole('radio', { name: '国内站' })).toBeChecked();
  await page.getByLabel('密钥', { exact: true }).fill(SPEECH_KEY);
  await button(page, /^保存/).click();
  const provider = region(page, 'MiniMax');
  await expect(provider).toContainText('也用在配音里');
  await expect(provider).toContainText('按用量收费，照实际花过的估');
  await provider.getByRole('button', { name: '测试连接' }).click();
  await expect(provider).toContainText('密钥可以用');
  for (const [name, price] of [
    ['角色定稿图', '0.22'],
    ['地点定稿图', '0.20 元，其他角度 0.22'],
  ] as const) {
    const card = region(page, name);
    await choose(card.getByRole('combobox'), 'MiniMax · MiniMax-H3-Image');
    await expect(card).toContainText(`每张 ${price} 元`);
  }
  await provider.getByRole('switch').click();
  await answer(page, '会影响：角色定稿图、地点定稿图', '取消');
  await region(page, '下一步').getByRole('link', { name: '回到设定' }).click();
  await expect(page).toHaveURL(look);

  await fillBudget(bar(page), '100');
  await bar(page).getByRole('radio', { name: '2 套' }).check();
  // 直接看中文，不用先整理，也不用语言模型。
  await expect(bar(page)).toContainText('真实花费，发出去之后不能取消');
  await expect(bar(page).getByRole('group', { name: /^带上这几张/ })).toHaveCount(0);
  await clickPaid(button(page, '花 0.44 元 出 2 套'));
  const question = await answer(page, '会真的花钱', '花 0.44 元 出图');
  expect(question).toContain('描述和参考图会随请求发给 MiniMax（国内站）');
  expect(question).toContain('官方没有写保留多久');
  await expect(thumb(page, 2)).toBeVisible(SLOW);
  await results(page).getByText('怎么画的').click();
  await expect(results(page)).toContainText('造型：白衬衫，袖口挽起');
  await expect(results(page)).toContainText('图片模型改写成');

  await results(page).getByLabel('想改这一套的哪里，用中文写').fill('袖子放下来');
  await clickPaid(button(page, /^花 0\.50 元 照着改，出 2 套$/));
  await expect(thumb(page, 4)).toBeVisible(SLOW);
  await expect(results(page)).toContainText('只改图1 里的这一处：袖子放下来');

  await button(page, '换颜色').click();
  const recolor = region(page, '换颜色');
  await choose(recolor.getByLabel('给什么换', { exact: true }), '头发');
  await choose(recolor.getByLabel('换成什么颜色', { exact: true }), '深蓝');
  await clickPaid(recolor.getByRole('button', { name: '花 0.25 元 换颜色' }));
  await expect(thumb(page, 5)).toBeVisible(SLOW);
  await button(page, '放进图位').click();
  await expect(slot(page, '脸部特写')).toBeVisible();
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();

  await openStep(page, '设定');
  await createItem(page, '新建地点', '旧站台', '雨后，只有一盏灯');
  await bar(page).getByRole('radio', { name: '1 张' }).check();
  await clickPaid(button(page, '花 0.20 元 出 1 张'));
  await expect(thumb(page, 1)).toBeVisible(SLOW);
});

test('换造型默认带上已经定稿的脸和正面，写清楚是哪几张，能去掉，价格跟着变', async ({ page }) => {
  test.slow();
  await openSecondLook(page, '换造型');
  await fillBudget(bar(page), '100');
  await bar(page).getByRole('radio', { name: '1 套' }).check();
  const references = bar(page).getByRole('group', { name: /^带上这几张/ });
  const face = references.getByRole('checkbox', { name: '“校服”定稿的脸部特写' });
  const front = references.getByRole('checkbox', { name: '“校服”定稿的正面' });
  await expect(face).toBeChecked();
  await expect(front).toBeChecked();
  await expect(references).toContainText('每带一张，每套多 0.05 元');
  await expect(button(page, '花 0.32 元 出 1 套')).toBeEnabled();
  await front.uncheck();
  // 自己去掉的，价格变了不用先停住。
  await clickPaid(button(page, '花 0.27 元 出 1 套'));
  await answer(page, '会真的花钱', '花 0.27 元 出图');
  await expect(thumb(page, 1)).toBeVisible(SLOW);
  await results(page).getByText('怎么画的').click();
  await expect(results(page)).toContainText('“校服”定稿的脸部特写');
  await expect(results(page)).not.toContainText('“校服”定稿的正面');
  await expect(results(page)).toContainText('图2 是这个人已经定稿的样子');

  // 同意过花真钱，但是没有说过图会发给这一家的（例如以前只用过真的配音），也要先写明。
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('images-sent-to:')) localStorage.removeItem(key);
    }
  });
  await clickPaid(button(page, '花 0.27 元 出 1 套'));
  const sends = '第一次用 MiniMax-H3-Image，把描述和图发给它吗？';
  expect(await answer(page, sends, '花 0.27 元 出图')).toContain('发给 MiniMax（国内站）');
  await expect(thumb(page, 2)).toBeVisible(SLOW);
  // 说过一次就不再问。
  await clickPaid(button(page, '花 0.27 元 出 1 套'));
  await expect(thumb(page, 3)).toBeVisible(SLOW);
});

for (const theme of THEMES) {
  test(`无障碍检查（${theme === 'dark' ? '深色' : '浅色'}）：带参考图出图`, async ({ page }) => {
    test.slow();
    const check = checkAccessibility(theme);
    await page.addInitScript((value) => localStorage.setItem('theme', value), theme);
    await openSecondLook(page, `检查参考图${theme}`);
    await fillBudget(bar(page), '100');
    await expect(bar(page).getByRole('group', { name: /^带上这几张/ })).toBeVisible();
    await page.locator('.image-prompt summary').click();
    await check(page, '带上参考图，打开了提示词');
    expect(await bar(page).evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
    await page.goto('/models/image');
    await check(page, '用 MiniMax 出图的模型页');
  });
}
