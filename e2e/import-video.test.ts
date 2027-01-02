import type { FinalView, ShotJobs } from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { makeRecording } from '../test/support/recordings.ts';
import { makeVideo } from '../test/support/videos.ts';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { dropNextRequest, loseNextResponse, openReadyShot } from './support.ts';

// 真的检查、转换视频，机器忙的时候慢。
test.describe.configure({ timeout: 90_000 });

const candidates = (page: Page) => page.getByRole('region', { name: '候选', exact: true });
const settings = (page: Page) => page.getByRole('region', { name: '成片的设置' });
const preview = (page: Page) => page.getByRole('region', { name: '成片预览' });
const chooser = (page: Page) => page.getByLabel(/^给镜头 \d+ 导入视频$/);
const file = (name: string, buffer: Buffer) => ({ name, mimeType: 'video/mp4', buffer });
const jobsOf = async (page: Page, shotId: string): Promise<ShotJobs> =>
  (await page.request.get(`/api/shots/${shotId}/jobs`)).json();
const finalOf = async (page: Page, episodeId: string): Promise<FinalView> =>
  (await page.request.get(`/api/episodes/${episodeId}/final`)).json();
/** 竖的，和测试里的作品一样。 */
const tall = (options: Parameters<typeof makeVideo>[0] = {}) =>
  makeVideo({ size: '360x640', seconds: 3, ...options });

test('导入几个视频：成为候选，写明导入的、没有花费；不能用的写明为什么；能看是哪个文件，能选用', async ({
  page,
}) => {
  const { shotId } = await openReadyShot(page, { name: '导入视频', text: '' });
  await expect(candidates(page)).toContainText('也可以导入在别处拍好的');
  await chooser(page).setInputFiles([
    file('海边.mp4', await tall()),
    file('横的.mp4', await makeVideo({ seconds: 1 })),
    file('高处.mov', await tall({ extension: 'mov', codec: ['-c:v', 'prores_ks'] })),
  ]);
  const problem = candidates(page).getByText('没有导入“横的.mp4”');
  await expect(problem).toContainText('这部作品是竖的（9:16），这个视频是横的（640×360）', {
    timeout: 60_000,
  });
  const second = candidates(page).getByRole('article', { name: '候选 2', exact: true });
  await expect(second).toBeVisible({ timeout: 60_000 });
  await expect(second).toContainText('导入的 · 没有花费 · 高处.mov');
  const first = candidates(page).getByRole('article', { name: '候选 1', exact: true });
  await expect(first).toContainText('海边.mp4');
  await expect(problem).toBeInViewport();
  // 真的放得出来。
  await expect
    .poll(() => second.locator('video').evaluate((one: HTMLVideoElement) => one.videoWidth))
    .toBe(360);
  await candidates(page).getByRole('button', { name: '知道了，收起“横的.mp4”' }).click();
  await expect(problem).toHaveCount(0);

  await second.getByRole('button', { name: '候选 2是从哪里来的' }).click();
  const dialog = page.getByRole('dialog', { name: '候选 2是导入的' });
  await expect(dialog).toContainText('转成了浏览器放得了的格式（H.264）');
  await expect(dialog).toContainText('也不会标成“可能过期”');
  await page.keyboard.press('Escape');
  await second.getByRole('button', { name: /选用/ }).click();
  await expect(second).toContainText('已选用');
  const { selection, candidates: all, spending } = await jobsOf(page, shotId);
  expect(all.find(({ jobId }) => jobId === selection?.jobId)?.imported?.name).toBe('高处.mov');
  expect(spending.real).toEqual({ reservedCents: 0, settledCents: 0 });
});

test('没有收到回答：写明不确定，再试一次只有一个候选；没有发出去的也能再试', async ({ page }) => {
  const { shotId } = await openReadyShot(page, { name: '导入断了', text: '' });
  const url = `**/api/shots/${shotId}/videos**`;
  for (const lose of [loseNextResponse, dropNextRequest] as const) {
    await lose(page, url, 'POST');
    await chooser(page).setInputFiles([file('海边.mp4', await tall({ seconds: 1 }))]);
    await expect(candidates(page)).toContainText('不确定有没有导入成功“海边.mp4”', {
      timeout: 60_000,
    });
    await candidates(page).getByRole('button', { name: '再试一次' }).click();
    await expect(candidates(page)).not.toContainText('不确定有没有导入成功');
    await expect(candidates(page).getByText('正在导入')).toHaveCount(0);
    await expect(candidates(page).getByRole('article')).not.toHaveCount(0);
  }
  expect((await jobsOf(page, shotId)).candidates).toHaveLength(2);
});

