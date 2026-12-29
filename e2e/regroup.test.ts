/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { listedShot, loseNextResponse, openReadyShot, openTab } from './support.ts';

/** 等模拟供应商排队、生成和下载。 */
const SLOW = { timeout: 45_000 };
const box = (page: Page) => page.getByRole('region', { name: '和谁一起生成' });
const candidates = (page: Page) => page.getByRole('region', { name: '候选', exact: true });
/** 生成一个候选，再回到画面和台词。 */
async function generate(page: Page) {
  await openTab(page, '生成');
  await page.getByRole('button', { name: /^生成视频/ }).click();
  await openTab(page, '画面和台词');
}
const MERGE = '镜头 1、2 合成一段';

/** 两个各 2 秒的镜头，停在第一个。 */
async function openTwo(page: Page, name: string, durationMs = 4000) {
  const story = await openReadyShot(page, { name, durationMs });
  await story.addShot({ action: '转身', text: '走吧。' });
  await page.reload();
  await expect(box(page)).toContainText('这个镜头自己一段');
  return story;
}

test('合成一段：先写明省多少和代价，旧的候选留着、写明为什么不能选；拆开之后又能选', async ({
  page,
}) => {
  test.slow();
  await openTwo(page, '合成一段', 4000);
  await generate(page);
  await candidates(page).getByRole('button', { name: '选用候选 1' }).click(SLOW);
  await expect(candidates(page)).toContainText('已选用');

  await box(page).getByRole('button', { name: '和后面的镜头 2 合成一段' }).click();
  const dialog = page.getByRole('dialog', { name: MERGE });
  await expect(dialog).toContainText('价格一样，不省钱');
  await expect(dialog).toContainText('镜头 1 的 1 个候选不能再选用，包括现在选用的那个');
  await expect(dialog).toContainText('有一处不满意，要整段一起重做，每个候选 4.00 元');
  await dialog.getByRole('button', { name: MERGE }).click();
  await expect(box(page)).toContainText('镜头 1、2 合成了一段，一次生成');
  await expect(candidates(page)).toContainText('还没有候选');
  await page.getByText('改分法之前的 1 个候选').click();
  const old = page.getByRole('article', { name: '镜头 1 以前的候选' });
  await expect(old).toContainText('现在镜头 1、2 合成一段，和它拍的不一样，所以不能选用');
  await expect(old).toContainText('以前选用的');
  // 缺的配音在另一个镜头里，要带过去。
  await openTab(page, '生成');
  const speech = page.getByRole('region', { name: '生成视频' });
  await expect(speech).toContainText('镜头 2 有 1 句台词还没有配音');
  await speech.getByRole('link', { name: '去那个镜头看配音' }).first().click();
  await expect(page.getByRole('heading', { name: '镜头 2', level: 1 })).toBeVisible();
  await expect(page.getByRole('tab', { name: /^画面和台词/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('region', { name: '配音', exact: true })).toBeInViewport();

  await box(page).getByRole('button', { name: '拆开，每个镜头一段' }).click();
  const split = page.getByRole('dialog', { name: '拆开镜头 1、2' });
  await expect(split).toContainText('镜头 1 以前这样分的时候做过 1 个候选，又能选了');
  await split.getByRole('button', { name: '拆开镜头 1、2' }).click();
  await expect(box(page)).toContainText('这个镜头自己一段');
  await listedShot(page, 1).click();
  await expect(candidates(page)).toContainText('已选用');
});

test('太短的两个合起来省钱；没收到回答再试一次没有关系；没保存时不能改', async ({ page }) => {
  await openTwo(page, '短镜头', 2000);
  await page.getByLabel('动作').fill('写到一半');
  await expect(box(page).getByRole('button')).toBeDisabled();
  await page.getByRole('button', { name: '保存' }).click();
  await expect(page.getByRole('status').first()).toHaveText('已保存');
  await box(page).getByRole('button').click();
  const dialog = page.getByRole('dialog', { name: MERGE });
  await expect(dialog).toContainText('每轮省 2.00 元');
  await loseNextResponse(page, '**/api/segments/regroup', 'POST');
  await dialog.getByRole('button', { name: MERGE }).click();
  await expect(dialog.getByRole('alert')).toContainText('不确定有没有合成一段');
  await expect(dialog.getByRole('alert')).toBeInViewport();
  await dialog.getByRole('button', { name: MERGE }).click();
  await expect(box(page)).toContainText('镜头 1、2 合成了一段');
});

test('合起来太长时不能合，写明上限', async ({ page }) => {
  await openTwo(page, '太长', 9000);
  await box(page).getByRole('button').click();
  const dialog = page.getByRole('dialog', { name: MERGE });
  await expect(dialog).toContainText('合起来有 18 秒，模拟 MiniMax H3 一次最多 15 秒');
  await expect(dialog.getByRole('button', { name: MERGE })).toBeDisabled();
});

for (const color of THEMES) {
  test(`合成一段的对话框和以前的候选，${color === 'dark' ? '深色' : '浅色'}没有无障碍问题，只用键盘能完成`, async ({
    page,
  }) => {
    test.slow();
    await page.addInitScript((theme) => localStorage.setItem('theme', theme), color);
    await openTwo(page, `合成一段${color}`, 4000);
    await generate(page);
    await expect(page.getByRole('article', { name: '候选 1', exact: true })).toBeVisible(SLOW);
    await box(page).getByRole('button').focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: MERGE });
    const confirm = dialog.getByRole('button', { name: MERGE });
    await expect(confirm).toBeEnabled();
    await checkAccessibility(color)(page, '合成一段', { popup: true });
    for (let step = 0; step < 6; step += 1) {
      if (await confirm.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(box(page)).toContainText('合成了一段');
    await page.getByText('改分法之前的 1 个候选').click();
    await checkAccessibility(color)(page, '以前的候选');
  });
}

test('原来用模拟的，合起来会真的花钱：改之前写明，模拟和真实的金额不加在一起', async ({ page }) => {
  const story = await openReadyShot(page, { name: '模拟变真的', durationMs: 4000 });
  const next = await story.addShot({ action: '转身' });
  await story.send('patch', `/api/works/${story.workId}`, {
    version: 1,
    saveId: crypto.randomUUID(),
    videoModel: 'magi-2',
  });
  const url = `/api/segments/${next.segment.id}/video-model`;
  await story.send('post', url, { videoModel: 'simulated:magi-2', replaces: null });
  await page.reload();
  await box(page).getByRole('button', { name: '和后面的镜头 2 合成一段' }).click();
  const dialog = page.getByRole('dialog', { name: MERGE });
  const warning = dialog.getByRole('region', { name: '会变成真的花钱' });
  await expect(warning).toContainText('镜头 2 现在用模拟的，不花钱。改了之后用 MAGI-2');
  await expect(warning).toBeInViewport();
  await expect(dialog).toContainText('不能比较省不省');
  await expect(dialog.getByRole('row', { name: /^现在/ })).toContainText('（模拟，没有花钱）');
  await dialog.getByRole('button', { name: '先不改' }).click();
  await expect(box(page)).toContainText('这个镜头自己一段');
});
