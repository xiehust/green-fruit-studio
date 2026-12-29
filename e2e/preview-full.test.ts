/// <reference lib="dom" />
import type { EpisodeTimeline } from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { makeImage } from '../test/support/images.ts';
import { buildEpisode } from './episode.ts';
import {
  at,
  full,
  fullTrack,
  heading,
  list,
  pause,
  play,
  stills,
  strip,
  topButton,
  track,
} from './preview.ts';
import { stayBehind } from './support.ts';

const TIMELINE = '**/api/episodes/*/timeline';
const secondsOf = async (page: Page) =>
  Number(await page.locator('.preview-strip .timeline-track').getAttribute('aria-valuenow'));

/** 时间条的小图里，还空着的是第几格。 */
const emptyPosters = (page: Page) =>
  page.locator('.preview-strip .timeline-poster').evaluateAll((all) =>
    all.flatMap((one, index) => {
      const canvas = one as HTMLCanvasElement;
      const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels?.some((value) => value > 0) ? [] : index;
    }),
  );

/** 每个镜头的地点图都不同，时间条要一格一格地取。 */
async function giveOwnPictures(page: Page, timeline: EpisodeTimeline): Promise<string[]> {
  const ids = timeline.shots.map(() => crypto.randomUUID());
  const shots = timeline.shots.map((shot, index) => ({
    ...shot,
    picture: { kind: 'still' as const, imageId: ids[index] ?? '', location: '旧站台' },
  }));
  await page.route(TIMELINE, (route) => route.fulfill({ json: { ...timeline, shots } }));
  return ids;
}

test('顶栏的总是从头放，窄条放大时接着现在的位置；关掉后窄条都停在看到的地方', async ({ page }) => {
  await buildEpisode(page, '两个入口', stills(20, 20, 20));
  // 选完最后一个镜头，窄条也在它那里。
  await list(page).getByRole('link', { name: '镜头 3' }).click();
  await heading(page, 3);
  await at(page, 3);
  await play(page).click();
  await topButton(page).click();
  await expect(full(page).getByRole('button', { name: '暂停' })).toBeFocused();
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 1，/);
  await expect(page.locator('.preview-strip .preview-play')).toHaveAttribute('aria-label', '播放');
  // 真的在从头放，不会又回到选中的镜头。
  await expect
    .poll(async () => Number(await fullTrack(page).getAttribute('aria-valuenow')))
    .toBeGreaterThanOrEqual(1);
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 1，/);
  await page.keyboard.press('ArrowRight');
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 2 /);
  await page.keyboard.press('Escape');
  await expect(full(page)).toBeHidden();
  await at(page, 2);
  expect(await secondsOf(page)).toBeGreaterThanOrEqual(20);
  // 页面选中的不变。
  await heading(page, 3);

  // 从窄条放大，接着它停的地方。
  await strip(page).getByRole('button', { name: '全屏看' }).click();
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 2 /);
  await page.keyboard.press('Escape');
  await expect(full(page)).toBeHidden();

  // 选了别的镜头，窄条自己的播放从它开始。
  await list(page).getByRole('link', { name: '镜头 1' }).click();
  await heading(page, 1);
  await play(page).click();
  await at(page, 1);
  await expect(pause(page)).toBeVisible();
});

test('全屏里点了“换上新的”，快捷键马上能用', async ({ page }) => {
  await stayBehind(page);
  const { timeline } = await buildEpisode(page, '换上之后按键', stills(20, 20, 20));
  let action = '原来的';
  await page.route(TIMELINE, (route) =>
    route.fulfill({
      json: {
        ...timeline,
        // 有一个还在生成，页面才会接着刷新。
        shots: timeline.shots.map((shot, index) =>
          index === 2 ? { ...shot, action, active: 'busy' } : shot,
        ),
      },
    }),
  );
  await topButton(page).click();
  await expect(full(page).getByRole('button', { name: '暂停' })).toBeFocused();
  action = '新的';
  await full(page).getByRole('button', { name: '换上新的' }).click({ timeout: 10_000 });
  await expect(full(page).getByRole('button', { name: '换上新的' })).toBeHidden();
  await page.keyboard.press('ArrowRight');
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 2 /);
  await page.keyboard.press('Space');
  await expect(full(page).getByRole('button', { name: '播放' })).toBeVisible();
});

