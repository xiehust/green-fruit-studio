import { expect, type Page, test } from '@playwright/test';
import { makeRecording } from '../test/support/recordings.ts';
import { type Omni, startOmni } from '../test/support/vllm-omni.ts';
import { checkAccessibility, THEMES } from './accessibility.ts';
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
  await openReadyShot(page, { name: '机器会关' });
  await pick(page);
  await generate(page).click();
  await expect(records(page)).toContainText('你的机器正在生成', SLOW);
  await omni.turnOff();
  await openTab(page, '记录');
  await expect(records(page)).toContainText('查不到进展', SLOW);
  await expect(records(page)).toContainText('“我的机器”没有开，或者隧道断了');
  // 哪里都不能一直转，也不能写成正在生成。
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  await expect(page.getByText('有 1 个在等：机器没有开')).toBeVisible();
  await expect(listedShot(page, 1)).toContainText('机器没开');
  await openTab(page, '生成');
  await expect(panel(page)).toContainText('半小时之内开好就自动接着交', SLOW);
  await omni.turnOnAgain();
  await expect(records(page)).toContainText('机器重新开过，这个任务已经跟着没了', SLOW);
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
