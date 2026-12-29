import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import { buildEpisode, type PlannedShot } from './episode.ts';

/**
 * 长的一集内存会不会一直涨。做 60 段视频要几分钟，所以平时跳过，改了播放器再跑：
 *
 *   PREVIEW_LONG=1 npx playwright test e2e/preview-long
 *
 * 只在 Linux 上能量内存。加上 PREVIEW_REALTIME=1 就真的从头放到尾，要 10 分钟。
 */
const SHOTS = 60;
const PLAN: PlannedShot[] = Array.from({ length: SHOTS }, (_, index) => ({
  seconds: 10,
  video: 'latest',
  ...(index % 2 === 0 ? { text: `这是第 ${index + 1} 句台词。` } : {}),
  ...(index % 15 === 14 ? { startsScene: true } : {}),
}));

/** 网页和解码画面的进程一共占多少内存，MB。 */
async function memoryOf(page: Page): Promise<number> {
  const session = await page.context().browser()?.newBrowserCDPSession();
  const found = await session?.send('SystemInfo.getProcessInfo');
  const sizes = await Promise.all(
    (found?.processInfo ?? []).map(async ({ id }) => {
      const status = await readFile(`/proc/${id}/status`, 'utf8').catch(() => '');
      return Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0) / 1024;
    }),
  );
  await session?.detach();
  return Math.round(sizes.reduce((sum, size) => sum + size, 0));
}
/** 预演里现在留着几个视频。 */
const videosOf = (page: Page) => page.locator('.preview-dialog video[src]').count();

test.skip(!process.env.PREVIEW_LONG, '做 60 段视频要几分钟，要时再跑');

test('60 个镜头、10 分钟的一集：只留着附近几个视频，看完两遍内存不再涨', async ({ page }) => {
  test.setTimeout(40 * 60_000);
  const { timeline, shotIds } = await buildEpisode(page, '很长的一集', PLAN);
  expect(timeline.durationMs).toBe(SHOTS * 10_000);
  await page.goto(`/shots/${shotIds[0]}`);
  await page.getByRole('button', { name: '整集预演' }).click();
  const dialog = page.getByRole('dialog', { name: '整集预演' });
  await expect(dialog.getByRole('button', { name: '暂停' })).toBeVisible();
  const track = dialog.getByRole('slider', { name: '时间条' });

  const passes: number[][] = [];
  const isRealtime = Boolean(process.env.PREVIEW_REALTIME);
  for (let pass = 0; pass < (isRealtime ? 1 : 3); pass += 1) {
    await track.focus();
    await page.keyboard.press('Home');
    const memory: number[] = [];
    for (const [index, { number }] of timeline.shots.entries()) {
      if (isRealtime) await page.waitForTimeout(index === 0 ? 5000 : 10_000);
      else if (index > 0) await page.keyboard.press('ArrowRight');
      await expect(track).toHaveAttribute('aria-valuetext', new RegExp(`^镜头 ${number}( |，)`));
      // 每个都真的放出来了，不只是经过。
      await expect(dialog.locator('.preview-slot.front')).toHaveAttribute(
        'data-shot',
        timeline.shots[index]?.shotId ?? '',
      );
      expect(await videosOf(page)).toBeLessThanOrEqual(3);
      if (index % 10 === 9) memory.push(await memoryOf(page));
    }
    passes.push(memory);
    console.log(`第 ${pass + 1} 遍，每 10 个镜头量一次内存（MB）：${memory.join('、')}`);
  }
  const [last = 0, before = 0] = isRealtime
    ? [passes[0]?.at(-1), passes[0]?.at(1)]
    : [passes.at(-1)?.at(-1), passes.at(-2)?.at(-1)];
  expect(last).toBeLessThan(before * 1.15);
});
