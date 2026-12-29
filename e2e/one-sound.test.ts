/// <reference lib="dom" />
import { expect, type Locator, type Page, test } from '@playwright/test';
import { openReadyShot } from './support.ts';

/**
 * 整个页面同时只有一处出声：后点开的响，先前的停下，也不会反过来被先前的停掉。画布上制作过程、右边的配音
 * 和预演两两之间的在 canvas.test.ts。
 */
const SLOW = { timeout: 45_000 };
const process = (page: Page) => page.getByRole('region', { name: '制作过程' });
const drawer = (page: Page) => page.getByRole('region', { name: '整集预演' });
const openDrawer = (page: Page, name: '整集预演' | '任务') =>
  page
    .getByRole('group', { name: '下面显示什么' })
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click();
/** 浏览器自带的播放按钮不在页面里，点不到，所以直接让它放。 */
const start = (player: Locator) => player.evaluate((media: HTMLMediaElement) => media.play());
const isPaused = (player: Locator) => player.evaluate((media: HTMLMediaElement) => media.paused);

test('窗口矮时，点开镜头马上打开整集预演：制作过程还看得到，候选放得出来；放着时打开也不停', async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 1280, height: 640 });
  const story = await openReadyShot(page, { name: '窗口很矮', durationMs: 15_000 });
  await story.addCandidates(1);
  for (let index = 0; index < 14; index++) await story.addShot();
  await page.goto(`/episodes/${story.episodeId}`);
  const video = process(page).locator('video');
  await page.locator('.canvas-shot').first().click();
  await openDrawer(page, '整集预演');
  await expect(drawer(page).getByRole('button', { name: '播放', exact: true })).toBeVisible();
  await expect(process(page)).toBeInViewport({ ratio: 0.99 });
  await process(page).getByRole('button', { name: '播放候选 1' }).click();
  await expect
    .poll(() => video.evaluate((one: HTMLVideoElement) => one.currentTime))
    .toBeGreaterThan(1);

  await drawer(page).getByRole('button', { name: '收起' }).click();
  await expect(drawer(page)).toBeHidden();
  await openDrawer(page, '整集预演');
  await expect(process(page)).toBeInViewport({ ratio: 0.99 });
  // 比“看不见就停下”等的时间长。
  await page.waitForTimeout(1000);
  expect(await isPaused(video)).toBe(false);

  // 人自己移到别处去看了，打开抽屉时不把画布拉回来。
  await drawer(page).getByRole('button', { name: '收起' }).click();
  // 候选那一条自己会滚，放在它上面画布不动。
  await process(page)
    .getByRole('heading', { name: /的制作过程$/ })
    .hover();
  await page.mouse.wheel(0, 2500);
  await expect(process(page)).not.toBeInViewport();
  await openDrawer(page, '整集预演');
  await page.waitForTimeout(700);
  await expect(process(page)).not.toBeInViewport();
});

test('分镜页：候选还在下载时又点了整集预演，下载好之后不把预演停掉', async ({ page }) => {
  test.slow();
  const story = await openReadyShot(page, { name: '候选还在下载', durationMs: 15_000 });
  await story.addCandidates(1);
  const release = Promise.withResolvers<void>();
  await page.route('**/api/media/*', async (route) => {
    if (route.request().resourceType() === 'media') await release.promise;
    await route.fallback();
  });
  // 预演的画面也是这个视频，一起等着：放出来之后，只有后点的那一处在放。
  await page.reload();
  await page
    .getByRole('region', { name: '候选', exact: true })
    .getByRole('button', { name: '播放', exact: true })
    .click();
  const pause = drawer(page).getByRole('button', { name: '暂停', exact: true });
  await drawer(page).getByRole('button', { name: '播放', exact: true }).click();
  await expect(pause).toBeVisible();
  release.resolve();
  const clock = drawer(page).locator('.preview-time');
  await expect(clock).toContainText(/0:0[2-9]/, SLOW);
  await expect(pause).toBeVisible();
  const candidate = page.getByLabel('候选 1的视频');
  expect(await isPaused(candidate)).toBe(true);
});

test('任务记录里的播放器也算：两个记录之间、和画布的候选之间都不一起响', async ({ page }) => {
  test.slow();
  const story = await openReadyShot(page, { name: '记录里的播放器', durationMs: 15_000 });
  await story.addCandidates(2);
  await page.goto(`/works/${story.workId}/jobs`);
  const players = page.locator('.player video');
  await expect(players).toHaveCount(2);
  await start(players.nth(0));
  await start(players.nth(1));
  await expect.poll(() => isPaused(players.nth(0))).toBe(true);
  expect(await isPaused(players.nth(1))).toBe(false);

  const { segment } = await (await page.request.get(`/api/shots/${story.shotId}`)).json();
  const { quote } = await (await page.request.get(`/api/segments/${segment.id}/preview`)).json();
  await story.create(`/api/segments/${segment.id}/videos`, {
    fingerprint: quote.fingerprint,
    scenario: 'check_fails',
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/episodes/${story.episodeId}?shot=${story.shotId}`);
  await openDrawer(page, '任务');
  const received = page
    .getByRole('region', { name: '任务', exact: true })
    .getByLabel('没有通过检查的内容');
  await expect(received).toBeVisible(SLOW);
  await start(received);
  await process(page).getByRole('button', { name: '播放候选 1' }).click();
  await expect(process(page).getByRole('button', { name: '停下候选 1' })).toBeVisible();
  await expect.poll(() => isPaused(received)).toBe(true);
  await start(received);
  await expect(process(page).getByRole('button', { name: '播放候选 1' })).toBeVisible();
  expect(await isPaused(received)).toBe(false);
});
