import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFfmpeg } from '@green-fruit/media';
import { FRAME_SIZES, labelBox } from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import sharp from 'sharp';
import { makeRecording } from '../test/support/recordings.ts';
import { FASTH3, FULL_H3, type Omni, startOmni } from '../test/support/vllm-omni.ts';
import { openZip } from '../test/support/zip.ts';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { watchPlayback } from './playback.ts';
import { inStudio, SELF_HOSTED, SELF_HOSTED_H3_PORT } from './studios.ts';
import { choose, openReadyShot, openTab, signIn } from './support.ts';

/** 用自己部署的 MiniMax H3 出视频。机器没开、排队和取消都和自部署的 MAGI-2 一样，在 self-hosted.test.ts 里。 */
test.describe.configure({ mode: 'serial' });
test.use(inStudio(SELF_HOSTED));
let omni: Omni;
test.beforeAll(async () => {
  omni = await startOmni({ port: SELF_HOSTED_H3_PORT, serves: 'h3' });
});
test.afterAll(() => omni.stop());

const DRAFT = '自部署 H3（草稿）';
const FINAL = '自部署 H3（定稿）';
const SLOW = { timeout: 30_000 };
const panel = (page: Page) => page.getByRole('region', { name: '生成视频', exact: true });

test('接入：写明许可和怎么填；测试连接说清是哪一种权重，该选哪个', async ({ page }) => {
  await signIn(page);
  await page.goto('/models/video/new');
  await page.getByRole('link', { name: '自部署 MiniMax H3' }).click();
  await expect(page.getByText('不授权在美国、欧盟、英国和韩国使用')).toBeVisible();
  await expect(page.getByRole('link', { name: '它的许可协议' })).toHaveAttribute(
    'href',
    'https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE',
  );
  await page.getByLabel('接口地址').fill(`${omni.url}/v1/videos`);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  const card = page.getByRole('region', { name: 'H3 视频机器', exact: true });
  await expect(card.getByRole('row', { name: new RegExp(DRAFT) })).toContainText('只走 8 步');
  await expect(card.getByRole('row', { name: new RegExp(FINAL) })).toContainText('走 50 步');
  const run = card.getByRole('button', { name: '测试连接' });
  await run.click();
  await expect(card).toContainText(`机器上是 FastH3（草稿），生成时选“${DRAFT}”`);
  omni.state.models = ['/data/weights'];
  await run.click();
  await expect(card).toContainText('从名称看不出是哪一种权重');
  omni.state.models = ['MiniMaxAI/MiniMax-H3-Image'];
  await run.click();
  await expect(card).toContainText('机器上是出图的 H3-Image，不是做视频的 H3');
  omni.state.models = [FULL_H3];
  await run.click();
  await expect(card).toContainText(`机器上是原版 H3（定稿），生成时选“${FINAL}”`);
  for (const theme of THEMES) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.reload();
    await expect(card).toBeVisible();
    await checkAccessibility(theme)(page, `自部署的 H3，${theme}`);
  }
});

