import { expect, type Page, test } from '@playwright/test';
import { type H3Image, startH3Image } from '../test/support/h3-image.ts';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { inStudio, SELF_HOSTED, SELF_HOSTED_IMAGE_PORT, SPEECH_KEY } from './studios.ts';
import {
  answer,
  choose,
  fillBudget,
  openReadyShot,
  openSecondLook,
  save,
  signIn,
} from './support.ts';

/** 用自己部署的 H3-Image 给角色出图，机器是本机的假服务。第一条接好，后面的都要用它。 */
test.describe.configure({ mode: 'serial' });
test.use(inStudio(SELF_HOSTED));
let machine: H3Image;
test.beforeAll(async () => {
  machine = await startH3Image({ port: SELF_HOSTED_IMAGE_PORT });
});
test.afterAll(() => machine.stop());

const SLOW = { timeout: 30_000 };
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const bar = (page: Page) => region(page, '出图');
const results = (page: Page) => region(page, '出好的图');
const thumb = (page: Page, number: number) =>
  results(page).getByRole('button', { name: new RegExp(`^第 ${number} [套张]`) });
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });

/** 像网页一样发一次请求。 */
const send = (page: Page, method: string, url: string, body?: object) =>
  page.evaluate(
    async ([how, where, content]) => {
      const response = await fetch(where, {
        method: how,
        ...(content && { headers: { 'content-type': 'application/json' }, body: content }),
      });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
    [method, url, body ? JSON.stringify(body) : ''] as const,
  );
const lookImage = async (page: Page) =>
  (await send(page, 'GET', '/api/model-settings')).purposes.find(
    ({ purpose }: { purpose: string }) => purpose === 'look_image',
  );
const chosen = async (page: Page) => (await lookImage(page)).image;
const choosePicture = async (page: Page, image: object) =>
  send(page, 'PATCH', '/api/purposes/look_image', {
    version: (await lookImage(page)).version,
    saveId: crypto.randomUUID(),
    image,
  });

test('接入：和官方的并列，只填地址；选给角色和地点，写明不另外计费', async ({ page }) => {
  await signIn(page);
  await page.goto('/models/image/new');
  await expect(page.getByRole('link', { name: 'MiniMax', exact: true })).toBeVisible();
  await page.getByRole('link', { name: '自部署 H3-Image' }).click();
  await expect(page.getByRole('link', { name: '它的许可协议' })).toHaveAttribute(
    'href',
    'https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE',
  );
  await page.getByLabel('接口地址').fill(machine.url);
  await button(page, /^保存/).click();
  const card = region(page, 'H3 图片机器');
  await card.getByRole('button', { name: '测试连接' }).click();
  await expect(card).toContainText('能连上，机器上有 H3-Image');
  await expect(card.getByRole('row', { name: /自部署 H3-Image/ })).toContainText('不另外计费');
  await expect(card).not.toContainText(/价目|[0-9] 元/);
  for (const name of ['角色定稿图', '地点定稿图']) {
    const purpose = region(page, name);
    await choose(purpose.getByRole('combobox'), 'H3 图片机器 · 自部署 H3-Image');
    await expect(purpose).toContainText('studio 不另外计费');
  }
  await card.getByRole('switch').click();
  await answer(page, '还在排队、没有交给机器的图会马上结束', '取消');
  for (const theme of THEMES) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.reload();
    await expect(card).toBeVisible();
    await checkAccessibility(theme)(page, `自部署的图片供应商，${theme}`);
  }
});

