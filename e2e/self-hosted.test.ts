import type { LineSpeech } from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { makeRecording } from '../test/support/recordings.ts';
import { type Omni, startOmni } from '../test/support/vllm-omni.ts';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { SAND_AI_KEY } from './sand-ai.ts';
import { inStudio, SELF_HOSTED, SELF_HOSTED_PROVIDER_PORT } from './studios.ts';
import { answer, choose, comeBack, listedShot, openReadyShot, openTab, signIn } from './support.ts';

/** 用自己部署的 MAGI-2，机器是本机的假 vLLM-Omni。它一次只做一条，几条测试同时跑会互相等。 */
test.describe.configure({ mode: 'serial' });
test.use(inStudio(SELF_HOSTED));
let omni: Omni;
test.beforeAll(async () => {
  omni = await startOmni({ port: SELF_HOSTED_PROVIDER_PORT });
});
test.afterAll(() => omni.stop());
test.beforeEach(() => {
  omni.state.runMs = 300;
  omni.repair();
});

const region = (page: Page, name: string) =>
  page.getByRole('region', { name, exact: true, includeHidden: true });
const panel = (page: Page) => region(page, '生成视频');
const records = (page: Page) => region(page, '这个镜头的生成记录');
const generate = (page: Page) =>
  panel(page).getByRole('button', { name: '生成视频（不另外计费）', exact: true });
const SLOW = { timeout: 30_000 };

async function pick(page: Page) {
  await openTab(page, '生成');
  await choose(panel(page).getByLabel('视频模型'), '自部署 MAGI-2');
  await expect(generate(page)).toBeEnabled();
}

test('在模型页接入：只填地址，密钥可以没有；连不上时说清是机器还是隧道', async ({ page }) => {
  await signIn(page);
  await page.goto('/models/video/new');
  await page.getByRole('link', { name: '自部署 MAGI-2' }).click();
  await expect(page.getByText('studio 不另外计费').first()).toBeVisible();
  await expect(page.getByLabel('密钥', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('鉴权方式')).toContainText('不需要密钥');
  await page.getByLabel('接口地址').fill('http://192.168.1.5:8000');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('MODEL_ALLOWED_HOSTS');
  await page.getByLabel('接口地址').fill(`${omni.url}/v1`);
  await page.getByRole('button', { name: '保存', exact: true }).click();

  const card = page.getByRole('region', { name: '我的机器', exact: true });
  await expect(card).toContainText('已填地址');
  await expect(card).toContainText('机器上有没有 MAGI-2，不生成');
  await expect(card.getByRole('row', { name: /自部署 MAGI-2/ })).toContainText('不另外计费');
  await omni.turnOff();
  await card.getByRole('button', { name: '测试连接' }).click();
  await expect(card).toContainText('连不上，“我的机器”没有开，或者隧道断了');
  await omni.reconnect();
  await card.getByRole('button', { name: '测试连接' }).click();
  await expect(card).toContainText('能连上，机器上有 MAGI-2');
  // 新作品的默认没有跟着变。
  await expect(page.getByRole('region', { name: '视频候选' })).toContainText('现在是模拟的');
  for (const theme of THEMES) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.reload();
    await expect(card).toBeVisible();
    await checkAccessibility(theme)(page, `自部署的供应商，${theme}`);
  }
});