test('生成：选的和机器上的对不上时，提交之前就说；换过来就能做，候选上写明是草稿', async ({
  page,
}) => {
  test.slow();
  omni.state.models = [FASTH3];
  const story = await openReadyShot(page, { name: '自己的 H3' });
  await openTab(page, '生成');
  await choose(panel(page).getByLabel('视频模型'), FINAL);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(panel(page)).toContainText(`请改选“${DRAFT}”`, SLOW);
  await expect(panel(page)).toContainText('改好之前，提交了也会马上失败');
  await choose(panel(page).getByLabel('视频模型'), DRAFT);
  await expect(panel(page)).not.toContainText('请改选');
  await expect(panel(page)).toContainText('适合出草稿');
  const silent = '没有台词，做出来的视频没有声音，雨声、脚步声这样的环境声也没有';
  await expect(panel(page).getByText(silent)).toBeVisible();
  await panel(page).getByRole('button', { name: '生成视频（不另外计费）', exact: true }).click();
  const candidate = page.getByRole('article', { name: '候选 1', exact: true });
  await expect(candidate).toContainText(/自部署 H3（草稿）.*不另外计费/, SLOW);
  // 补齐里也写明，不用点开。
  await story.addShot({ action: '转身' });
  await page.goto(`/episodes/${story.episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  const dialog = page.getByRole('dialog', { name: '补齐整集' });
  await choose(dialog.getByLabel('视频模型'), DRAFT);
  await expect(dialog.getByText(silent).first()).toBeVisible();
});

test('写齐了英文：提交之前写明会有声音；中文改了就标成对不上，不拿去拍，看过还对就接着用', async ({
  page,
}, info) => {
  await openReadyShot(page, { name: '打斗声' });
  await openTab(page, '生成');
  await choose(panel(page).getByLabel('视频模型'), DRAFT);
  await expect(panel(page)).toContainText('还没有英文的拍摄说明', SLOW);
  await openTab(page, '画面和台词');
  const cameraNote = page.getByText('景别和运镜只照英文，看看那里写了没有');
  await expect(cameraNote).toHaveCount(0);
  const english = page.locator('details').filter({ hasText: '给模型看的英文' });
  await english.locator('summary').click();
  await english.getByLabel('英文的拍摄说明').fill('阿栀 swings the umbrella down.');
  await expect(cameraNote).toBeVisible();
  await english.getByLabel('要有的声音（英文）').fill('a sharp whoosh, a heavy thud');
  const save = page.getByRole('button', { name: '保存', exact: true }).first();
  await save.click();
  await expect(page.getByText('已保存').first()).toBeVisible();
  await openTab(page, '生成');
  await expect(panel(page)).toContainText('会照英文的拍摄说明拍出动作声和环境声', SLOW);

  await openTab(page, '画面和台词');
  await expect(cameraNote).toBeVisible();
  // “开场站位”空着：站位照英文，镜头页和舞台页都不说没有告诉模型，也不劝人去填。
  const blocking = page.locator('details').filter({ hasText: '开场站位（' });
  await expect(blocking).toContainText('空着就行，站位照英文的拍摄说明', SLOW);
  await blocking.locator('summary').click();
  await expect(blocking.getByText('写了它，英文就对不上了')).toBeVisible();
  await expect(blocking).not.toContainText('才会告诉它');
  await blocking.getByRole('link', { name: '这一场的舞台' }).click();
  await expect(page.locator('.stand-sent')).toContainText(
    '站位照英文的拍摄说明，那里没写的由模型自己定',
  );
  await page.goBack();
  await expect(cameraNote).toBeVisible();
  await page.getByLabel('动作', { exact: true }).fill('阿栀慢慢坐下');
  // 对不上的不会拿去拍，这时选的景别和运镜算数。
  await expect(cameraNote).toHaveCount(0);
  await expect(english.getByText('和现在的中文对不上')).toBeVisible();
  await save.click();
  await openTab(page, '生成');
  await expect(panel(page)).toContainText('英文的拍摄说明对不上了', SLOW);
  for (const theme of THEMES) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.reload();
    await expect(english.getByText('和现在的中文对不上')).toBeVisible();
    await checkAccessibility(theme)(page, `英文的拍摄说明，${theme}`);
  }
  await english.screenshot({ path: info.outputPath('english.png') });
  await english.getByRole('button', { name: '英文不用改，还对得上' }).click();
  await save.click();
  await openTab(page, '生成');
  await expect(panel(page)).toContainText('会照英文的拍摄说明拍出动作声和环境声', SLOW);

  // 夹着中文的存得下，但是不能用，也不说只照英文。
  await openTab(page, '画面和台词');
  await expect(cameraNote).toBeVisible();
  await english.getByLabel('英文的拍摄说明').fill('阿栀 drops the 雨伞.');
  await save.click();
  await expect(cameraNote).toHaveCount(0, SLOW);
});

test('补声音：写好听得到什么，在成片页一次补齐；都放在配音下面，能单独关掉；导出和预览照同一份', async ({
  page,
}) => {
  test.slow();
  omni.state.models = [FULL_H3];
  const story = await openReadyShot(page, { name: '现场声', text: '末班车，还有七分钟。' });
  const { episodeId, locationId } = story;
  const read = async (url: string) => (await page.request.get(url)).json();
  const speech = page.getByRole('region', { name: '配音', exact: true });
  await openTab(page, '画面和台词');
  await speech
    .getByLabel(/上传录音/)
    .setInputFiles({ name: '录音.wav', mimeType: 'audio/wav', buffer: await makeRecording() });
  await expect(speech.getByText('自己上传', { exact: true })).toBeVisible(SLOW);
  await openTab(page, '生成');
  await choose(panel(page).getByLabel('视频模型'), FINAL);
  await panel(page).getByRole('button', { name: '生成视频（不另外计费）', exact: true }).click();
  await expect(page.getByRole('article', { name: '候选 1', exact: true })).toBeVisible(SLOW);

  await page.goto(`/episodes/${episodeId}/final`);
  const gaps = page.getByRole('list', { name: '还差什么' });
  await expect(gaps).toContainText('只有人声，说话之外是安静的');
  await gaps.getByRole('button', { name: '去补' }).click();
  const list = page.getByRole('list', { name: '现场声和环境声' });
  await expect(list).toContainText('没有用英文写要有什么声音');
  await expect(list).toContainText('没有写这个地点听得到什么');
  await expect(page.getByRole('button', { name: /^补齐/ })).toHaveCount(0);

  // 去写好再回来。
  await list.getByRole('link', { name: '去写' }).click();
  await expect(page).toHaveURL(new RegExp(`/locations/${locationId}`));
  await page.getByLabel('听得到什么（英文）').fill('steady rain on a tin roof');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存').first()).toBeVisible();
  // 直接到写声音的那一块，已经打开；只写声音就行。
  await page.goto(`/episodes/${episodeId}/final`);
  await page.getByRole('tab', { name: '声音' }).click();
  await list.getByRole('link', { name: '去镜头 1' }).click();
  const sound = page.getByLabel('要有的声音（英文）');
  await expect(sound).toBeInViewport();
  await sound.fill('cloth rustling, a wooden bench creaking');
  await page.getByRole('button', { name: '保存', exact: true }).first().click();
  await expect(page.getByText('已保存').first()).toBeVisible();

  await page.goto(`/episodes/${episodeId}/final`);
  await page.getByRole('tab', { name: '声音' }).click();
  await expect(gaps).not.toContainText('可能过期');
  // 机器回答出错，不知道收下没有：写成要处理，点得到那个任务，不说正在做。
  omni.next('create', () => ({ status: 500, body: {} }), 2);
  await page.getByRole('button', { name: '补齐 2 条' }).click();
  await expect(list.getByText('要你处理')).toHaveCount(2, SLOW);
  await expect(list).not.toContainText('正在做');
  for (const at of [0, 1]) {
    await list.getByRole('link', { name: '去处理' }).nth(at).click();
    await expect(page).toHaveURL(/\/works\/.*\/jobs#job-/);
    const card = page.locator(new URL(page.url()).hash);
    await expect(card.getByRole('button', { name: '结束这个任务' })).toBeInViewport();
    await page.goBack();
    await page.getByRole('tab', { name: '声音' }).click();
  }
  const { jobs } = await read(`/api/works/${story.workId}/jobs`);
  for (const { id, status } of jobs) {
    if (status !== 'unknown') continue;
    await story.send('post', `/api/jobs/${id}/resolve`, { action: 'not_submitted' });
  }
  await page.reload();
  await page.getByRole('tab', { name: '声音' }).click();
  await page.getByRole('button', { name: '补齐 2 条' }).click();
  await expect(list.getByText('用着', { exact: true })).toHaveCount(2, { timeout: 60_000 });
  for (const theme of THEMES) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.reload();
    await page.getByRole('tab', { name: '声音' }).click();
    await expect(list.getByText('用着', { exact: true })).toHaveCount(2);
    await checkAccessibility(theme)(page, `成片：现场声，${theme}`);
  }
  await expect(gaps).not.toContainText('只有人声');

  // 真的放一遍：配音、现场声和环境声三条都排上了。
  const preview = page.getByRole('region', { name: '成片预览' });
  await watchPlayback(page);
  await page.reload();
  await preview.getByRole('button', { name: '播放', exact: true }).click();
  await expect(preview.locator('.preview-time b')).toHaveText('0:02', SLOW);
  await preview.getByRole('button', { name: '暂停', exact: true }).click();
  const { sounds } = await page.evaluate(() => window.playback);
  expect(sounds.length).toBeGreaterThanOrEqual(3);

  // 单独一个镜头关掉，保存之后别处也照着。
  const timeline = () => read(`/api/episodes/${episodeId}/timeline`);
  expect((await timeline()).shots[0].picture.fieldId).toBeTruthy();
  expect((await timeline()).bedPasses).toHaveLength(1);
  await page.getByRole('tab', { name: /^镜头/ }).click();
  await page.getByText('放补的现场声').click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存').first()).toBeVisible();
  expect((await timeline()).shots[0].picture.fieldId).toBeUndefined();
});

test('照角色的声音重说：先做标准音、听过定稿，再一次重说；没有核对的先不放，听过选上就用，换得回去', async ({
  page,
}) => {
  test.slow();
  omni.state.models = [FULL_H3];
  const story = await openReadyShot(page, { name: '重说', text: '末班车，还有七分钟。' });
  const { episodeId } = story;
  const speech = page.getByRole('region', { name: '配音', exact: true });
  await openTab(page, '画面和台词');
  await speech.getByLabel(/上传录音/).setInputFiles({
    ...{ name: '录音.wav', mimeType: 'audio/wav' },
    buffer: await makeRecording({ seconds: 3.8 }),
  });
  await expect(speech.getByText('自己上传', { exact: true })).toBeVisible(SLOW);
  await openTab(page, '生成');
  await choose(panel(page).getByLabel('视频模型'), FINAL);
  await panel(page).getByRole('button', { name: '生成视频（不另外计费）', exact: true }).click();
  await expect(page.getByRole('article', { name: '候选 1', exact: true })).toBeVisible(SLOW);

  const openSounds = async () => {
    await page.goto(`/episodes/${episodeId}/final`);
    await page.getByRole('tab', { name: '声音' }).click();
  };
  await openSounds();
  const list = page.getByRole('list', { name: '照角色的声音重说' });
  await expect(list).toContainText('还没有定稿的标准音');
  await list.getByRole('link', { name: '去给角色定音色' }).click();
  // 直接到设定页那一块。用的是模拟的提示音，做不了样本，能用自己的录音。
  const speaker = page.getByRole('region', { name: '角色的声音' }).getByRole('listitem');
  await expect(speaker).toContainText('（模拟的提示音，要换成真的）');
  await speaker.getByRole('link', { name: '或者用几句配音接成一段' }).click();
  await expect(page.getByText('还没有定稿的样本')).toBeVisible();
  await page.getByText('或者用几句配音接成一段').click();
  await page.getByRole('checkbox', { name: /末班车，还有七分钟/ }).check();
  await page.getByRole('button', { name: '用这 1 句做一段' }).click();
  await expect(page.getByText('刚做好、还没有定稿的标准音')).toBeVisible(SLOW);
  await checkAccessibility('dark')(page, '角色：标准音');
  await page.getByRole('button', { name: '听过了，定稿' }).click();
  await expect(page.getByText('正在用的标准音')).toBeVisible();

  await openSounds();
  await page.getByRole('button', { name: '重说 1 段' }).click();
  await expect(list).toContainText('没有核对，还没有用', { timeout: 60_000 });
  const timeline = async () =>
    (await (await page.request.get(`/api/episodes/${episodeId}/timeline`)).json()).shots[0];
  expect((await timeline()).voice).not.toBe('revoiced');
  await expect(page.getByRole('list', { name: '还差什么' })).toContainText('请听一遍');
  for (const theme of THEMES) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await openSounds();
    await expect(list).toContainText('没有核对，还没有用');
    await checkAccessibility(theme)(page, `成片：重说，${theme}`);
  }

  // “请听一遍”留在这一页，打开那个镜头。
  await page
    .getByRole('list', { name: '还差什么' })
    .getByRole('listitem')
    .filter({ hasText: '请听一遍' })
    .getByRole('button', { name: '1', exact: true })
    .click();
  const voice = page.getByRole('group', { name: '台词的声音' });
  await voice.getByText('重说的').click();
  await expect(page.getByText('字幕照它说的时间')).toBeVisible();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存').first()).toBeVisible();
  expect((await timeline()).voice).toBe('revoiced');
  await page.getByRole('tab', { name: '声音' }).click();
  await expect(list).toContainText('用着');
  await page.getByRole('tab', { name: /^镜头/ }).click();
  await voice.getByText('录音', { exact: true }).click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(async () => (await timeline()).voice).not.toBe('revoiced');
  await page.goto(`/shots/${story.shotId}`);
  await openTab(page, '记录');
  await expect(page.getByText('结果在成片页的“声音”里').first()).toBeVisible();
});

test('不先配音：选照标准音说，还差什么写在旁边、点得过去；写齐了一次拍出来，能换回照配音拍', async ({
  page,
}) => {
  test.slow();
  omni.state.models = [FULL_H3];
  const story = await openReadyShot(page, { name: '直接拍', text: '末班车，还有七分钟。' });
  const { episodeId, shotId } = story;
  await openTab(page, '生成');
  await choose(panel(page).getByLabel('视频模型'), FINAL);
  const way = panel(page).getByLabel('台词怎么拍');
  await expect(way).toContainText('跟作品：照标准音说');
  await expect(panel(page)).toContainText('还没有定稿的标准音');
  await expect(panel(page)).not.toContainText('还没有配音');
  // 先借录音做一段标准音。
  await openTab(page, '画面和台词');
  const speech = page.getByRole('region', { name: '配音', exact: true });
  await speech.getByLabel(/上传录音/).setInputFiles({
    ...{ name: '录音.wav', mimeType: 'audio/wav' },
    buffer: await makeRecording({ seconds: 3.8 }),
  });
  await expect(speech.getByText('自己上传', { exact: true })).toBeVisible(SLOW);
  await openTab(page, '生成');
  await expect(panel(page)).toContainText('这一次照配音拍');
  const { workId } = story;
  const { characters } = await (await page.request.get(`/api/works/${workId}/settings`)).json();
  await page.goto(`/characters/${characters[0].id}`);
  await page.getByText('或者用几句配音接成一段').click();
  await page.getByRole('checkbox', { name: /末班车，还有七分钟/ }).check();
  await page.getByRole('button', { name: '用这 1 句做一段' }).click();
  await page.getByRole('button', { name: '听过了，定稿' }).click(SLOW);
  await expect(page.getByText('正在用的标准音')).toBeVisible();

  await page.goto(`/shots/${shotId}#english`);
  await page.getByLabel('英文的拍摄说明').fill('阿栀 looks up as the clock ticks.');
  await page.getByLabel('第 1 句的语气（英文）').fill('quiet, hopeful');
  await page.getByRole('button', { name: '保存', exact: true }).first().click();
  await expect(page.getByText('已保存').first()).toBeVisible();
  await openTab(page, '生成');
  await expect(panel(page)).toContainText('画面和声音一次拍出来，每句多长按字数估');
  for (const theme of THEMES) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.reload();
    await openTab(page, '生成');
    await expect(way).toBeVisible();
    await checkAccessibility(theme)(page, `镜头：台词怎么拍，${theme}`);
  }
  await panel(page).getByRole('button', { name: '生成视频（不另外计费）', exact: true }).click();
  await expect(page.getByRole('article', { name: '候选 1', exact: true })).toBeVisible(SLOW);
  const request = [...omni.jobs.values()].at(-1)?.request;
  expect(request?.voice).toBeTruthy();
  expect(request?.prompt).toContain('quiet, hopeful');

  await page.goto(`/episodes/${episodeId}/final`);
  const voice = page.getByRole('group', { name: '台词的声音' });
  await expect(voice.getByText('视频的', { exact: true })).toBeVisible(SLOW);
  // 还没有核对，先放以前的配音：写明和嘴形对不上，叫人选的那一项真的在那里。
  await expect(page.getByRole('list', { name: '还差什么' })).toContainText(
    '先放以前的配音，和嘴形对不上',
  );
  await page.getByRole('tab', { name: '声音' }).click();
  await expect(page.getByRole('list', { name: '照角色的声音重说' })).toContainText(
    '把台词的声音选成“视频的”',
  );
  await page.goto(`/shots/${shotId}`);
  await openTab(page, '生成');
  await choose(way, '照配音拍');
  await expect(panel(page)).toContainText('先配好音，视频照着它对口型');
  await expect(page.getByRole('article', { name: '候选 1', exact: true })).not.toContainText(
    '可能过期',
  );
  await choose(way, '跟作品：照标准音说');
  await expect(panel(page)).toContainText('不用先配音');

  // 改了台词，以前的配音也过期了：重新拍就行，不叫他先去重做配音。
  await openTab(page, '画面和台词');
  await page.getByLabel('台词原文').fill('末班车，还有八分钟。');
  await expect(page.getByText('照标准音拍好之后再改，拍好的会标成可能过期')).toBeAttached();
  await page.getByRole('button', { name: '保存', exact: true }).first().click();
  await openTab(page, '生成');
  const next = page.getByRole('region', { name: '下一步' });
  await expect(next).toContainText('可能过期');
  await expect(next).toContainText('按现在的内容再生成一个候选');
  await expect(next).not.toContainText('配音');
});

