import type { FinalView } from '@green-fruit/shared';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { makeRecording } from '../test/support/recordings.ts';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { buildEpisode, type PlannedShot } from './episode.ts';
import { watchPlayback } from './playback.ts';
import { changeAnswer } from './support.ts';

// 每一条都要先等后台做好配音和视频，别的测试也在用它：平常十几到二十几秒，机器忙时光等视频就要十几秒，会超过 30 秒。
test.describe.configure({ timeout: 90_000 });

const PLAN: PlannedShot[] = [
  { seconds: 4, text: '你来了。', video: 'selected' },
  { seconds: 4, video: 'latest' },
  { seconds: 3, text: '末班车，还有七分钟。', video: 'none' },
];
const preview = (page: Page) => page.getByRole('region', { name: '成片预览' });
const settings = (page: Page) => page.getByRole('region', { name: '成片的设置' });
const track = (page: Page) => preview(page).getByRole('slider', { name: '时间条' });
const step = (page: Page, name: string) =>
  page.getByRole('navigation', { name: '这一集的步骤' }).getByRole('link', { name });
const read = async (page: Page, episodeId: string): Promise<FinalView> =>
  (await page.request.get(`/api/episodes/${episodeId}/final`)).json();
const save = async (page: Page) => {
  await settings(page).getByRole('button', { name: '保存' }).click();
  await expect(settings(page).getByText('已保存')).toBeVisible();
};

test('从顶栏进成片：写明还差什么；裁切马上看得到，保存之后别处的预演也跟着变', async ({ page }) => {
  const { episodeId, shotIds } = await buildEpisode(page, '成片裁切', PLAN);
  await step(page, '成片').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('第 1 集 · 重逢');
  const gaps = page.getByRole('list', { name: '还差什么' });
  await expect(gaps).toContainText('1 个镜头还没有视频，先用地点图代替：镜头 3');
  await expect(gaps).toContainText('1 个镜头还没有选用，先用最新的候选：镜头 2');
  await expect(page.getByText('3 个镜头，共 0:11')).toBeVisible();

  // 有台词的只能裁到台词，没有台词的至少留半秒。滑块一格是一帧，模拟的视频每秒 24 帧。
  const head = settings(page).getByRole('slider', { name: '开头裁掉' });
  await expect(head).toHaveAttribute('max', '7');
  await track(page).press('ArrowRight');
  await expect(settings(page).getByRole('heading', { name: /^镜头 2/ })).toBeVisible();
  await expect(head).toHaveAttribute('max', '84');
  for (let count = 0; count < 24; count += 1) await head.press('ArrowRight');
  await expect(settings(page)).toContainText('现在放 3 秒，镜头写的是 4.0 秒');
  await expect(page.getByText('3 个镜头，共 0:10')).toBeVisible();
  await expect(settings(page)).toContainText('模拟的视频没有自己的声音');

  // 没有保存就走，要先问。
  await step(page, '分镜').click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: /留|取消|继续/ })
    .click();
  await save(page);
  expect((await read(page, episodeId)).cut.shots).toMatchObject([
    { shotId: shotIds[1], headMs: 1000, tailMs: 0 },
  ]);
  const timeline = await (await page.request.get(`/api/episodes/${episodeId}/timeline`)).json();
  expect(timeline.durationMs).toBe(10_000);

  await page.reload();
  await track(page).press('End');
  await expect(settings(page)).toContainText('这个镜头还没有视频');
});

