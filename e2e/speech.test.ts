import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { inStudio, SPEECH, SPEECH_KEY } from './studios.ts';
import {
  answer,
  changeAnswer,
  choose,
  clickPaid,
  openReadyShot,
  openTab,
  save,
  signIn,
} from './support.ts';

/** 用照官方文档写的假 MiniMax，走一遍真的配音。这一套 studio 从还没有配音供应商开始。 */
test.use(inStudio(SPEECH));
// 第一条添加供应商，后面的都要用它。
test.describe.configure({ mode: 'serial' });

const REAL = '温润男声';
const VOICE = 'minimax:Chinese (Mandarin)_Gentleman';
const OTHER = '新闻女声';
const OTHER_VOICE = 'minimax:Chinese (Mandarin)_News_Anchor';
const region = (page: Page, name: string) =>
  page.getByRole('region', { name, exact: true, includeHidden: true });
const speech = (page: Page) => region(page, '配音');
const SLOW = { timeout: 30_000 };

const shotIn = (page: Page) => new URL(page.url()).pathname.split('/')[2] as string;
/** 用接口给阿栀换音色，像在别处改的一样。 */
async function changeVoice(page: Page, voiceId: string, shotId = shotIn(page)) {
  const read = async (url: string) => (await page.request.get(url)).json();
  const shot = await read(`/api/shots/${shotId}`);
  const url = `/api/characters/${shot.lines[0].characterId}`;
  const { version } = await read(url);
  const response = await page.request.patch(url, {
    headers: { origin: new URL(page.url()).origin },
    data: { version, saveId: crypto.randomUUID(), voiceId },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return shot.lines[0].characterId as string;
}

/** 去阿栀的角色页。 */
async function openCharacter(page: Page) {
  const { lines } = await (await page.request.get(`/api/shots/${shotIn(page)}`)).json();
  await page.goto(`/characters/${lines[0].characterId}`);
}

test('还没有供应商：配音那一类写明是模拟的，角色页写去哪里添加；添加时先选好国内站', async ({
  page,
}) => {
  await openReadyShot(page, { name: '还没有真的声音', text: '你来了。' });
  await expect(speech(page)).toContainText('生成的是模拟配音');
  await expect(speech(page).getByRole('button', { name: /^花 / })).toHaveCount(0);
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '模型' })
    .click();
  await page.getByRole('main').getByRole('link', { name: /^配音/ }).click();
  const card = region(page, '角色的配音');
  await expect(card).toContainText('现在只有模拟的提示音');
  await card.getByRole('link', { name: '添加配音供应商' }).click();
  await page.getByRole('link', { name: 'MiniMax' }).click();
  await expect(page.getByRole('radio', { name: '国内站' })).toBeChecked();
  const form = page.locator('form');
  await expect(form).toContainText('要求在中国大陆境内使用');
  await expect(form).toContainText('请求是从装 studio 的这台电脑发出的');
  await expect(page.getByRole('link', { name: /开放平台（国内站）/ })).toHaveAttribute(
    'href',
    'https://platform.minimax.cn',
  );
  await page.getByText('国际站', { exact: true }).click();
  await expect(form).toContainText('按美元收费');
  await page.getByText('国内站', { exact: true }).click();
  await page.getByLabel('密钥', { exact: true }).fill(SPEECH_KEY);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const provider = region(page, 'MiniMax');
  await expect(provider).toContainText('国内站');
  await expect(provider).toContainText('3.5 元一万字符');
  await provider.getByRole('button', { name: '测试连接' }).click();
  await expect(provider).toContainText('密钥可以用，这个账号有 64 个系统音色');
  await expect(card).toContainText('还没有角色用真的音色');
});

