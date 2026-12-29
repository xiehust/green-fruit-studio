import { expect, type Page, test } from '@playwright/test';
import { bar, importNew, OLD, openConfirmed } from './rescript.ts';
import { answer, choose, listedShot, openReadyShot, save } from './support.ts';

/** 画布、分镜页和整集预演放在一起用：在一处做了，换到另一处看到的是新的；同时只有一处出声。 */

/** 等模拟供应商排队、生成和下载。 */
const SLOW = { timeout: 45_000 };
const card = (page: Page, number: number) =>
  page
    .getByRole('region', { name: '画布', exact: true })
    .getByRole('button', { name: new RegExp(`^镜头 ${number}\\b`) });
const steps = (page: Page) => page.getByRole('region', { name: '制作过程' });
const candidates = (page: Page) => page.getByRole('region', { name: '候选', exact: true });
const preview = (page: Page) => page.getByRole('region', { name: '整集预演' });
const step = (page: Page, name: '画布' | '分镜') =>
  page.getByRole('navigation', { name: '这一集的步骤' }).getByRole('link', { name }).click();

test('在画布上补齐、改台词，展开的制作过程跟着变；到分镜页选用、挪镜头，回到画布也是新的', async ({
  page,
}) => {
  test.slow();
  const story = await openReadyShot(page, { name: '来回看', text: '你来了。' });
  await story.addShot({ action: '第二个动作' });
  await page.goto(`/episodes/${story.episodeId}?shot=${story.shotId}`);
  await expect(steps(page)).toContainText('还没有配音');

  // 补齐：先做配音，再做视频。制作过程一直开着，不用刷新。
  for (const [action, done] of [
    [/^补齐整集/, /播放：你来了。/],
    [/^配音好了，接着生成视频/, '播放候选 1'],
  ] as const) {
    // 右边的“下一步”和下面那一排都有，做的是同一件事。
    await page.getByRole('button', { name: action }).last().click();
    const dialog = page.getByRole('dialog', { name: '补齐整集' });
    await dialog.locator('.batch-total').getByRole('button').click();
    await expect(dialog.getByRole('status')).toContainText('任务');
    await dialog.getByRole('button', { name: '关闭' }).first().click();
    await expect(steps(page).getByRole('button', { name: done })).toBeVisible(SLOW);
  }

  await page.getByLabel('台词原文').fill('你终于来了。');
  await save(page);
  await expect(steps(page)).toContainText('你终于来了。');
  await expect(steps(page).getByRole('region', { name: '配音' })).toContainText('可能过期');
  await expect(card(page, 1)).toContainText('可能过期', SLOW);

  await step(page, '分镜');
  await listedShot(page, 1).click();
  await expect(page.getByLabel('台词原文')).toHaveValue('你终于来了。');
  await expect(candidates(page)).toContainText('可能过期');
  await candidates(page)
    .getByRole('button', { name: /^选用候选 1/ })
    .click();
  await expect(candidates(page)).toContainText('用的是候选 1');
  await page
    .getByRole('navigation', { name: '这一集的镜头' })
    .getByRole('button', { name: '镜头 1的更多操作' })
    .click();
  await page.getByRole('menuitem', { name: '下移镜头 1' }).click();

  await step(page, '画布');
  const order = () =>
    page
      .locator('.canvas-shot-name')
      .evaluateAll((all) => all.map((one) => /\d+/.exec(one.textContent)?.[0]).join());
  await expect.poll(order).toBe('2,1');
  await card(page, 1).click();
  await expect(steps(page).getByRole('button', { name: '取消选用候选 1' })).toBeVisible();
  // 在画布上取消选用，回到分镜页也是新的。
  await steps(page).getByRole('button', { name: '取消选用候选 1' }).click();
  await expect(steps(page).getByRole('button', { name: '选用候选 1', exact: true })).toBeVisible();
  await page.getByRole('link', { name: '去分镜页打开这个镜头' }).click();
  await expect(candidates(page).getByRole('button', { name: /^选用候选 1/ })).toBeVisible();
});

test('用顶栏在画布和分镜之间来回，一直是同一个镜头；写到一半的先问', async ({ page }) => {
  const story = await openReadyShot(page, { name: '来回带着镜头' });
  await story.addShot({ action: '第二个动作' });
  await story.addShot({ action: '第三个动作' });
  const selected = page.locator('.canvas-shot[aria-pressed="true"]');
  await page.goto(`/episodes/${story.episodeId}`);
  await card(page, 3).click();
  await expect(selected).toHaveAccessibleName(/^镜头 3\b/);
  await step(page, '分镜');
  await expect(listedShot(page, 3)).toHaveAttribute('aria-current', 'page');
  await listedShot(page, 2).click();
  await expect(page.getByLabel('动作', { exact: true })).toHaveValue('第二个动作');
  await page.getByLabel('动作', { exact: true }).fill('写到一半');
  await step(page, '画布');
  await answer(page, '有未保存的修改', '留在这里');
  await expect(page.getByLabel('动作', { exact: true })).toHaveValue('写到一半');
  await save(page);
  await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
  await step(page, '画布');
  await expect(selected).toHaveAccessibleName(/^镜头 2\b/);
  await expect(page.getByLabel('动作', { exact: true })).toHaveValue('写到一半');
});