test('换造型：带上定稿的脸和正面，没有付费的按钮和确认；照着改、换颜色也一样；再出会先问', async ({
  page,
}) => {
  test.slow();
  await openSecondLook(page, '自己的机器出图');
  await fillBudget(bar(page), '100');
  await bar(page).getByRole('radio', { name: '1 套' }).check();
  const references = bar(page).getByRole('group', { name: /^带上这几张/ });
  await expect(references.getByRole('checkbox', { name: '“校服”定稿的脸部特写' })).toBeChecked();
  await expect(references.getByRole('checkbox', { name: '“校服”定稿的正面' })).toBeChecked();
  await expect(bar(page)).toContainText('按你自己的机器计时，studio 不另外计费');
  await expect(bar(page)).not.toContainText(/真实花费|[0-9] 元/);
  await expect(bar(page).getByLabel('模拟哪种情况')).toHaveCount(0);
  const generate = button(page, '出 1 套（不另外计费）');
  await expect(generate).not.toHaveClass(/paid/);

  machine.state.runMs = 3000;
  await generate.click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(bar(page)).toContainText('已提交，正在出 1 套');
  await generate.click();
  await answer(page, '再排几张吗？', '取消');
  await expect(thumb(page, 1)).toBeVisible(SLOW);
  machine.state.runMs = 0;
  expect(machine.drawn).toHaveLength(1);
  expect(machine.drawn[0]?.images).toHaveLength(3);
  await results(page).getByText('怎么画的').click();
  await expect(results(page)).toContainText('<Picture 2>、<Picture 3> 是这个人已经定稿的样子');
  await expect(results(page)).toContainText('不另外计费');

  await results(page).getByLabel('想改这一套的哪里，用中文写').fill('围巾换成黑色');
  await button(page, '照着改，出 1 套（不另外计费）').click();
  await expect(thumb(page, 2)).toBeVisible(SLOW);
  await button(page, '换颜色').click();
  const recolor = region(page, '换颜色');
  await choose(recolor.getByLabel('给什么换', { exact: true }), '头发');
  await choose(recolor.getByLabel('换成什么颜色', { exact: true }), '深蓝');
  await recolor.getByRole('button', { name: '换颜色（不另外计费）' }).click();
  await expect(thumb(page, 3)).toBeVisible(SLOW);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('机器没开：提交之前就说；提交了先排着，不转；开好自动画', async ({ page }) => {
  test.slow();
  await openSecondLook(page, '图片机器没开');
  await fillBudget(bar(page), '100');
  await bar(page).getByRole('radio', { name: '1 套' }).check();
  await machine.turnOff();
  await page.reload();
  await expect(bar(page)).toContainText('“H3 图片机器”没有开，或者隧道断了', SLOW);
  await expect(bar(page)).toContainText('30 分钟之内开好就自动接着交');
  await bar(page).getByRole('radio', { name: '1 套' }).check();
  await button(page, '出 1 套（不另外计费）').click();
  await expect(bar(page)).toContainText('机器没开，还有 1 套在排着', SLOW);
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  for (const theme of THEMES) {
    // 收着的提示词里也有输入框，不重新打开就换颜色的话，它们的渐变一直不结束。
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.reload();
    await expect(bar(page)).toContainText('机器没开，还有 1 套在排着', SLOW);
    await checkAccessibility(theme)(page, `图片机器没开，${theme}`);
  }
  // 排着的时候把模型换成官方的，也不能把官方要等多久写在它上面。
  const own = await chosen(page);
  const official = await send(page, 'POST', '/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: 'MiniMax', protocol: 'minimax' },
    ...{ auth: 'bearer', region: 'cn', key: SPEECH_KEY },
  });
  await choosePicture(page, { providerId: official.id, modelId: 'minimax:h3-image' });
  await expect(button(page, /^花 .* 出/)).toBeVisible();
  await expect(bar(page)).toContainText('开好就自动接着画');
  await expect(bar(page)).not.toContainText('一般半分钟');
  await choosePicture(page, own);
  await machine.reconnect();
  await expect(thumb(page, 1)).toBeVisible(SLOW);
});

test('给的不是图：没有保存下来，结束时不说会花钱', async ({ page }) => {
  test.slow();
  await openSecondLook(page, '给的不是图');
  await fillBudget(bar(page), '100');
  await bar(page).getByRole('radio', { name: '1 套' }).check();
  const b64_json = Buffer.from('不是图片').toString('base64');
  machine.next('edits', () => ({ status: 200, body: { data: [{ b64_json }] } }));
  await button(page, '出 1 套（不另外计费）').click();
  await button(page, '不等了，结束这个任务').click(SLOW);
  const question = await answer(page, '确认不要这次的结果？', '不要，结束任务');
  expect(question).toContain('之后可以重新生成。');
  expect(question).not.toContain('花费');
  await expect(button(page, '不等了，结束这个任务')).toHaveCount(0);
});

test('开场图：整场一起出，选了才算；挪了人写明变了什么，看过照样用；改一处是新的一张', async ({
  page,
}) => {
  test.slow();
  const { sceneId, addShot } = await openReadyShot(page, { name: '开场图' });
  await addShot({ action: '转身' });
  await page.goto(`/scenes/${sceneId}/stage`);
  const own = region(page, '镜头 1 的开场图');
  const strip = page.getByRole('list', { name: '整场的开场图' });
  await expect(own).toContainText('会画进去：阿栀');
  machine.drawn.length = 0;
  await button(page, '出没有的 2 张').click();
  await expect(strip.getByRole('button', { name: /^镜头 1 .*1 张等你选$/ })).toBeVisible(SLOW);
  await expect(strip.getByRole('button', { name: /^镜头 2 .*1 张等你选$/ })).toBeVisible(SLOW);
  expect(machine.drawn).toHaveLength(2);
  await expect(button(page, /^出没有的/)).toHaveCount(0);
  await expect(page.getByRole('img', { name: '镜头 1 的开场图，第 1 张' })).toBeVisible();

  await own.getByRole('button', { name: '选它' }).click();
  await expect(own.getByText('选中的')).toBeVisible();
  await expect(strip.getByRole('button', { name: /^镜头 1 .*选好了$/ })).toBeVisible();

  // 一动手就换回站位图；没有保存时不能出。
  await page.getByRole('slider', { name: '阿栀的位置' }).focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(page.getByRole('img', { name: '镜头 1 开场的站位图' })).toBeVisible();
  await expect(own.getByRole('button', { name: '再出开场图' })).toBeDisabled();
  await expect(own).toContainText('先保存再出');
  await save(page);
  await expect(own).toContainText('选的这一张之后，阿栀的站位改过');
  // 镜头 2 出过、没有选，也对不上了，不能还说等着选。
  await page.getByRole('group', { name: '整场看哪一种' }).getByText('开场图').click();
  await expect(strip.getByRole('button', { name: /^镜头 2 .*出过的对不上了$/ })).toBeVisible();
  await own.getByRole('button', { name: '看过了，还用它' }).click();
  await expect(own).not.toContainText('可能对不上了');

  await own.getByRole('button', { name: '改一处' }).click();
  const dialog = page.getByRole('dialog', { name: '在第 1 张上改一处' });
  await dialog.getByLabel('改哪里').fill('手再高一点');
  await dialog.getByRole('button', { name: '出一张' }).click();
  await expect(own.getByRole('button', { name: '放大看第 2 张开场图' })).toBeVisible(SLOW);
  await expect(own).toContainText('手再高一点');
  // 选中的还是第 1 张。
  await expect(own.getByRole('listitem').filter({ hasText: '选中的' })).toContainText('第 1 张');

  // 没有反方向的空景时，朝那边拍的先说明。
  const back = region(page, '反方向的空景');
  await back.getByRole('button', { name: '出空景' }).click();
  await expect(back.getByRole('button', { name: '选它' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: '放大看', exact: true }).click();
  await expect(page.getByRole('dialog', { name: /开场图|站位图/ })).toBeVisible();
  await page.keyboard.press('Escape');
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await checkAccessibility(theme)(page, `开场图，${theme}`);
  }
});

test('开场图：先挪人再出整场，马上看得到画到哪里；机器停用之后，出过的照样能看、能选', async ({
  page,
}) => {
  test.slow();
  const { sceneId, addShot } = await openReadyShot(page, { name: '开场图停用' });
  await addShot({ action: '转身' });
  await page.goto(`/scenes/${sceneId}/stage`);
  const own = region(page, '镜头 1 的开场图');
  const strip = page.getByRole('list', { name: '整场的开场图' });
  await page.getByRole('slider', { name: '阿栀的位置' }).focus();
  await page.keyboard.press('Shift+ArrowLeft');
  // 刚保存好、还没有照新的舞台重新读到时，先不能点，不然会说“刚刚变了”。
  const held = Promise.withResolvers<void>();
  await page.route('**/api/scenes/*/pictures', async (route) => {
    if (route.request().method() === 'GET') await held.promise;
    await route.continue();
  });
  await save(page);
  await expect(button(page, '出没有的 2 张')).toBeDisabled();
  held.resolve();
  await button(page, '出没有的 2 张').click();
  await expect(strip).toBeVisible();
  await expect(strip.getByRole('button', { name: /^镜头 2 .*1 张等你选$/ })).toBeVisible(SLOW);
  await expect(own.getByRole('button', { name: '选它' })).toBeVisible(SLOW);

  const { providers } = await send(page, 'GET', '/api/model-settings');
  const { id } = providers.find(
    ({ protocol }: { protocol: string }) => protocol === 'self_hosted_h3_image',
  );
  await send(page, 'POST', `/api/providers/${id}/disable`, {});
  try {
    await page.reload();
    await expect(
      page.getByText(/图片机器“.+”停用了，不能再出。已经出好的照样能看、能选/),
    ).toBeVisible();
    await expect(own.getByRole('button', { name: '改一处' })).toBeDisabled();
    await expect(own.getByRole('button', { name: /出开场图$/ })).toHaveCount(0);
    await expect(button(page, /^出没有的/)).toHaveCount(0);
    // 没有出过的空景不用占地方。
    await expect(region(page, '正面的空景')).toHaveCount(0);
    await own.getByRole('button', { name: '选它' }).click();
    await expect(strip.getByRole('button', { name: /^镜头 1 .*选好了$/ })).toBeVisible();
    // 换到没有空景的那一面：下面没有地方出，不能叫人去出。
    await choose(page.getByRole('combobox', { name: '背后的空景' }), '反方向');
    await expect(page.getByText('图片机器现在用不了，还不能出')).toBeVisible();
  } finally {
    await send(page, 'POST', `/api/providers/${id}/restore`, {});
  }
});

test('开场图：机器没开时先说；排着的写明在等，不说正在画', async ({ page }) => {
  test.slow();
  const { sceneId } = await openReadyShot(page, { name: '开场图没开机' });
  await machine.turnOff();
  await page.goto(`/scenes/${sceneId}/stage`);
  await expect(page.getByText('没有开，或者隧道断了')).toBeVisible(SLOW);
  const own = region(page, '镜头 1 的开场图');
  await own.getByRole('button', { name: '出开场图' }).click();
  await expect(own.getByText('1 张等着，机器没开')).toBeVisible(SLOW);
  await expect(own.getByText('正在画')).toHaveCount(0);
  await machine.reconnect();
  await expect(own.getByRole('button', { name: '放大看第 1 张开场图' })).toBeVisible(SLOW);
});