test('给角色选真的音色：先花几分钱试听，做过一次别的作品直接听；配音用付费按钮', async ({
  page,
}) => {
  await openReadyShot(page, { name: '真的声音', text: '你说过会等我的。' });
  const shotUrl = page.url();
  await openCharacter(page);
  await choose(page.getByLabel('音色'), REAL);
  await expect(page.locator('.voice-field')).toContainText('给这个角色配音会真的花钱');
  const sample = region(page, `试听：${REAL}`);
  await clickPaid(sample.getByRole('button', { name: /^花 0\.03 元 做试听/ }));
  await answer(page, '真的音色 会真的花钱', '花 0.03 元 做试听');
  await expect(sample.getByRole('button', { name: `播放试听：${REAL}` })).toBeVisible(SLOW);
  await expect(sample.getByRole('button', { name: /^花 / })).toHaveCount(0);
  await save(page);
  await expect(page.getByText('已保存').first()).toBeVisible();

  await page.goto(shotUrl);
  await openTab(page, '画面和台词');
  await expect(speech(page)).toContainText('会真的花钱：3.5 元一万字符');
  await clickPaid(speech(page).getByRole('button', { name: '花 0.01 元生成 1 句配音' }));
  const take = speech(page).getByRole('article', { name: /^配音候选 1/ });
  await expect(take).toContainText(REAL, SLOW);
  await expect(take).toContainText('0.01 元');
  await expect(take).not.toContainText('模拟');
  // 做好了不算价格变了，马上还能再做一遍。
  await expect(page.getByRole('button', { name: '按现在的价格' })).toHaveCount(0);
  await clickPaid(speech(page).getByRole('button', { name: '花 0.01 元重做' }));
  await expect(speech(page).getByRole('article', { name: /^配音候选 2/ })).toBeVisible(SLOW);

  // 试听全部作品共用。
  await openReadyShot(page, { name: '另一部', text: '好。' });
  await openCharacter(page);
  // 音色多，打字就能找；听过的标出来，排在这一组的最前面。
  const options = page.getByRole('option');
  await page.getByLabel('音色').click();
  const man = page.getByRole('group', { name: '真的声音 · 男声' }).getByRole('option');
  await expect(man.first()).toHaveText(`${REAL}（听过）`);
  await page.keyboard.type('不存在的');
  await expect(page.getByRole('dialog')).toContainText('没有找到');
  await page.getByRole('combobox', { name: /^找音色/ }).fill('温润男');
  await expect(options).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(options).toHaveCount(0);
  await expect(sample.getByRole('button', { name: `播放试听：${REAL}` })).toBeVisible();
  // 再打开时停在选中的那个。
  await page.getByLabel('音色').click();
  await expect(options.filter({ hasText: REAL })).toHaveAttribute('aria-selected', 'true');
  await expect(options.filter({ hasText: REAL })).toBeInViewport();
});

test('角色页开着时，音色在别处换成真的：试听的按钮先停住', async ({ page }) => {
  await openReadyShot(page, { name: '别处换了角色的音色', text: '你来了。' });
  const shotId = shotIn(page);
  await openCharacter(page);
  await expect(page.getByLabel('音色')).toContainText('模拟');
  await changeVoice(page, OTHER_VOICE, shotId);
  const sample = region(page, `试听：${OTHER}`);
  await expect(sample).toContainText('刚才是 没有要花钱的试听', SLOW);
  await expect(sample.getByRole('button', { name: /^花 / })).toBeDisabled();
});

test('音色在别处从模拟换成真的：按钮先停住，说清楚再让点；自己改台词改出来的价格不停', async ({
  page,
}) => {
  await openReadyShot(page, { name: '别处换了音色', text: '你来了。' });
  await expect(speech(page).getByRole('button', { name: /^生成 1 句配音/ })).toBeVisible();
  await changeVoice(page, VOICE);
  const pay = speech(page).getByRole('button', { name: /^花 0\.01 元生成 1 句配音/ });
  await expect(pay).toBeVisible(SLOW);
  await expect(pay).toBeDisabled();
  await expect(speech(page)).toContainText('刚才是 没有要花钱的配音；现在是 1 句真的配音');
  await page.waitForTimeout(1100);
  await speech(page).getByRole('button', { name: '按现在的价格' }).click();
  // 台词长了，价格是自己改出来的。
  await speech(page).getByRole('textbox', { name: /台词/ }).first().fill('等'.repeat(100));
  await save(page);
  const dearer = speech(page).getByRole('button', { name: /^花 0\.07 元生成 1 句配音/ });
  await expect(dearer).toBeVisible(SLOW);
  await expect(speech(page).getByRole('button', { name: '按现在的价格' })).toHaveCount(0);
  await clickPaid(dearer);
  await answer(page, '真的音色 会真的花钱', '花 0.07 元 配音');
  await expect(speech(page).getByRole('article', { name: /^配音候选 1/ })).toBeVisible(SLOW);
});

