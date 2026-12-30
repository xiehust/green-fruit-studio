import { expect, type Page, test } from '@playwright/test';
import { FASTH3, FULL_H3, type Omni, startOmni } from '../test/support/vllm-omni.ts';
import { checkAccessibility, THEMES } from './accessibility.ts';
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