test('点了“再读一次”，快捷键马上能用', async ({ page }) => {
  await page.route('**/api/media/*', (route) => route.abort());
  await buildEpisode(page, '再读之后按键', [
    { seconds: 4, video: 'latest' },
    { seconds: 20, video: 'none' },
    { seconds: 20, video: 'none' },
  ]);
  await expect(strip(page).getByText('的视频没有读到，会跳过')).toBeVisible();
  await page.unrouteAll({ behavior: 'wait' });
  await strip(page).getByRole('button', { name: '再读一次' }).click();
  await expect(strip(page).getByRole('button', { name: '再读一次' })).toBeHidden();
  await page.keyboard.press('ArrowRight');
  await at(page, 2);
});

test('还没读到内容就关掉全屏，窄条留在原来的地方；“关闭”一直在右上角', async ({ page }) => {
  await buildEpisode(page, '没读到就关', stills(5, 5, 20));
  await track(page).focus();
  await page.keyboard.press('End');
  await at(page, 3);
  const held = Promise.withResolvers<void>();
  await page.route(TIMELINE, async (route) => {
    await held.promise;
    await route.continue();
  });
  await strip(page).getByRole('button', { name: '全屏看' }).click();
  const close = full(page).getByRole('button', { name: '关闭' });
  await expect(full(page)).toContainText('正在读取…');
  const before = await close.boundingBox();
  await close.click();
  await expect(full(page)).toBeHidden();
  await at(page, 3);
  expect(await secondsOf(page)).toBe(10);

  await strip(page).getByRole('button', { name: '全屏看' }).click();
  await expect(close).toBeVisible();
  held.resolve();
  await expect(full(page).getByRole('button', { name: '暂停' })).toBeVisible();
  // 从后面的镜头开始放，也看得到它的地点图。
  await expect(full(page).locator('.preview-slot.front')).toHaveAttribute('data-kind', 'still');
  const after = await close.boundingBox();
  expect([before?.x, before?.y]).toEqual([after?.x, after?.y]);
});

test('按钮的说明正显示着时，按一次 Esc 就关掉全屏', async ({ page }) => {
  await buildEpisode(page, '一次关掉', stills(20));
  await topButton(page).click();
  await expect(full(page).getByRole('button', { name: '暂停' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(full(page).getByRole('button', { name: '下一个镜头' })).toBeFocused();
  await expect(page.locator('.tooltip')).toHaveText('下一个镜头');
  await page.keyboard.press('Escape');
  await expect(full(page)).toBeHidden();
  await expect(page.locator('.tooltip')).toHaveCount(0);
});

test('系统里选了减少动态效果时，地点图不推近', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await buildEpisode(page, '不推近', stills(5));
  const picture = strip(page).locator('.preview-slot.front .preview-image');
  await play(page).click();
  await expect.poll(() => secondsOf(page)).toBeGreaterThanOrEqual(2);
  await expect(picture).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  // 没有选时照样推近。
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(picture).not.toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
});

test('取小图的途中改窗口大小，每一格还是都有画面', async ({ page }) => {
  const { timeline } = await buildEpisode(page, '小图改大小', stills(4, 4, 4, 4, 4, 4));
  const [, , held] = await giveOwnPictures(page, timeline);
  const png = await makeImage({ width: 160, height: 284 });
  const asked = Promise.withResolvers<void>();
  const resized = Promise.withResolvers<void>();
  await page.route('**/api/media/*/thumbnail*', async (route) => {
    if (
      route
        .request()
        .url()
        .includes(held ?? '')
    ) {
      asked.resolve();
      await resized.promise;
    }
    await route.fulfill({ body: png, contentType: 'image/png' });
  });
  await page.reload();
  await asked.promise;
  const cell = page.locator('.preview-strip .timeline-cell').first();
  const before = (await cell.boundingBox())?.width;
  await page.setViewportSize({ width: 1100, height: 720 });
  await expect.poll(async () => (await cell.boundingBox())?.width).not.toBe(before);
  resized.resolve();
  await expect.poll(() => emptyPosters(page), { timeout: 8000 }).toEqual([]);
});

test('有两张小图一直没有回答，别的照样很快出来', async ({ page }) => {
  const { timeline } = await buildEpisode(page, '小图没回答', stills(4, 4, 4, 4, 4, 4));
  const [, silent, , alsoSilent] = await giveOwnPictures(page, timeline);
  const png = await makeImage({ width: 160, height: 284 });
  await page.route('**/api/media/*/thumbnail*', (route) =>
    [silent, alsoSilent].some((id) =>
      route
        .request()
        .url()
        .includes(id ?? ''),
    )
      ? undefined
      : route.fulfill({ body: png, contentType: 'image/png' }),
  );
  await page.reload();
  await expect.poll(() => emptyPosters(page), { timeout: 6000 }).toEqual([1, 3]);
});

test('网络很慢但一直在收的视频，过了 15 秒也不跳过，收到了就接着放', async ({ page }) => {
  test.setTimeout(100_000);
  const { timeline } = await buildEpisode(page, '慢慢收', [
    { seconds: 1, video: 'none' },
    { seconds: 4, video: 'latest' },
  ]);
  const picture = timeline.shots[1]?.picture;
  if (picture?.kind !== 'video') throw new Error('没有准备好');
  const bytes = (await (await page.request.get(`/api/media/${picture.mediaId}`)).body()).length;
  await expect.poll(() => emptyPosters(page)).toEqual([]);
  const front = strip(page).locator('.preview-slot.front');
  await expect(front).toHaveAttribute('data-kind', 'still');
  // 收到八分之一左右就能开始放。整个文件要收三分钟，所以要等二十多秒。
  const session = await page.context().newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: bytes / 180,
    uploadThroughput: -1,
  });
  await play(page).click();
  await expect(strip(page).getByText('正在读取…')).toBeVisible();
  const started = Date.now();
  await expect(front).toHaveAttribute('data-kind', 'video', { timeout: 60_000 });
  const waited = Date.now() - started;
  console.log(`等了 ${Math.round(waited / 1000)} 秒`);
  expect(waited).toBeGreaterThan(16_000);
  await expect(strip(page).getByRole('status')).toHaveCount(0);
  await expect(pause(page)).toBeVisible();
});

