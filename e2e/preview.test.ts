import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { buildEpisode, type PlannedShot } from './episode.ts';
import { answer } from './support.ts';

const strip = (page: Page) => page.getByRole('region', { name: '整集预演' });
const play = (page: Page) => strip(page).getByRole('button', { name: '播放', exact: true });
const pause = (page: Page) => strip(page).getByRole('button', { name: '暂停', exact: true });
const track = (page: Page) => strip(page).getByRole('slider', { name: '时间条' });
const heading = (page: Page, number: number) =>
  expect(page.getByRole('heading', { level: 1 })).toHaveText(`镜头 ${number}`);
const at = (page: Page, number: number, timeout = 5000) =>
  expect(track(page)).toHaveAttribute('aria-valuetext', new RegExp(`^镜头 ${number}( |，)`), {
    timeout,
  });

const stills = (...seconds: number[]): PlannedShot[] =>
  seconds.map((one, index) => ({ seconds: one, video: 'none', startsScene: index === 2 }));

const list = (page: Page) => page.getByRole('navigation', { name: '这一集的镜头' });

test('在窄条里选镜头，页面跟着换；在页面上选，窄条移过去；按得很快也对得上', async ({ page }) => {
  await buildEpisode(page, '互相跟着', stills(1, 1, 2, 3));
  await expect(strip(page)).toContainText('还没有视频，先用“旧站台”的定稿图');
  await track(page).focus();
  await page.keyboard.press('ArrowRight');
  await heading(page, 2);
  await at(page, 2);
  // 页面还没换过去就又按回来，最后停在按的地方。
  for (let round = 0; round < 3; round += 1) {
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
  }
  await page.waitForTimeout(500);
  await heading(page, 2);
  await at(page, 2);
  await list(page).getByRole('link').nth(1).click();
  await heading(page, 1);
  await at(page, 1);
});

test('播放时页面选中的镜头和付费按钮都不变，只标出正在放哪个；人点了才换，没保存的先问', async ({
  page,
}) => {
  const { shotIds } = await buildEpisode(page, '播放不换页', stills(4, 1, 3, 3));
  await page.getByRole('tab', { name: '生成' }).click();
  const generate = page.getByRole('button', { name: /^生成视频，/ });
  const seen = new Set<string>();
  page.on('framenavigated', (frame) => seen.add(new URL(frame.url()).pathname));
  const before = await generate.elementHandle();
  await play(page).click();
  await at(page, 3, 10_000);
  await expect(list(page).getByRole('link', { name: /正在放/ })).toHaveAttribute(
    'href',
    `/shots/${shotIds[2]}`,
  );
  await expect(strip(page).locator('[data-selected] b')).toHaveText('1');
  await expect(strip(page).locator('[data-head] b')).toHaveText('3');
  await expect(list(page).locator('[aria-current=page]')).toHaveAttribute(
    'href',
    `/shots/${shotIds[0]}`,
  );
  // 暂停也不换。
  await pause(page).click();
  await expect(list(page).getByText('正在放')).toHaveCount(0);
  await page.waitForTimeout(300);
  await heading(page, 1);
  expect([...seen]).toEqual([]);
  // 还是原来那个按钮，没有重新画过。
  expect(await before?.evaluate((button) => button.isConnected)).toBe(true);

  await page.getByRole('tab', { name: '画面和台词' }).click();
  await page.getByLabel('动作').fill('写到一半');
  const go = strip(page).getByRole('button', { name: '去这个镜头' });
  await go.click();
  await answer(page, '有未保存的修改', '留在这里');
  await heading(page, 1);
  await expect(page.getByLabel('动作')).toHaveValue('写到一半');
  // 留下之后，再点还是会问。
  await go.click();
  await answer(page, '有未保存的修改', '离开，不保存');
  await heading(page, 3);
  await at(page, 3);
  await expect(go).toHaveCount(0);
});

test('循环这一场：到了结尾回到这一场的开头，移到别的场就不再循环', async ({ page }) => {
  await buildEpisode(page, '循环一场', stills(1, 1, 5));
  const loop = strip(page).getByRole('button', { name: '循环这一场' });
  await loop.click();
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await play(page).click();
  await at(page, 2);
  await at(page, 1);
  await at(page, 2);
  await track(page).focus();
  await page.keyboard.press('End');
  await at(page, 3);
  await expect(loop).toHaveAttribute('aria-pressed', 'false');
  await expect(pause(page)).toBeVisible();
});