test('生成：没有付费的按钮和确认；看得出在排队；再排一个会先问；排队的能取消', async ({ page }) => {
  test.slow();
  omni.state.runMs = null;
  await openReadyShot(page, { name: '自己的机器', text: '你来了。' });
  await region(page, '配音')
    .getByLabel('给“你来了。”上传录音')
    .setInputFiles({
      name: '录音.wav',
      mimeType: 'audio/wav',
      buffer: await makeRecording(),
    });
  await expect(region(page, '配音').getByText('自己上传', { exact: true })).toBeVisible(SLOW);
  await pick(page);
  // 换模型时没有问“会真的花钱”，页面里也没有真实花费。
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(panel(page)).toContainText('按你自己的机器计时，studio 不另外计费');
  await expect(panel(page)).toContainText('一次只做一条');
  await expect(panel(page)).not.toContainText(/真实花费|扣费|[0-9] 元/);
  await expect(panel(page).getByLabel('模拟哪种情况')).toHaveCount(0);
  await expect(panel(page).getByRole('button', { name: /^花/ })).toHaveCount(0);

  await generate(page).click();
  await expect(records(page)).toContainText('你的机器正在生成', SLOW);
  await expect(panel(page)).toContainText('1 个正在生成');
  await generate(page).click();
  await answer(page, '再排一个吗？', '取消');
  expect(omni.jobs.size).toBe(1);
  await generate(page).click();
  await answer(page, '再排一个吗？', '再生成一个');
  await expect(records(page)).toContainText('正在排队：它一次只做一条', SLOW);
  await expect(panel(page)).toContainText('1 个正在生成，1 个在排队');
  // 正在淡出的提示，对比度是不够的。
  await expect(page.locator('.toast-text')).toHaveCount(0, SLOW);
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await checkAccessibility(theme)(page, `自部署在排队，${theme}`);
  }
  // 新的在前，排队的是第一个。
  await openTab(page, '记录');
  await records(page).getByRole('button', { name: '取消' }).first().click();
  await expect(records(page)).toContainText('已经取消', SLOW);

  omni.finishRunning();
  const candidate = page.getByRole('article', { name: '候选 1', exact: true });
  await expect(candidate).toContainText(/自部署 MAGI-2.*不另外计费/, SLOW);
  expect([...omni.jobs.values()].map(({ request }) => request.audioMask)).toEqual([0]);
});

test('机器关了：不一直转，写清原因；重开后旧的标成失败，能重新生成', async ({ page }) => {
  test.slow();
  omni.state.runMs = null;
  const story = await openReadyShot(page, { name: '机器会关' });
  await pick(page);
  await generate(page).click();
  await expect(records(page)).toContainText('你的机器正在生成', SLOW);
  await omni.turnOff();
  await openTab(page, '记录');
  await expect(records(page)).toContainText('机器没开', SLOW);
  await expect(records(page)).toContainText('“我的机器”没有开，或者隧道断了');
  // 哪里都不能一直转，也不能写成正在生成。
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  await expect(page.locator('.generating')).toContainText('1 个在等：机器没开');
  await expect(listedShot(page, 1)).toContainText('机器没开');
  // 画布上也一样，不能写成生成中。
  await page.goto(`/episodes/${story.episodeId}`);
  await expect(page.getByRole('region', { name: '进度', exact: true })).toContainText('待处理 1');
  await expect(page.getByRole('region', { name: '进度', exact: true })).not.toContainText('生成中');
  await expect(page.getByRole('region', { name: '下一步' })).toContainText('1 个镜头机器没开');
  await expect(page.getByRole('group', { name: '下面显示什么' })).toContainText('1 个镜头机器没开');
  await expect(page.locator('main')).not.toContainText(/正在做|个镜头在做/);
  await page.goto(`/shots/${story.shotId}`);
  await openTab(page, '生成');
  await expect(panel(page)).toContainText('30 分钟之内开好就自动接着交', SLOW);
  await omni.turnOnAgain();
  await expect(records(page)).toContainText('机器说没有这个任务，多半是重新开过', SLOW);
  await expect(records(page)).toContainText('不再等了', SLOW);
  await comeBack(page);
  omni.state.runMs = 300;
  await openTab(page, '生成');
  await generate(page).click();
  await expect(page.getByRole('article', { name: '候选 1', exact: true })).toBeVisible(SLOW);
});