test('像是有人说话的没有放声音：上面和时间条都写明是哪个，点一下就放出来；导出之前再说一遍', async ({
  page,
}) => {
  const { episodeId, shotIds } = await buildEpisode(page, '没有放的声音', PLAN);
  // 模拟的视频没有自己的声音，回答里照真的、听完之后的样子改。
  await changeAnswer(page, `**/api/episodes/${episodeId}/final`, (final: FinalView) => {
    const shots = final.timeline.shots.map((shot) => {
      if (shot.number !== 2 || shot.picture.kind !== 'video') return shot;
      const { mediaId } = shot.picture;
      const own = { simulated: false, ambience: 'talking', ownSoundId: mediaId };
      return { ...shot, picture: { ...shot.picture, ...own } };
    });
    return { ...final, timeline: { ...final.timeline, shots } };
  });
  await page.goto(`/episodes/${episodeId}/final`);
  const gaps = page.getByRole('list', { name: '还差什么' });
  await expect(gaps).toContainText('像是有人在说话，没有放它的声音：镜头 2');
  const quiet = preview(page).locator('.timeline-quiet');
  await expect(quiet).toBeInViewport();
  await settings(page).getByRole('tab', { name: '导出' }).click();
  await settings(page).getByRole('button', { name: '导出 MP4' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('没有放它的声音（镜头 2）');
  await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).click();
  await checkAccessibility('dark')(page, '成片：没有放的声音');

  await gaps.getByRole('button', { name: '放出来' }).click();
  await expect(gaps).not.toContainText('没有放它的声音');
  await expect(quiet).toHaveCount(0);
  await save(page);
  expect((await read(page, episodeId)).cut.shots).toMatchObject([
    { shotId: shotIds[1], headMs: 0, tailMs: 0, ownSound: true },
  ]);
});

test('字幕、“AI 生成”和渐变都盖在画面上，位置按导出的画面算；关掉就没有', async ({ page }) => {
  const { episodeId } = await buildEpisode(page, '成片字幕', PLAN);
  await page.goto(`/episodes/${episodeId}/final`);
  const stage = preview(page).locator('.preview-stage');
  const caption = stage.locator('.final-caption:visible');
  const boxOf = async (what: typeof stage) => {
    const box = await what.boundingBox();
    if (!box) throw new Error('看不到');
    return box;
  };
  await expect(stage.locator('.final-label')).toBeVisible();
  await expect(caption).toHaveCount(0);
  // 第 0.3 秒开口。
  await preview(page).getByRole('button', { name: '播放', exact: true }).click();
  await expect(caption).toHaveAttribute('alt', '你来了。');
  await preview(page).getByRole('button', { name: '暂停', exact: true }).click();
  const [frame, low] = [await boxOf(stage), await boxOf(caption)];
  expect(low.width).toBeCloseTo(frame.width, 0);
  expect((low.y + low.height - frame.y) / frame.height).toBeLessThan(0.78);
  // 图真的画出来了，不是空的框。
  expect(await caption.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1080);

  await settings(page).getByRole('tab', { name: '字幕和画面' }).click();
  await settings(page).getByText('靠上').click();
  await expect.poll(async () => (await boxOf(caption)).y).toBeLessThan(low.y - 50);
  await settings(page).getByText('把字幕印在画面上').click();
  await expect(caption).toHaveCount(0);

  await settings(page).getByText('左上角标明“AI 生成”').click();
  await expect(stage.locator('.final-label')).toBeHidden();
  await expect(settings(page)).toContainText('发布时要自己在平台上声明');
  await settings(page).getByText('开头从黑渐渐出来').click();
  await track(page).press('Home');
  // 停着时看得到画面，放起来才从黑渐渐出来。
  const black = stage.locator('.final-black');
  await expect(black).toHaveCSS('opacity', '0');
  const darkest = black.evaluate(
    (element) =>
      new Promise<number>((resolve) => {
        let most = 0;
        const start = performance.now();
        const look = () => {
          most = Math.max(most, Number(getComputedStyle(element).opacity));
          if (performance.now() - start > 3000) resolve(most);
          else requestAnimationFrame(look);
        };
        look();
      }),
  );
  await preview(page).getByRole('button', { name: '播放', exact: true }).click();
  expect(await darkest).toBeGreaterThan(0.8);
  await expect(black).toHaveCSS('opacity', '0');
  await preview(page).getByRole('button', { name: '暂停', exact: true }).click();
  await save(page);
  expect((await read(page, episodeId)).cut).toMatchObject({
    ...{ labeled: false, fadesIn: true, fadesOut: false },
    captions: { shown: false, size: 'medium', place: 'high' },
  });
});

test('放着时别处改了时长：停下来，换上新的，写明为什么；换了候选写明原来裁的没有用上', async ({
  page,
}) => {
  const { episodeId, shotIds, submitVideo, change } = await buildEpisode(page, '成片别处改', [
    { seconds: 20, text: '你来了。', video: 'none' },
    { seconds: 4, video: 'latest' },
  ]);
  await page.goto(`/episodes/${episodeId}/final`);
  await preview(page).getByRole('button', { name: '播放', exact: true }).click();
  await expect(preview(page).locator('.final-caption:visible')).toHaveAttribute('alt', '你来了。');
  const { version } = await (await page.request.get(`/api/shots/${shotIds[0]}`)).json();
  await change(`/api/shots/${shotIds[0]}`, version, { durationMs: 15_000 });
  await expect(preview(page).getByRole('status')).toContainText('别处刚改了时长，先停下来');
  await expect(preview(page).getByRole('button', { name: '播放', exact: true })).toBeVisible();
  await expect(preview(page).locator('.preview-time')).toContainText('/ 0:19');
  await preview(page).getByRole('button', { name: '播放', exact: true }).click();
  await expect(preview(page).getByRole('status')).toBeHidden();
  await preview(page).getByRole('button', { name: '暂停', exact: true }).click();

  await track(page).press('End');
  const head = settings(page).getByRole('slider', { name: '开头裁掉' });
  await head.press('ArrowRight');
  await save(page);
  await submitVideo(shotIds[1] ?? '');
  await expect(settings(page)).toContainText('原来那个开头裁了 0.04 秒', { timeout: 30_000 });
  await expect(page.getByRole('list', { name: '还差什么' })).toContainText(
    '1 个镜头换了候选，原来裁的没有用上：镜头 2',
  );
  // 自己改的不会停下来。
  await track(page).press('End');
  await preview(page).getByRole('button', { name: '播放', exact: true }).click();
  await head.press('ArrowRight');
  await expect(settings(page)).toContainText('现在放 3.96 秒（95 帧）');
  await expect(preview(page).getByRole('button', { name: '暂停', exact: true })).toBeVisible();
});

test('上传音乐：马上用上，从选的地方开始放，和配音一起响；用着的不能删，换下来再删', async ({
  page,
}) => {
  await watchPlayback(page);
  const { episodeId } = await buildEpisode(page, '成片音乐', PLAN);
  await page.goto(`/episodes/${episodeId}/final`);
  await settings(page).getByRole('tab', { name: '音乐' }).click();
  const upload = settings(page).getByLabel('上传音乐');
  await upload.setInputFiles({
    name: '坏的.mp3',
    mimeType: 'audio/mpeg',
    buffer: Buffer.from('x'),
  });
  await expect(settings(page)).toContainText('没有上传成功：不是能识别的音乐');
  const buffer = await makeRecording({ format: 'mp3', seconds: 20 });
  await upload.setInputFiles({ name: '雨夜.mp3', mimeType: 'audio/mpeg', buffer });
  await expect(settings(page).getByRole('radio', { name: /雨夜/ })).toBeChecked();
  await expect(settings(page)).toContainText('一直放到结尾');
  const from = settings(page).getByRole('slider', { name: '从音乐的哪里开始' });
  for (let count = 0; count < 20; count += 1) await from.press('ArrowRight');
  await expect(preview(page).getByTitle('音乐')).toBeVisible();

  await preview(page).getByRole('button', { name: '播放', exact: true }).click();
  await expect(preview(page).locator('.preview-time b')).toHaveText('0:04', { timeout: 15_000 });
  // 正放着时改音量，不会停下来重新放。
  const count = () => page.evaluate(() => window.playback.sounds.length);
  const before = await count();
  await settings(page).getByRole('slider', { name: '音乐的音量' }).press('ArrowRight');
  await page.waitForTimeout(300);
  await expect(preview(page).getByRole('button', { name: '暂停', exact: true })).toBeVisible();
  expect(await count()).toBeLessThanOrEqual(before + 1);
  await preview(page).getByRole('button', { name: '暂停', exact: true }).click();
  const startOf = ({ contextMs, offsetMs }: { contextMs: number; offsetMs: number }) =>
    contextMs - offsetMs;
  // 提前下载几截，先下载好的先排，所以记下来的先后不一定是放的先后。
  const sounds = (await page.evaluate(() => window.playback.sounds)).sort(
    (a, b) => startOf(a) - startOf(b),
  );
  // 音乐 5 秒一截，第一截从第 2 秒开始，接下来的紧接着它；配音在第 0.3 秒。
  const music = sounds.filter(({ durationMs }) => Math.abs(durationMs - 5000) < 1);
  const speech = sounds.find(({ durationMs }) => durationMs < 3000);
  const [first, second] = music;
  if (!first || !second || !speech) throw new Error('没有听到声音');
  expect(Math.abs(first.offsetMs - 2000)).toBeLessThan(150);
  expect(startOf(second) - startOf(first)).toBeCloseTo(5000, 0);
  // 从头放的，没有因为来不及而跳过开头。
  expect(second.offsetMs).toBe(0);
  expect(startOf(speech) - (startOf(first) + 2000)).toBeCloseTo(300, 0);
  await save(page);

  await settings(page).getByRole('radio', { name: '不放音乐' }).check();
  await settings(page).getByRole('button', { name: '删掉“雨夜”' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '删掉' }).click();
  await expect(settings(page)).toContainText('有的集正在用这段音乐');
  await save(page);
  await settings(page).getByRole('button', { name: '删掉“雨夜”' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '删掉' }).click();
  await expect(settings(page).getByRole('radio', { name: /雨夜/ })).toHaveCount(0);
  expect((await read(page, episodeId)).musics).toEqual([]);
});

test('台词的声音认不准时：听一遍，选只放视频的，配音不再放，字幕照估出来的时间，能拖着调', async ({
  page,
}) => {
  await watchPlayback(page);
  const { episodeId } = await buildEpisode(page, '成片选声音', PLAN);
  // 模拟的视频没有自己的声音，所以照接口的样子改：第一个镜头有，没有认出来，估在第 2 秒开口。
  await changeAnswer(page, `**/api/episodes/${episodeId}/final`, (final: FinalView) => {
    const [shot, ...rest] = final.timeline.shots;
    const [line] = shot?.lines ?? [];
    if (shot?.picture.kind !== 'video' || !line?.speech) throw new Error('没有做好');
    const picture = { ...shot.picture, simulated: false, ownSoundId: line.speech.mediaId };
    const lines = [{ ...line, inVideo: { startMs: 2000, endMs: 3400 } }];
    final.timeline.shots = [{ ...shot, voice: 'unmatched', picture, lines }, ...rest];
    return final;
  });
  await page.goto(`/episodes/${episodeId}/final`);
  const gaps = page.getByRole('list', { name: '还差什么' });
  await expect(gaps).toContainText('1 个镜头的口型可能对不上：镜头 1');
  await expect(settings(page)).toContainText('没有认出视频里说的是不是这几句');
  await settings(page).getByText('只放视频的', { exact: true }).click();
  await expect(gaps).not.toContainText('口型');
  const line = settings(page).getByRole('group', { name: '第 1 句' });
  const [start, end] = ['开口', '说完'].map((name) =>
    line.getByRole('slider', { name: `第 1 句${name}` }),
  ) as [Locator, Locator];
  await expect(line).toContainText('2.00 秒');
  await start.press('ArrowRight');
  await expect(line).toContainText('2.02 秒');
  // 画面跟着停在开口的地方。
  await expect(preview(page).locator('.preview-time b')).toHaveText('0:02');
  await end.press('ArrowLeft');
  await expect(line).toContainText('3.38 秒');
  await checkAccessibility('dark')(page, '成片：台词的声音');

  // 只响视频自己的那一段，字幕到第 2 秒才出来。
  await line.getByRole('button', { name: '听这一句' }).click();
  const caption = preview(page).locator('.final-caption:visible');
  await expect(caption).toHaveAttribute('alt', '你来了。');
  await preview(page).getByRole('button', { name: '暂停', exact: true }).click();
  const { sounds } = await page.evaluate(() => window.playback);
  // 从开口之前半秒放起。提前排好的下一句在后面的镜头里，不算。
  const [video, later] = sounds;
  expect(Math.abs((video?.offsetMs ?? 0) - 1520)).toBeLessThan(150);
  expect((later?.contextMs ?? Number.POSITIVE_INFINITY) - (video?.contextMs ?? 0)).toBeGreaterThan(
    2400,
  );
  await line.getByRole('button', { name: '用播放头停着的时间' }).first().click();
  await expect(line).not.toContainText('2.02 秒');
  // 不能拖到说完之后。
  await start.press('End');
  await expect(line).toContainText('3.28 秒');
  await save(page);
  expect((await read(page, episodeId)).cut.voices).toMatchObject([
    { use: 'video', lines: [{ text: '你来了。', endMs: 3380 }] },
  ]);

  await settings(page).getByText('自动', { exact: true }).click();
  await expect(gaps).toContainText('口型可能对不上');
  await save(page);
  expect((await read(page, episodeId)).cut.voices).toEqual([]);
});

for (const theme of THEMES) {
  test(`无障碍检查：${theme}`, async ({ page }) => {
    const { episodeId } = await buildEpisode(page, `成片无障碍 ${theme}`, PLAN);
    await page.addInitScript((value) => localStorage.setItem('theme', value), theme);
    await page.goto(`/episodes/${episodeId}/final`);
    const check = checkAccessibility(theme);
    await expect(preview(page)).toBeVisible();
    await check(page, '成片：镜头');
    for (const name of ['字幕和画面', '音乐', '声音']) {
      await settings(page).getByRole('tab', { name }).click();
      await check(page, `成片：${name}`);
    }
  });
}