test('一句台词单独定怎么念：台词不变，旧的配音说明改了什么，重做之后就按新的念', async ({
  page,
}) => {
  await openReadyShot(page, { name: '怎么念', text: '你怎么在这里！走吧' });
  const card = page.getByRole('group', { name: '第 1 句台词' });
  await card.getByText('怎么念：自动').click();
  await expect(card).toContainText('模拟的声音，用不上怎么念');
  await changeVoice(page, VOICE);
  // 刚从模拟变成真的，先停住。
  await expect(speech(page)).toContainText('刚才是 没有要花钱的配音', SLOW);
  await page.waitForTimeout(1100);
  await speech(page).getByRole('button', { name: '按现在的价格' }).click();
  await clickPaid(speech(page).getByRole('button', { name: '花 0.01 元生成 1 句配音' }));
  await answer(page, '真的音色 会真的花钱', '花 0.01 元 配音');
  const takes = speech(page).getByRole('article', { name: /^配音候选/ });
  await expect(takes).toHaveCount(1, SLOW);

  await choose(card.getByLabel('情绪'), '惊讶');
  await choose(card.getByLabel('语速'), '1.2 倍（快）');
  await card.getByRole('button', { name: '加一声笑、喘气或叹气' }).click();
  await choose(card.getByLabel('第 1 句加的第 1 个声音'), '倒吸一口气');
  await choose(card.getByLabel('第 1 句第 1 个声音放在哪里'), '放在“你怎么在这里！”后面');
  await expect(card).toContainText('你怎么在这里！【倒吸一口气】走吧');
  await save(page);
  const how = '惊讶，语速 1.2 倍，中间倒吸一口气';
  await expect(card.getByText(`怎么念：${how}`)).toBeVisible();
  await expect(takes.first()).toContainText('怎么念改了', SLOW);
  await expect(takes.first()).toContainText(how);
  await expect(card.getByLabel('台词原文')).toHaveValue('你怎么在这里！走吧');
  await clickPaid(speech(page).getByRole('button', { name: '有影响，花 0.01 元重做' }));
  await expect(speech(page).getByRole('article', { name: /^配音候选 2/ })).toContainText(how, SLOW);

  await openCharacter(page);
  await choose(page.getByLabel('音高'), '\\+2（高）');
  await save(page);
  await expect(page.getByText('已保存').first()).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('音高')).toContainText('+2');
});

test('换了站点：页面写明旧的音色要重新选，不会悄悄换掉', async ({ page }) => {
  await openReadyShot(page, { name: '没有这个音色', text: '你来了。' });
  await changeVoice(page, 'minimax:male-qn-qingse');
  await expect(speech(page).getByRole('button', { name: /^花 / })).toBeVisible(SLOW);
  await changeAnswer(page, '**/api/voices', (voices: { id: string }[]) =>
    voices.filter(({ id }) => id !== 'minimax:male-qn-qingse'),
  );
  await openCharacter(page);
  await expect(page.getByLabel('音色')).toContainText('原来的音色已不在列表里，请重新选择');
});

test('批量里真的配音和模拟的分开写，用付费按钮', async ({ page }) => {
  await openReadyShot(page, { name: '批量配音', text: '你来了。' });
  await changeVoice(page, VOICE);
  const shotId = shotIn(page);
  await page.getByRole('link', { name: '画布' }).first().click();
  await page.getByRole('button', { name: /补齐/ }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.batch-item').first()).toContainText(`配 1 句台词（音色：${REAL}）`);
  await expect(dialog).toContainText('真实花费 0.01 元');
  // 框开着时，别处把真的音色换成了另一个：价格没有变，也要停住写明。
  await expect(dialog.getByRole('button', { name: '花 0.01 元 做 1 句配音' })).toBeEnabled();
  await changeVoice(page, OTHER_VOICE, shotId);
  await expect(dialog).toContainText(`音色：${OTHER}`, SLOW);
  await expect(dialog.getByRole('button', { name: '花 0.01 元 做 1 句配音' })).toBeDisabled();
  await expect(dialog.getByRole('status').filter({ hasText: REAL })).toContainText('刚才是');
  await page.waitForTimeout(1100);
  await dialog.getByRole('button', { name: '按现在的价格' }).click();
  await clickPaid(dialog.getByRole('button', { name: '花 0.01 元 做 1 句配音' }));
  await answer(page, '真的音色 会真的花钱', '花 0.01 元 生成');
  await expect(dialog).toContainText('1 个做好了', SLOW);
});

for (const color of THEMES) {
  const theme = color === 'dark' ? '深色' : '浅色';
  const check = checkAccessibility(color);
  test(`${theme}下的无障碍检查：配音供应商、选音色和真的配音`, async ({ page }) => {
    test.slow();
    await page.addInitScript((value) => localStorage.setItem('theme', value), color);
    await signIn(page);
    await page.goto('/models/speech');
    await expect(region(page, 'MiniMax')).toBeVisible();
    await check(page, '模型页的配音');
    await openReadyShot(page, { name: `无障碍${theme}`, text: '你来了。' });
    const characterId = await changeVoice(page, VOICE);
    await expect(speech(page).getByRole('button', { name: /^花 / })).toBeVisible(SLOW);
    await page.getByText('怎么念：自动').click();
    await page.getByRole('button', { name: '加一声笑、喘气或叹气' }).click();
    await check(page, '镜头里真的配音');
    await page.goto(`/characters/${characterId}`);
    await expect(region(page, `试听：${REAL}`)).toBeVisible();
    await check(page, '角色的音色');
    await page.getByLabel('音色').click();
    await check(page, '音色的列表', { popup: true });
  });
}