test('补齐：几段一起交给机器，不用付费的按钮，没有开就先排着', async ({ page }) => {
  test.slow();
  const story = await openReadyShot(page, { name: '一起交' });
  await story.addShot({ action: '转身' });
  await page.goto(`/episodes/${story.episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  const dialog = page.getByRole('dialog', { name: '补齐整集' });
  const total = dialog.locator('.batch-total');
  await omni.turnOff();
  await choose(dialog.getByLabel('视频模型'), '自部署 MAGI-2');
  await expect(total.getByRole('button')).toHaveText('做 2 个视频，不另外计费');
  await expect(total.getByRole('button')).not.toHaveClass(/paid/);
  await expect(total).toContainText('一次只做一条，多的排队');
  await expect(dialog).toContainText('“我的机器”没有开', SLOW);
  await total.getByRole('button').click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(dialog.getByRole('status').filter({ hasText: '2 个任务' })).toBeVisible();
  await omni.reconnect();
  await expect(dialog.getByRole('status').filter({ hasText: '2 个做好了' })).toBeVisible(SLOW);
});

test('机器开着但一直出错：各处都写查不到进展，不转；可以马上结束，修好之后接着查', async ({
  page,
}) => {
  test.slow();
  omni.state.runMs = null;
  const story = await openReadyShot(page, { name: '一直出错' });
  await pick(page);
  await generate(page).click();
  await expect(records(page)).toContainText('你的机器正在生成', SLOW);
  omni.break('query', () => ({ status: 500, body: {} }));
  await openTab(page, '记录');
  await expect(records(page)).toContainText('查不到进展：服务器出错（HTTP 500）', SLOW);
  await expect(page.locator('.generating')).toContainText('1 个查不到进展');
  // 文字和后面的按钮不能贴在一起。
  const gap = await page.locator('.generating-text').evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element.firstChild as Node);
    const button = element.querySelector('button')?.getBoundingClientRect();
    return (button?.left ?? 0) - range.getBoundingClientRect().right;
  });
  expect(gap).toBeGreaterThanOrEqual(8);
  await expect(listedShot(page, 1)).toContainText('查不到进展');
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/正在生成 \d|小时没有结果/);
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await checkAccessibility(theme)(page, `自部署查不到进展，${theme}`);
  }
  await page.goto('/');
  const active = page.getByRole('region', { name: '正在生成' }).getByRole('listitem');
  await expect(active.filter({ hasText: '一直出错' })).toContainText('查不到进展');
  await expect(active.filter({ hasText: '一直出错' }).getByRole('progressbar')).toHaveCount(0);

  await page.goto(`/shots/${story.shotId}`);
  await openTab(page, '记录');
  await records(page).getByRole('button', { name: '结束，不再等' }).click();
  await expect(records(page)).toContainText('不再等了');
  await expect(records(page)).toContainText('已经由人结束');
  omni.repair();
  omni.finishRunning();
  await records(page).getByRole('button', { name: '接着查' }).click();
  await expect(page.getByRole('article', { name: '候选 1', exact: true })).toBeVisible(SLOW);
});

test('有的有录音、有的没有：生成和补齐之前都写明哪一句，带去补上', async ({ page }) => {
  test.slow();
  const story = await openReadyShot(page, { name: '混着录音', text: '你来了。' });
  const shot = await (await page.request.get(`/api/shots/${story.shotId}`)).json();
  const [line] = shot.lines;
  await story.change(`/api/shots/${story.shotId}`, shot.version, {
    lines: [line, { ...line, id: crypto.randomUUID(), text: '等很久了。' }],
  });
  const { lines } = await (await page.request.get(`/api/shots/${story.shotId}/jobs`)).json();
  await story.create(`/api/shots/${story.shotId}/speech`, {
    lines: lines.map(({ lineId, fingerprint }: LineSpeech) => ({ lineId, fingerprint })),
  });
  await page.reload();
  const speech = region(page, '配音');
  await openTab(page, '画面和台词');
  // 先等提示音都做好，否则上传时看到的已经不是最新的，会被拒绝。
  await expect(speech.getByText('自动用最新的')).toHaveCount(2, SLOW);
  await speech
    .getByLabel('给“等很久了。”上传录音')
    .setInputFiles({ name: '录音.wav', mimeType: 'audio/wav', buffer: await makeRecording() });
  await expect(speech.getByText('自己上传', { exact: true })).toBeVisible(SLOW);
  await pick(page);
  const warning = panel(page).getByRole('region', { name: '有的台词没有真的声音' });
  await expect(warning).toContainText('镜头 1 的“你来了。”没有真的声音');
  await expect(warning).toContainText('全部由模型自己念');
  await warning.getByRole('button', { name: '去补上真的声音' }).click();
  await expect(speech).toBeFocused();

  await page.goto(`/episodes/${story.episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  const dialog = page.getByRole('dialog', { name: '补齐整集' });
  await expect(dialog).toContainText('镜头 1 的“你来了。”没有真的声音');
  await dialog.getByRole('link', { name: '去补上真的声音' }).click();
  await expect(page).toHaveURL(new RegExp(`/shots/${story.shotId}#speech$`));
});

test('从自己的机器换成官方：换镜头的模型、换默认、补齐、合成一段，都先说清会真的花钱', async ({
  page,
}) => {
  test.slow();
  const before = omni.count('create');
  const story = await openReadyShot(page, { name: '换成官方', durationMs: 4000 });
  await story.create('/api/providers', {
    ...{ name: 'Sand.ai', protocol: 'sand_ai', auth: 'bearer', key: SAND_AI_KEY },
  });
  const next = await story.addShot({ action: '转身' });
  const setModel = (url: string, data: object) => story.send('post', url, data);
  await story.change(`/api/works/${story.workId}`, 1, { videoModel: 'self-hosted-magi-2' });
  const ASK = 'MAGI-2 会真的花钱，要用它吗？';

  await page.reload();
  await openTab(page, '生成');
  await expect(generate(page)).toBeEnabled(SLOW);
  await choose(panel(page).getByLabel('视频模型'), 'MAGI-2');
  await answer(page, ASK, '取消');
  await expect(generate(page)).toBeVisible();

  await page.goto(`/episodes/${story.episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  const batch = page.getByRole('dialog', { name: '补齐整集' });
  await expect(batch.locator('.batch-total').getByRole('button')).toHaveText(
    '做 2 个视频，不另外计费',
  );
  await choose(batch.getByLabel('视频模型'), 'MAGI-2');
  const pay = batch.locator('.batch-total').getByRole('button', { name: /^花 .* 元/ });
  await expect(pay).toHaveClass(/paid/);
  await expect(pay).toBeEnabled();
  await pay.click();
  await answer(page, ASK, '取消');

  await page.goto(`/works/${story.workId}`);
  await choose(page.getByLabel('默认的视频模型（镜头里可以另选）'), 'MAGI-2');
  await answer(page, ASK, '取消');

  // 镜头页还开着时，默认在别处换成了官方的：按钮变成付费的，先停住，看过才能点。
  await page.goto(`/shots/${story.shotId}`);
  await openTab(page, '生成');
  await expect(generate(page)).toBeEnabled(SLOW);
  await story.change(`/api/works/${story.workId}`, 2, { videoModel: 'magi-2' });
  await comeBack(page);
  await expect(page.getByRole('button', { name: '按现在的价格' })).toBeVisible();
  await expect(panel(page).getByRole('button', { name: /^花 .* 生成视频/ })).toBeDisabled();
  await setModel(`/api/segments/${next.segment.id}/video-model`, {
    ...{ videoModel: 'self-hosted-magi-2', replaces: null },
  });
  await page.goto(`/shots/${story.shotId}`);
  await page.getByRole('button', { name: '和后面的镜头 2 合成一段' }).click();
  const merge = page.getByRole('dialog', { name: '镜头 1、2 合成一段' });
  const warning = merge.getByRole('region', { name: '会变成真的花钱' });
  await expect(warning).toContainText('镜头 2 现在用自己部署的，不另外计费。改了之后用 MAGI-2');
  await expect(warning).toBeInViewport();
  await expect(merge.getByRole('row', { name: /^现在/ })).toContainText('不另外计费');
  await expect(merge).toContainText('不能比较省不省');
  await merge.getByRole('button', { name: '先不改' }).click();
  // 从头到尾没有交给谁。
  expect(omni.count('create')).toBe(before);
});