test('在画布的任务里处理完，展开的制作过程马上跟着变', async ({ page }) => {
  test.slow();
  const story = await openReadyShot(page, { name: '任务里处理' });
  const { segment } = await (await page.request.get(`/api/shots/${story.shotId}`)).json();
  const { quote } = await (await page.request.get(`/api/segments/${segment.id}/preview`)).json();
  await story.create(`/api/segments/${segment.id}/videos`, {
    fingerprint: quote.fingerprint,
    scenario: 'check_fails',
  });
  await page.goto(`/episodes/${story.episodeId}?shot=${story.shotId}`);
  await page.getByRole('button', { name: /^任务/ }).click();
  const tasks = page.getByRole('region', { name: '任务', exact: true });
  await expect(steps(page)).toContainText('生成视频');
  await tasks.getByRole('button', { name: '确认能用，照常完成' }).click(SLOW);
  await answer(page, '内容是好的？', '能用，照常完成');
  await expect(steps(page).getByRole('button', { name: '播放候选 1' })).toBeVisible();
  await expect(card(page, 1)).toContainText('1 个候选，待选用');
});

test('画布上同时只有一处出声：候选、下面的预演和全屏互相让；正在放哪个和选中哪个各处一致', async ({
  page,
}) => {
  test.slow();
  const story = await openReadyShot(page, { name: '只有一处出声', durationMs: 15_000 });
  await story.addCandidates(1);
  await story.addShot({ action: '第二个动作', durationMs: 15_000 });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/episodes/${story.episodeId}?shot=${story.shotId}`);
  const drawer = preview(page);
  const play = drawer.getByRole('button', { name: '播放', exact: true });
  const pause = drawer.getByRole('button', { name: '暂停', exact: true });
  await steps(page).getByRole('button', { name: '播放候选 1' }).click();
  await expect(steps(page).getByRole('button', { name: '停下候选 1' })).toBeVisible();
  await play.click();
  await expect(pause).toBeVisible();
  await expect(steps(page).getByRole('button', { name: '播放候选 1' })).toBeVisible();
  await expect(card(page, 1)).toContainText('正在放');

  await steps(page).getByRole('button', { name: '播放候选 1' }).click();
  await expect(play).toBeVisible();
  await expect(steps(page).getByRole('button', { name: '停下候选 1' })).toBeVisible();
  await expect(card(page, 1)).not.toContainText('正在放');

  // 全屏打开时，画布上的都停下；全屏里换了镜头，画布选中的不变。
  await page.getByRole('banner').getByRole('button', { name: '整集预演' }).click();
  const full = page.getByRole('dialog', { name: '整集预演' });
  await expect(full.getByRole('button', { name: '暂停' })).toBeFocused();
  await expect(page.locator('.canvas-candidate video')).toHaveCount(0);
  await expect(page.locator('.preview-drawer .preview-play')).toHaveAttribute('aria-label', '播放');
  await page.keyboard.press('ArrowRight');
  await expect(full).toContainText('镜头 2');
  await page.keyboard.press('Escape');
  await expect(full).toBeHidden();
  await expect(page.getByText('正在放')).toHaveCount(0);
  await expect(page.locator('.canvas-shot[aria-pressed="true"]')).toHaveAccessibleName(/^镜头 1\b/);
});

test('画布和分镜页都能去换剧本；换好之后两边都是新的', async ({ page }) => {
  const { episode } = await openConfirmed(page, '两边换剧本');
  await page.goto(`/episodes/${episode.id}`);
  await page.getByRole('link', { name: '换剧本', exact: true }).click();
  // 直接打开导入的框，不用到了那一页再点一次。
  await importNew(page, OLD.replace('不进去躲一躲雨', '不进去躲一躲'));
  await page.getByRole('button', { name: '只改了字的都照新的改（1）' }).click();
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  await page.getByRole('button', { name: '全部改好' }).click();
  await expect(page.getByRole('button', { name: '撤销这一次' })).toBeVisible();
  // 换上的那份不再列在可以换的里面，原来的列了出来，不用刷新。
  const link = page.locator('.rescript-others a');
  await expect(link).toHaveCount(1);
  const before = await link.getAttribute('href');
  await page.reload();
  await expect(link).toHaveAttribute('href', before ?? '');

  await step(page, '画布');
  await expect(card(page, 1)).toBeVisible();
  await step(page, '分镜');
  await listedShot(page, 1).click();
  await expect(page.getByLabel('台词原文').first()).toHaveValue('你怎么还站在这里，不进去躲一躲？');
  await choose(page.getByRole('button', { name: '这一集的更多操作' }), '换剧本');
  // 换过的先看记录，不挡住。
  await expect(page.getByRole('button', { name: '撤销这一次' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