test('一首歌当主声：导入的视频从选的那一帧放起，唱的台词跟着歌出字幕，片名盖在画面上，导出前没有要处理的', async ({
  page,
}) => {
  const { shotId, episodeId } = await openReadyShot(page, {
    ...{ name: '跟着歌走', text: '雨停了，你还没有走。', durationMs: 2000 },
  });
  await chooser(page).setInputFiles([file('唱.mp4', await tall())]);
  await expect(candidates(page).getByRole('article')).toBeVisible({ timeout: 60_000 });
  await candidates(page).getByRole('button', { name: /选用/ }).click();
  await expect(candidates(page)).toContainText('已选用');

  await page.goto(`/episodes/${episodeId}/final`);
  await settings(page).getByRole('tab', { name: '音乐' }).click();
  await settings(page)
    .getByLabel('上传音乐')
    .setInputFiles({
      ...{ name: '雨停之前.mp3', mimeType: 'audio/mpeg' },
      buffer: await makeRecording({ format: 'mp3', seconds: 20 }),
    });
  await expect(settings(page).getByRole('radio', { name: /雨停之前/ })).toBeChecked();
  await settings(page).getByText('这一集的歌', { exact: true }).click();
  await expect(settings(page)).toContainText('歌是主声');
  await expect(settings(page).getByText('有人说话时自动变小')).toHaveCount(0);

  const line = settings(page).getByRole('group', { name: '雨停了，你还没有走。' });
  await line.getByRole('switch').click();
  const from = line.getByLabel(/从歌的第几秒开始$/);
  const to = line.getByLabel(/到歌的第几秒结束$/);
  await expect(to).toHaveValue('2');
  await from.fill('5');
  // 在唱完之后，不算数，离开时换回原来的。
  await expect(line.getByRole('status')).toContainText('要在 0 到 1.9 秒之间');
  await from.blur();
  await expect(from).toHaveValue('0');
  await from.fill('0.5');
  await to.fill('1.75');

  await settings(page).getByRole('tab', { name: /^镜头/ }).click();
  const head = settings(page).getByRole('slider', { name: '开头裁掉' });
  for (let count = 0; count < 7; count += 1) await head.press('ArrowRight');
  await expect(settings(page)).toContainText('现在放 1.71 秒（41 帧）');
  await settings(page).getByRole('button', { name: '结尾补上，还是放 2.0 秒' }).click();
  await expect(settings(page)).toContainText('现在放 2 秒');

  await settings(page).getByRole('tab', { name: '字幕和画面' }).click();
  await settings(page).getByRole('button', { name: '加片名' }).click();
  const title = settings(page).getByRole('group', { name: '第 1 条字' });
  await title.getByLabel('第 1 条写什么').fill('雨停之前');
  await title.getByText('靠上', { exact: true }).click();
  await title.getByLabel('第 1 条从第几秒出来').fill('0');
  const shown = preview(page).locator('.final-caption[alt="雨停之前"]');
  await expect(shown).toBeVisible();
  await expect
    .poll(() => shown.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(1080);
  // 停在已经完全出来的地方，改的时候看得清。
  await expect
    .poll(async () => Number(await shown.evaluate((e) => getComputedStyle(e).opacity)))
    .toBe(1);

  await settings(page).getByRole('button', { name: '保存' }).click();
  await expect(settings(page).getByText('已保存')).toBeVisible();
  const { cut, timeline } = await finalOf(page, episodeId);
  expect(cut).toMatchObject({
    music: { role: 'song', volume: 100, ducks: false },
    lyrics: [{ startMs: 500, endMs: 1750 }],
    shots: [{ shotId, headMs: 292, tailMs: -292 }],
    titles: [{ kind: 'title', text: '雨停之前', place: 'high', startMs: 0 }],
  });
  expect(timeline.frameRate).toBe(24);
  await expect(page.getByText('每个镜头都选好了')).toBeVisible();

  // 放起来字幕照歌出。
  await page.keyboard.press('Escape');
  await preview(page).getByRole('slider', { name: '时间条' }).press('Home');
  await preview(page).getByRole('button', { name: '播放', exact: true }).click();
  await expect(preview(page).locator('.final-caption.shown[alt^="雨停了"]')).toHaveCount(1);

  // 镜头页也不再催配音。
  await page.goto(`/shots/${shotId}`);
  await expect(page.getByText('这里的台词都是唱的')).toBeVisible();
  await expect(page.getByText('还没有配音')).toHaveCount(0);
});

for (const theme of THEMES) {
  test(`无障碍检查：${theme}`, async ({ page }) => {
    const { episodeId } = await openReadyShot(page, {
      ...{ name: `导入无障碍 ${theme}`, text: '雨停了。' },
    });
    await page.addInitScript((value) => localStorage.setItem('theme', value), theme);
    await page.reload();
    const check = checkAccessibility(theme);
    // 矮的窗口里，定稿的图有一部分在播放那一行下面，要滚动才看得到。
    await page.setViewportSize({ width: 1440, height: 1000 });
    await chooser(page).setInputFiles([
      file('海边.mp4', await tall({ seconds: 1 })),
      file('坏的.mp4', Buffer.from('x')),
    ]);
    await expect(candidates(page).getByRole('article')).toBeVisible({ timeout: 60_000 });
    await expect(candidates(page)).toContainText('没有导入“坏的.mp4”');
    await check(page, '镜头：导入的候选');
    const music = await page.request.post(
      `/api/works/${(await finalOf(page, episodeId)).timeline.workId}/musics?${new URLSearchParams({ requestId: crypto.randomUUID(), name: '雨停之前' })}`,
      {
        data: await makeRecording({ format: 'mp3', seconds: 8 }),
        headers: { 'content-type': 'application/octet-stream', origin: new URL(page.url()).origin },
      },
    );
    expect(music.status()).toBe(201);
    await page.goto(`/episodes/${episodeId}/final`);
    await settings(page).getByRole('tab', { name: '音乐' }).click();
    await settings(page)
      .getByRole('radio', { name: /雨停之前/ })
      .check();
    await settings(page).getByText('这一集的歌', { exact: true }).click();
    await settings(page).getByRole('group', { name: '雨停了。' }).getByRole('switch').click();
    await check(page, '成片：歌和唱的台词');
    await settings(page).getByRole('tab', { name: '字幕和画面' }).click();
    await settings(page).getByRole('button', { name: '加片名' }).click();
    await settings(page).getByRole('button', { name: '加片尾名单' }).click();
    await settings(page).getByLabel('第 1 条写什么').fill('');
    await expect(settings(page)).toContainText('还没有写字，写上才能保存');
    await check(page, '成片：片名和片尾');
  });
}
