import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { buildEpisode, type PlannedShot } from './episode.ts';
import { listedShot, openTab, save, shotList } from './support.ts';

const strip = (page: Page) => page.getByRole('region', { name: '整集预演' });
const play = (page: Page) => strip(page).getByRole('button', { name: '播放', exact: true });
const pause = (page: Page) => strip(page).getByRole('button', { name: '暂停', exact: true });
const track = (page: Page) => strip(page).getByRole('slider', { name: '时间条' });
const heading = (page: Page, number: number) =>
  expect(page.getByRole('heading', { level: 1 })).toHaveText(`镜头 ${number}`);
const at = (page: Page, number: number) =>
  expect(track(page)).toHaveAttribute('aria-valuetext', new RegExp(`^镜头 ${number}( |，)`));

const stills = (...seconds: number[]): PlannedShot[] =>
  seconds.map((one, index) => ({ seconds: one, video: 'none', startsScene: index === 2 }));

test('人在窄条里选镜头，页面跟着换；自己放过去时页面不动，只在列表里标出放到哪个', async ({
  page,
}) => {
  await buildEpisode(page, '预演跟着走', stills(1, 1, 2, 3));
  await expect(strip(page)).toContainText('还没有视频，先用“旧站台”的定稿图');
  await track(page).focus();
  await page.keyboard.press('ArrowRight');
  await heading(page, 2);
  await at(page, 2);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await heading(page, 2);
  // 点左边的列表，窄条移过去。
  await listedShot(page, 1).click();
  await heading(page, 1);
  await at(page, 1);

  // 右边是“生成”时，付费按钮一直是打开的这个镜头的。
  await openTab(page, '生成');
  await track(page).focus();
  await page.keyboard.press('Space');
  await expect(pause(page)).toBeVisible();
  await at(page, 3);
  await expect(listedShot(page, 3)).toContainText('整集预演放到这里');
  await expect(shotList(page).locator('.playing-mark')).toHaveCount(1);
  await heading(page, 1);
  await expect(listedShot(page, 1)).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Space');
  await expect(play(page)).toBeVisible();

  await openTab(page, '画面和台词');
  await page.getByLabel('动作').fill('写到一半');
  await page.getByRole('heading', { level: 1 }).click();
  await play(page).click();
  await at(page, 4);
  await expect(play(page)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByLabel('动作')).toHaveValue('写到一半');
  await expect(page.getByRole('alertdialog')).toBeHidden();
  await track(page).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('alertdialog')).toContainText('有未保存的修改');
  await page.getByRole('button', { name: '留在这里' }).click();
  await save(page);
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

for (const color of THEMES) {
  test(`窄条通过无障碍检查：${color}`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem('theme', value), color);
    await buildEpisode(page, `窄条 ${color}`, [
      { seconds: 4, text: '你来了。', video: 'none' },
      { seconds: 4, video: 'none' },
    ]);
    await heading(page, 1);
    await checkAccessibility(color)(page, '镜头页下面的窄条');
  });
}