test('视频一直没有回答，等 15 秒就写明并跳过', async ({ page }) => {
  test.setTimeout(60_000);
  const { timeline } = await buildEpisode(page, '视频没回答', [
    { seconds: 1, video: 'none' },
    { seconds: 4, video: 'latest' },
    { seconds: 20, video: 'none' },
  ]);
  const picture = timeline.shots[1]?.picture;
  if (picture?.kind !== 'video') throw new Error('没有准备好');
  await page.route(`**/api/media/${picture.mediaId}`, () => undefined);
  await play(page).click();
  await expect(strip(page).getByText('正在读取…')).toBeVisible();
  await expect(strip(page).getByText('镜头 2 的视频没有读到，会跳过')).toBeVisible({
    timeout: 25_000,
  });
  await at(page, 3);
  await expect(pause(page)).toBeVisible();
});

test('这一句配音卡住、后面的还在慢慢收：只等 15 秒，写明之后往下放', async ({ page }) => {
  test.setTimeout(80_000);
  const { timeline } = await buildEpisode(page, '一句卡住', [
    { seconds: 3, text: '你来了。', video: 'none' },
    { seconds: 3, text: '走吧。', video: 'none' },
  ]);
  const [stuck, slow] = timeline.shots.map(({ lines }) => lines[0]?.speech?.mediaId ?? '');
  await page.addInitScript(
    (ids) => {
      const real = window.fetch;
      window.fetch = (input, init) => {
        const url = String(input);
        if (!ids.some((id) => url.includes(id))) return real(input, init);
        const isSlow = url.includes(ids[1] ?? '');
        const body = new ReadableStream({
          start(controller) {
            const timer = isSlow
              ? setInterval(() => controller.enqueue(new Uint8Array(10)), 2500)
              : undefined;
            init?.signal?.addEventListener('abort', () => {
              clearInterval(timer);
              controller.error(new Error('aborted'));
            });
          },
        });
        return Promise.resolve(new Response(body));
      };
    },
    [stuck ?? '', slow ?? ''],
  );
  await page.reload();
  await play(page).click();
  const started = Date.now();
  await expect(strip(page).getByRole('status')).toContainText('镜头 1 的配音没有读到', {
    timeout: 25_000,
  });
  expect(Date.now() - started).toBeGreaterThan(14_000);
  // 后面那句还在收，没有跟着放弃：放到它时接着等。
  await at(page, 2);
  await expect(strip(page).getByText('正在读取…')).toBeVisible();
  await expect(strip(page).getByRole('status')).toHaveCount(0);
});

test('全屏里的内容比窄条新：关掉之后，窄条仍停在刚才看的那个镜头', async ({ page }) => {
  const { timeline, shotIds, send } = await buildEpisode(page, '两边不一样新', stills(4, 20, 20));
  await at(page, 1);
  const { version } = await (await page.request.get(`/api/shots/${shotIds[0]}`)).json();
  await send('patch', `/api/shots/${shotIds[0]}`, {
    ...{ version, saveId: crypto.randomUUID() },
    durationMs: 30_000,
  });
  expect(timeline.shots[1]?.startMs).toBe(4000);
  await topButton(page).click();
  await expect(full(page).getByRole('button', { name: '暂停' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 2 /);
  await page.keyboard.press('Escape');
  await expect(full(page)).toBeHidden();
  await at(page, 2);
});
