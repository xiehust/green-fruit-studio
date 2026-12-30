import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, type Page, test } from '@playwright/test';
import sharp from 'sharp';
import { checkAccessibility, theme } from './accessibility.ts';
import { buildEpisode } from './episode.ts';

const run = promisify(execFile);
const preview = (page: Page) => page.getByRole('region', { name: '成片预览' });
const settings = (page: Page) => page.getByRole('region', { name: '成片的设置' });
const items = (page: Page) =>
  settings(page).getByRole('list', { name: '导出过的' }).getByRole('listitem');

test('导出 MP4：没有处理好的先问，看得到进度，下载来的和预览里停着的那一帧一样；改过之后写明', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { episodeId } = await buildEpisode(page, '导出成片', [
    { seconds: 4, text: '末班车，还有七分钟。', video: 'selected' },
    { seconds: 4, video: 'latest' },
  ]);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/episodes/${episodeId}/final`);
  await settings(page).getByRole('tab', { name: '导出' }).click();
  const submit = settings(page).getByRole('button', { name: '导出 MP4' });
  await expect(settings(page)).toContainText('整集 0:08，1080×1920，25 帧，不花钱');

  // 没有保存的先保存，导出的才是眼前看到的。
  await settings(page).getByRole('tab', { name: '字幕和画面' }).click();
  await settings(page).getByText('居中').click();
  await settings(page).getByRole('tab', { name: '导出' }).click();
  await expect(submit).toBeDisabled();
  await expect(settings(page)).toContainText('先保存下面的修改');
  await settings(page).getByRole('button', { name: '保存' }).click();
  await submit.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('1 个镜头还没有选用');
  await expect(dialog).toContainText('模拟的画面');
  await dialog.getByRole('button', { name: '仍然导出' }).click();

  const link = items(page).first().getByRole('link', { name: '下载' });
  await expect(link).toBeVisible({ timeout: 120_000 });
  await expect(items(page).first()).not.toContainText('和现在的不一样');
  await items(page).first().getByText('用的是哪些候选').click();
  await expect(items(page).first()).toContainText('镜头 2：候选 1（没有选用，模拟的画面）');
  await checkAccessibility(await theme(page))(page, '成片：导出');

  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  expect(download.suggestedFilename()).toMatch(/^导出成片 第1集 \d{8}-\d{4}\.mp4$/);
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-export-'));
  try {
    const file = join(directory, 'final.mp4');
    await download.saveAs(file);
    // 停在有字幕的地方，截下预览，和导出的同一帧比。
    await preview(page).getByRole('button', { name: '播放', exact: true }).click();
    await expect(preview(page).locator('.final-caption.shown')).toHaveCount(1);
    await preview(page).getByRole('button', { name: '暂停', exact: true }).click();
    await page.waitForTimeout(300);
    const stage = preview(page).locator('.preview-stage');
    const at = await stage.locator('video').evaluateAll((videos) => {
      const front = videos.find((video) => video.closest('.preview-slot.front'));
      return (front as HTMLVideoElement).currentTime;
    });
    const shot = join(directory, 'preview.png');
    await writeFile(shot, await stage.screenshot());
    const frame = join(directory, 'frame.png');
    await run('ffmpeg', ['-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', frame]);
    expect(await difference(shot, frame)).toBeLessThan(6);
    // 字幕那一块另外比，那里全是字的边缘，差一点就看得出来。
    const words = { top: 0.44, height: 0.12 };
    expect(await difference(shot, frame, words)).toBeLessThan(10);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  await settings(page).getByRole('tab', { name: '字幕和画面' }).click();
  await settings(page).getByText('靠上').click();
  await settings(page).getByRole('button', { name: '保存' }).click();
  await settings(page).getByRole('tab', { name: '导出' }).click();
  await expect(items(page).first()).toContainText('和现在的不一样：字幕的样子变了');
  await items(page).first().getByRole('button', { name: /^删掉/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '删掉' }).click();
  await expect(items(page)).toHaveCount(0);
});

/** 两张图平均每个像素差多少，0 到 255。都缩成一样大。part 只比其中一条。 */
async function difference(first: string, second: string, part = { top: 0.02, height: 0.96 }) {
  const size = { width: 270, height: 480 };
  const pixels = async (path: string) =>
    sharp(await readFile(path))
      .removeAlpha()
      .resize({ ...size, fit: 'fill' })
      .extract({
        ...{ left: 6, width: size.width - 12 },
        ...{
          top: Math.round(size.height * part.top),
          height: Math.round(size.height * part.height),
        },
      })
      .raw()
      .toBuffer();
  const [a, b] = [await pixels(first), await pixels(second)];
  return a.reduce((sum, value, index) => sum + Math.abs(value - (b[index] ?? 0)), 0) / a.length;
}