test('有一段视频读不到时写明并跳过，接着放后面的；再读一次就好了', async ({ page }) => {
  test.slow();
  const { timeline, shotIds } = await buildEpisode(page, '读不到', [
    { seconds: 2, video: 'none' },
    { seconds: 4, video: 'latest' },
    { seconds: 3, video: 'none' },
  ]);
  const picture = timeline.shots[1]?.picture;
  const broken = `**/api/media/${picture?.kind === 'video' ? picture.mediaId : ''}`;
  await page.route(broken, (route) => route.abort());
  await page.goto(`/shots/${shotIds[0]}`);
  await play(page).click();
  await expect(strip(page).getByRole('status')).toContainText('镜头 2 的视频没有读到，会跳过');
  await at(page, 3);
  await expect(play(page)).toBeVisible({ timeout: 10_000 });

  await page.unroute(broken);
  await strip(page).getByRole('button', { name: '再读一次' }).click();
  await expect(strip(page).getByRole('status')).toBeHidden();
  await track(page).focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await at(page, 2);
  await expect(strip(page).locator('.preview-slot.front')).toHaveAttribute('data-kind', 'video');
});

test('看的时候有镜头刚生成好：不打断，提示一下，点了才换上；停着时自动换上', async ({ page }) => {
  test.slow();
  const { shotIds, submitVideo } = await buildEpisode(page, '刚生成好', [
    { seconds: 30, video: 'none' },
    { seconds: 4, video: 'none' },
    { seconds: 4, video: 'none' },
  ]);
  const [first = '', second = '', third = ''] = shotIds;
  await submitVideo(second);
  await page.goto(`/shots/${first}`);
  await play(page).click();
  const message = strip(page).getByRole('status');
  await expect(message).toContainText('镜头 2 有更新，现在放的还是原来的', { timeout: 30_000 });
  await expect(pause(page)).toBeVisible();
  await message.getByRole('button', { name: '换上新的' }).click();
  await expect(message).toBeHidden();
  await expect(pause(page)).toBeVisible();
  await at(page, 1);
  await track(page).focus();
  await page.keyboard.press('ArrowRight');
  await expect(strip(page)).toContainText('最新的视频，还没选用');
  await expect(strip(page).locator('.preview-slot.front')).toHaveAttribute('data-kind', 'video');

  await page.keyboard.press('Space');
  await submitVideo(third);
  await page.goto(`/shots/${third}`);
  await expect(strip(page)).toContainText('还没有视频');
  await expect(strip(page)).toContainText('最新的视频，还没选用', { timeout: 30_000 });
  await expect(message).toBeHidden();
});

test('正在放的这个镜头自己有了更新：换上新的，接着放，不会停在“正在读取”', async ({ page }) => {
  test.slow();
  const { shotIds, submitVideo } = await buildEpisode(page, '换掉眼前的', [
    { seconds: 15, video: 'none' },
    { seconds: 4, video: 'latest' },
    { seconds: 4, video: 'latest' },
  ]);
  const [first = ''] = shotIds;
  await submitVideo(first);
  await page.goto(`/shots/${first}`);
  await play(page).click();
  const message = strip(page).getByRole('status');
  await expect(message).toContainText('镜头 1 有更新', { timeout: 14_000 });
  await message.getByRole('button', { name: '换上新的' }).click();
  await expect(strip(page).locator('.preview-slot.front')).toHaveAttribute('data-kind', 'video');
  await expect(strip(page).getByText('正在读取…')).toHaveCount(0);
  await expect(pause(page)).toBeVisible();
  // 一直放到最后，后面的也照样换得上。
  await at(page, 3, 25_000);
  await expect(play(page)).toBeVisible({ timeout: 10_000 });
});

for (const color of THEMES) {
  test(`窄条通过无障碍检查：${color}`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem('theme', value), color);
    await buildEpisode(page, `窄条 ${color}`, [
      { seconds: 4, text: '你来了。', video: 'none' },
      { seconds: 4, video: 'none' },
    ]);
    // 页面刚刷新过。窄条、左边的列表和镜头各读各的，都显示出来了才检查，不然查到的是一张空的页面。
    await heading(page, 1);
    await expect(list(page).getByRole('link', { name: / 秒/ })).toHaveCount(2);
    await at(page, 1);
    await expect(play(page)).toBeEnabled();
    await checkAccessibility(color)(page, '镜头页下面的窄条');
  });
}
