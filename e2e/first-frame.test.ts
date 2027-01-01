import { expect, type Page, test } from '@playwright/test';
import { type H3Image, startH3Image } from '../test/support/h3-image.ts';
import { FULL_H3, type Omni, startOmni } from '../test/support/vllm-omni.ts';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { IMAGES, inStudio, OPENING_IMAGE_PORT, OPENING_VIDEO_PORT } from './studios.ts';
import { choose, openReadyShot, openTab, save, signIn } from './support.ts';

/** 从选好的开场图开始拍，见 ADR 0035。两台机器都是假的，出图和选图的细节在 self-hosted-images.test.ts。 */
test.describe.configure({ mode: 'serial' });
test.use(inStudio(IMAGES));
let painter: H3Image;
let omni: Omni;
test.beforeAll(async () => {
  painter = await startH3Image({ port: OPENING_IMAGE_PORT });
  omni = await startOmni({ port: OPENING_VIDEO_PORT, serves: 'h3' });
  omni.state.models = [FULL_H3];
});
test.afterAll(async () => {
  await painter.stop();
  await omni.stop();
});

const SLOW = { timeout: 30_000 };
const FINAL = '自部署 H3（定稿）';
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const panel = (page: Page) => region(page, '生成视频');

async function connect(page: Page) {
  const headers = { origin: new URL(page.url()).origin };
  for (const [name, protocol, baseUrl] of [
    ['开场图机器', 'self_hosted_h3_image', painter.url],
    ['视频机器', 'self_hosted_h3', omni.url],
  ] as const) {
    const response = await page.request.post('/api/providers', {
      headers,
      data: { requestId: crypto.randomUUID(), name, protocol, auth: 'none', baseUrl },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
}

test('舞台页一次把选好的送去拍：先看报价；还差英文的写明去哪里补；拍好的从开场图开始，短的能用上后面', async ({
  page,
}) => {
  test.slow();
  await signIn(page);
  await connect(page);
  const story = await openReadyShot(page, { name: '从开场图拍', durationMs: 2500 });
  const { sceneId, shotId, episodeId } = story;
  await page.goto(`/scenes/${sceneId}/stage`);
  const own = region(page, '镜头 1 的开场图');
  await expect(own).toContainText('用自部署的原版 H3 拍，就从这一张开始');
  const send = page.getByRole('button', { name: '拍选好的 1 个' });
  await own.getByRole('button', { name: '出开场图' }).click();
  await own.getByRole('button', { name: '选它' }).click(SLOW);
  await send.click();
  const dialog = page.getByRole('dialog', { name: /^从开场图开始拍/ });
  await expect(dialog.getByLabel('视频模型')).toContainText(FINAL);
  await expect(dialog).toContainText('还没有英文的拍摄说明');
  await expect(dialog.getByText('还没有的配音')).toHaveCount(0);
  // 作品平常用的模型不看英文，写英文的那一块藏着：点过去要直接看得到、写得了。
  await dialog.getByRole('link', { name: '去处理' }).click();
  await expect(page).toHaveURL(new RegExp(`/shots/${shotId}`));
  await expect(page.getByLabel('英文的拍摄说明')).toBeInViewport();
  await page.getByLabel('英文的拍摄说明').fill('阿栀 lifts the rim of the umbrella.');
  await page.getByLabel('要有的声音（英文）').fill('rain on the umbrella');
  await page.getByRole('button', { name: '保存', exact: true }).first().click();
  await expect(page.getByText('已保存').first()).toBeVisible();

  await page.goto(`/scenes/${sceneId}/stage`);
  await send.click();
  await expect(dialog).toContainText('从开场图第 1 张开始，出 1 个视频候选');
  await expect(dialog).toContainText('竖屏的还没有在真的机器上试过');
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await checkAccessibility(theme)(page, `从开场图开始拍的报价，${theme}`);
  }
  await dialog.getByRole('button', { name: /^做 1 个视频/ }).click();
  await expect(dialog.getByRole('button', { name: '关掉' })).toBeVisible(SLOW);
  await dialog.getByRole('button', { name: '关掉' }).click();
  await expect.poll(() => omni.jobs.size, SLOW).toBe(1);
  expect([...omni.jobs.values()][0]?.request.start?.frames).toBe(107);

  // 照这一张拍过的不再拍。
  await page.goto(`/shots/${shotId}`);
  await expect(page.getByRole('article', { name: '候选 1', exact: true })).toBeVisible(SLOW);
  await page.goto(`/scenes/${sceneId}/stage`);
  await send.click();
  await expect(dialog).toContainText('另有 1 段不用做，已经有了');
  await page.keyboard.press('Escape');

  await page.goto(`/episodes/${episodeId}/final`);
  await expect(page.getByText(/拍出来的有 4\.\d 秒，这里只用了前 2\.5 秒/)).toBeVisible(SLOW);
  await expect(page.getByRole('link', { name: '去把镜头的时长改长' })).toHaveAttribute(
    'href',
    new RegExp(shotId),
  );
});

test('画面里的人比舞台上多：填一共几个，没写是谁先不能出；选好之后拍的也照它', async ({ page }) => {
  const { sceneId } = await openReadyShot(page, { name: '三个一样的人' });
  await page.goto(`/scenes/${sceneId}/stage`);
  const own = region(page, '镜头 1 的开场图');
  const people = own.getByLabel(/^画面里一共几个人/);
  const draw = own.getByRole('button', { name: '出开场图' });
  await expect(draw).toBeEnabled();
  await people.fill('三');
  await expect(own).toContainText('不填就照舞台');
  await people.fill('3');
  await expect(own).toContainText('比舞台上多 2 个人，请在“另外要说的”里写明');
  await expect(draw).toBeDisabled();
  await own.getByLabel(/^另外要说的/).fill('左右各有一个长得一样的人');
  await expect(draw).toBeEnabled();
  await draw.click();
  await expect(own.getByText('一共 3 个人')).toBeVisible(SLOW);
  expect(painter.drawn.at(-1)?.prompt).toContain('Exactly three people in the picture');
});

test('生成那一栏看得到从哪张开始，能改成照老办法；模型不能的写明为什么；舞台动过的先提醒', async ({
  page,
}) => {
  test.slow();
  const { sceneId, shotId } = await openReadyShot(page, { name: '开场图怎么用' });
  await openTab(page, '生成');
  await expect(panel(page).getByLabel('从哪里开始拍')).toHaveCount(0);
  await page.goto(`/scenes/${sceneId}/stage`);
  const own = region(page, '镜头 1 的开场图');
  await own.getByRole('button', { name: '出开场图' }).click();
  await own.getByRole('button', { name: '选它' }).click(SLOW);
  await expect(own.getByText('选中的')).toBeVisible();

  await page.goto(`/shots/${shotId}`);
  await openTab(page, '生成');
  const from = panel(page).getByLabel('从哪里开始拍');
  await expect(from).toContainText('从选好的开场图开始（第 1 张）');
  // 作品默认的模型不能这样拍。
  await expect(panel(page)).toContainText('现在提交，会照老办法拍');
  await expect(panel(page)).toContainText(`把视频模型换成“${FINAL}”`);
  await choose(panel(page).getByLabel('视频模型'), FINAL);
  await expect(panel(page)).toContainText('从开场图第 1 张开始拍', SLOW);
  await expect(panel(page)).not.toContainText('现在提交，会照老办法拍');
  const plate = panel(page).getByLabel('一起带着空景');
  await expect(plate).toContainText('照景别自动');
  await choose(plate, '不带');
  await expect(panel(page)).toContainText('空景也不带', SLOW);

  await page.goto(`/scenes/${sceneId}/stage`);
  await page.getByRole('slider', { name: '阿栀的位置' }).focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await save(page);
  await page.goto(`/shots/${shotId}`);
  await openTab(page, '生成');
  await expect(panel(page)).toContainText('选好之后，阿栀的站位改过', SLOW);
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await checkAccessibility(theme)(page, `从开场图开始拍，${theme}`);
  }
  await choose(from, '照老办法拍，不用开场图');
  await expect(panel(page)).not.toContainText('从开场图第 1 张开始拍', SLOW);
  await expect(plate).toHaveCount(0);
});