/** 一张图的四边，从正中往里数第三个像素是不是黑的。正中不会碰到左上角的标识。 */
async function blackEdges(image: Buffer): Promise<string[]> {
  const { data, info } = await sharp(image).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const [x, y] = [Math.floor(width / 2), Math.floor(height / 2)];
  const places = {
    ...{ 左: [2, y], 右: [width - 3, y], 上: [x, 2], 下: [x, height - 3] },
  } as Record<string, [number, number]>;
  return Object.entries(places).flatMap(([side, [left, top]]) =>
    (data[top * width + left] ?? 0) < 40 ? side : [],
  );
}

test('H3 的画面和成片差一点点：预览和素材包都铺满，没有黑边，标识还在原处；横屏画面放进竖屏的照旧补黑', async ({
  page,
}) => {
  test.slow();
  omni.state.models = [FULL_H3];
  const story = await openReadyShot(page, { name: '不留黑边' });
  const wide = await story.addShot({ action: '转身' });
  const film = async (shotId: string) => {
    await page.goto(`/shots/${shotId}`);
    await openTab(page, '生成');
    await choose(panel(page).getByLabel('视频模型'), FINAL);
    await panel(page).getByRole('button', { name: '生成视频（不另外计费）', exact: true }).click();
    await expect(page.getByRole('article', { name: '候选 1', exact: true })).toBeVisible(SLOW);
  };
  await film(story.shotId);
  omni.state.replaceSize = '420x240';
  await film(wide.id);
  omni.state.replaceSize = null;

  await page.goto(`/episodes/${story.episodeId}/final`);
  const preview = page.getByRole('region', { name: '成片预览' });
  const stage = preview.locator('.preview-stage');
  const edges = async () => blackEdges(await stage.screenshot());
  await expect.poll(edges, SLOW).toEqual([]);
  // 标识照导出的画面放，不跟着画面放大。
  const [frame, label] = [
    await stage.boundingBox(),
    await stage.locator('.final-label').boundingBox(),
  ];
  const box = labelBox('9:16');
  const { width } = FRAME_SIZES['9:16'];
  const scale = (frame?.width ?? 0) / width;
  expect((label?.x ?? 0) - (frame?.x ?? 0)).toBeCloseTo(box.left * scale, 0);
  expect((label?.y ?? 0) - (frame?.y ?? 0)).toBeCloseTo(box.top * scale, 0);
  await preview.getByRole('slider', { name: '时间条' }).press('ArrowRight');
  await expect.poll(edges, SLOW).toEqual(['上', '下']);

  // 素材包里裁好的镜头也一样。
  await page.getByRole('tab', { name: '导出' }).click();
  await page.getByRole('button', { name: '导出素材包' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '仍然导出' }).click();
  const link = page.getByRole('list', { name: '导出过的' }).getByRole('link', { name: '下载' });
  await expect(link).toBeVisible({ timeout: 120_000 });
  const [packed] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const files = await openZip(await readFile(await packed.path()));
  const clips = [...files].filter(([name]) => name.startsWith('镜头/'));
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-edges-'));
  try {
    const found: string[][] = [];
    for (const [index, [, bytes]] of clips.entries()) {
      const [clip, image] = [join(directory, `${index}.mp4`), join(directory, `${index}.png`)];
      await writeFile(clip, bytes);
      await runFfmpeg(['-i', clip, '-frames:v', '1'], image);
      found.push(await blackEdges(await readFile(image)));
    }
    expect(found).toEqual([[], ['上', '下']]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
