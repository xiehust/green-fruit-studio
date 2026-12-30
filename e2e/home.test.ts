/// <reference lib="dom" />
import type { Home } from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { SAND_AI_KEY, setStep } from './sand-ai.ts';
import { confirmButton, FISH, heading, source } from './script.ts';
import { HOME, inStudio } from './studios.ts';
import {
  answer,
  choose,
  clickPaid,
  createWork,
  openFromMenu,
  openReadyShot,
  openTab,
  save,
  signInWithPassword,
  workCard,
} from './support.ts';

// 都在同一个空的 studio 里，一条接着一条，像主人从头用起。
test.describe.configure({ mode: 'serial' });
test.use(inStudio(HOME));

const SLOW = { timeout: 30_000 };
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
/** 镜头页的记录，没打开那个标签时也找得到。 */
const recordsOf = (page: Page) =>
  page.getByRole('region', { name: '这个镜头的生成记录', includeHidden: true });
const importDialog = (page: Page) => page.getByRole('dialog', { name: '导入剧本' });
const videos = (page: Page) => region(page, '生成视频');
const generate = async (page: Page, count: number) => {
  await openTab(page, '生成');
  await videos(page)
    .getByRole('button', { name: /^生成视频，/ })
    .click();
  await expect(page.getByRole('article', { name: `候选 ${count}`, exact: true })).toBeVisible(SLOW);
};
const openHome = async (page: Page) => {
  await page.getByRole('link', { name: '作品', exact: true }).click();
  await expect(page.getByRole('heading', { name: '作品', exact: true })).toBeVisible();
};
/** 像从桌面拖进来一样，松开一个文件。 */
async function drop(page: Page, name: string, text = '第 1 集 重逢') {
  const files = await page.evaluateHandle(
    (file) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([file.text], file.name));
      return transfer;
    },
    { name, text },
  );
  const target = page.getByRole('main');
  await target.dispatchEvent('dragenter', { dataTransfer: files });
  await expect(page.getByText('松开就导入')).toBeVisible();
  await target.dispatchEvent('drop', { dataTransfer: files });
  await expect(page.getByText('松开就导入')).toBeHidden();
}

test('第一次用：突出导入剧本，也能用示例剧本，或者新建空白作品', async ({ page }) => {
  await signInWithPassword(page);
  const start = region(page, '导入剧本');
  await expect(start).toContainText('从一份写好的剧本开始');
  for (const theme of THEMES) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.reload();
    await expect(start).toBeVisible();
    await checkAccessibility(theme)(page, '第一次用');
  }
  // 示例作品是真的建在 apps/worker/test/demo.test.ts 里试的，这里只看没有做成时怎么说。
  await page.route('**/api/samples', (route) =>
    route.fulfill({
      status: 409,
      json: { error: 'not_ready', message: '示例作品正在建，等一会儿就好' },
    }),
  );
  await start.getByRole('button', { name: '建两部示例作品' }).click();
  await expect(start.getByRole('alert')).toContainText('正在建，等一会儿就好');
  await page.unroute('**/api/samples');
  await start.getByRole('button', { name: '用示例剧本试试' }).click();
  await expect(importDialog(page)).toContainText('雨夜站台.txt');
  await page.keyboard.press('Escape');
  await expect(importDialog(page)).toBeHidden();
  await drop(page, '第 1 集 重逢.txt');
  await expect(importDialog(page)).toContainText('第 1 集 重逢.txt');
  await expect(importDialog(page).getByLabel('作品名称')).toHaveValue('第 1 集 重逢');
  await page.keyboard.press('Escape');
  // 拖进来的也先检查，读不了的马上说明。
  await drop(page, '第 1 集 重逢.docx');
  await expect(importDialog(page).getByRole('alert')).toContainText('不是能读的 Word 文件');
  await page.keyboard.press('Escape');
  await start.getByRole('button', { name: '导入剧本' }).click();
  await expect(importDialog(page)).toBeVisible();
  // 有了第一部作品，关掉对话框后右上角的按钮就出现，不用重新打开首页。
  const actions = page.locator('.page-header').getByRole('button', { name: '导入剧本' });
  await expect(actions).toHaveCount(0);
  const other = await page.context().newPage();
  await other.goto('/works');
  await createWork(other, '空白的');
  await page.keyboard.press('Escape');
  await expect(workCard(page, '空白的')).toBeVisible();
  await expect(actions).toBeVisible();
  await expect(page.getByRole('link', { name: '新建空白作品' })).toBeVisible();
});

test('接着上次做：停在哪里、一下就到；做完之后跟着变', async ({ page }) => {
  test.slow();
  await signInWithPassword(page);
  await openReadyShot(page, { name: '雨夜站台' });
  const shot = page.url();
  await generate(page, 1);
  await generate(page, 2);
  await openHome(page);
  const card = region(page, '接着上次做');
  await expect(card).toContainText('雨夜站台');
  await expect(card.getByRole('heading')).toHaveText('第 1 集 · 重逢');
  await expect(card).toContainText('停在镜头 1：2 个候选等你选');
  await expect(card).toContainText('设定 都已定稿');
  await expect(card).toContainText('分镜 0 / 1');
  await expect(card).toContainText('这一集的视频和配音花了 5.00 元（模拟，没有花钱）');
  await expect(card.getByRole('link', { name: '镜头 1：2 个候选，待选用' })).toBeVisible();
  const todos = region(page, '要你处理');
  await expect(todos.getByRole('listitem')).toHaveCount(1);
  await expect(todos).toContainText('镜头 1 选一个候选');
  await expect(todos).toContainText('雨夜站台 · 第 1 集 · 2 个候选');
  await todos.getByRole('link', { name: '去选：雨夜站台，镜头 1 选一个候选' }).click();
  await expect(page).toHaveURL(shot);
  await page.getByRole('button', { name: '选用候选 2' }).click();
  await expect(page.getByRole('button', { name: '取消选用候选 2' })).toBeVisible();
  await openHome(page);
  await expect(card).toContainText('全部镜头都选好了');
  await expect(card).toContainText('分镜 1 / 1');
  await expect(todos).toContainText('现在没有要你处理的');

  await page.goto(shot);
  await page.getByLabel('动作').fill('放下伞');
  await save(page);
  await expect(page.getByRole('status')).toHaveText('已保存');
  await openHome(page);
  await expect(todos).toContainText('镜头 1 可能过期');
  await expect(todos).toContainText('第 1 集 · 动作改了');
  await card.getByRole('link', { name: '继续' }).click();
  await expect(page).toHaveURL(shot);
});

test('正在生成的会自己更新；和钱有关的排在最前，按钮直接到那一条', async ({ page }) => {
  test.slow();
  await signInWithPassword(page);
  await openReadyShot(page, { name: '天台来信' });
  await openTab(page, '生成');
  await choose(videos(page).getByLabel('模拟哪种情况'), '提交超时，但其实已经收到');
  await videos(page)
    .getByRole('button', { name: /^生成视频，/ })
    .click();
  await openHome(page);
  const active = region(page, '正在生成');
  const todos = region(page, '要你处理');
  // 不用刷新，等一会儿就从“正在生成”变到“要你处理”。
  await expect(todos.getByRole('listitem').first()).toContainText(
    '镜头 1 的视频不确定有没有扣费',
    SLOW,
  );
  await expect(todos.getByRole('listitem').first()).toContainText(
    '天台来信 · 占用 2.50 元（模拟，没有花钱）',
  );
  await expect(todos.getByRole('listitem').nth(1)).toContainText('雨夜站台');
  await expect(active).toContainText('现在没有在生成的');
  await todos.getByRole('link', { name: /^处理：天台来信/ }).click();
  await expect(page.getByRole('article', { name: '视频' })).toBeFocused();

  await openTab(page, '生成');
  await choose(videos(page).getByLabel('模拟哪种情况'), '排队很久');
  await videos(page)
    .getByRole('button', { name: /^生成视频，/ })
    .click();
  await openHome(page);
  await expect(active.getByRole('listitem')).toContainText('镜头 1 · 视频');
  await expect(active.getByRole('listitem')).toContainText('天台来信');
});

test('没有生成成功的写明原因，按钮直接到那一条；可以收起', async ({ page }) => {
  test.slow();
  await signInWithPassword(page);
  await openReadyShot(page, { name: '七年之后' });
  await openTab(page, '生成');
  await choose(videos(page).getByLabel('模拟哪种情况'), '审核不通过');
  await videos(page)
    .getByRole('button', { name: /^生成视频，/ })
    .click();
  await openHome(page);
  const todos = region(page, '要你处理');
  const failed = todos.getByRole('listitem').filter({ hasText: '七年之后' });
  await expect(failed).toContainText('镜头 1 的视频没有生成成功', SLOW);
  await expect(failed).toContainText('内容审核不通过');
  const card = region(page, '接着上次做');
  await expect(card).toContainText('停在镜头 1：上次的视频没有生成成功，内容审核不通过');
  await expect(card.getByRole('link', { name: '镜头 1：上次没有生成成功' })).toBeVisible();
  await failed.getByRole('link', { name: /^查看：七年之后/ }).click();
  await expect(page.getByRole('article', { name: '视频' })).toBeFocused();

  await openHome(page);
  // 不确定有没有扣费的不能收起。
  await expect(todos.getByRole('button', { name: /^收起：天台来信/ })).toHaveCount(0);
  await failed.getByRole('button', { name: /^收起/ }).click();
  await expect(failed).toHaveCount(0);
  await expect(card).toContainText('上次的视频没有生成成功');
});

for (const width of [1280, 1440]) {
  test(`${width} 宽、一集 40 个镜头时，镜头条不超出卡片，编号完整，停下的镜头看得见`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await signInWithPassword(page);
    await page.route('**/api/home?*', async (route) => {
      const response = await route.fetch();
      const home: Home = await response.json();
      const [shot] = home.latest?.shots ?? [];
      const [progress] = home.latest?.progress.shots ?? [];
      if (!home.latest || !shot || !progress) throw new Error('还没有镜头');
      const numbers = Array.from({ length: 40 }, (_, index) => index + 1);
      home.latest.shots = numbers.map((number) => ({ ...shot, id: `${shot.id}${number}`, number }));
      home.latest.progress.shots = numbers.map((number) => ({
        ...progress,
        shotId: `${shot.id}${number}`,
        failure: null,
        stage: number < 30 ? 'selected' : 'to_select',
      }));
      await route.fulfill({ response, json: home });
    });
    await page.reload();
    const card = region(page, '接着上次做');
    await expect(card).toContainText('停在镜头 30');
    await expect(card.getByRole('link', { name: /^镜头 30：/ })).toBeInViewport({ ratio: 1 });
    const strip = card.getByRole('list', { name: '这一集的镜头' });
    const { fits, clipped } = await strip.evaluate((list) => {
      const box = list.getBoundingClientRect();
      const panel = list.closest('section')?.getBoundingClientRect();
      const numbers = [...list.querySelectorAll('.strip-number')];
      return {
        fits: panel !== undefined && box.right <= panel.right && box.left >= panel.left,
        clipped: numbers.filter((one) => {
          const inside = one.getBoundingClientRect();
          const item = one.closest('li')?.getBoundingClientRect();
          return !item || inside.right > item.right || one.scrollWidth > one.clientWidth + 1;
        }).length,
      };
    });
    expect({ fits, clipped }).toEqual({ fits: true, clipped: 0 });
    await checkAccessibility('dark')(page, '40 个镜头');
    // 首页还在定时刷新，结束时正好读到一半的不算失败。
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
}

test('本月花费写明是模拟的；按画幅筛选、按名称排序；作品设置从菜单进', async ({ page }) => {
  await signInWithPassword(page);
  const month = region(page, '本月花费');
  await expect(month).toContainText('模拟，没有花钱');
  await expect(month).not.toContainText('真实');
  await expect(month.getByRole('definition').nth(2)).toHaveText('0.00 元');
  await expect(month).toContainText('按提交的时间算');

  await page.getByRole('link', { name: '新建空白作品' }).click();
  await expect(page.getByRole('heading', { name: '新建作品' })).toBeVisible();
  await page.getByLabel('名称').fill('横着的');
  await page.getByLabel('横屏 16:9').check();
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('heading', { name: '横着的' })).toBeVisible();
  await openHome(page);
  const works = region(page, '全部作品');
  const names = () =>
    works
      .getByRole('listitem')
      .locator('.work-name')
      .allTextContents()
      .then((all) => all.join());
  await expect.poll(names).toMatch(/^横着的,/);
  await works.getByLabel('竖屏').check();
  await expect.poll(names).toBe('七年之后,天台来信,雨夜站台,空白的');
  await choose(works.getByLabel('排序'), '名称');
  await expect.poll(names).toBe('空白的,七年之后,天台来信,雨夜站台');
  await works.getByLabel('横屏').check();
  await expect.poll(names).toBe('横着的');
  await works.getByLabel('全部', { exact: true }).check();

  await expect(workCard(page, '雨夜站台')).toContainText('第 1 集分镜 0 / 1');
  await expect(workCard(page, '雨夜站台')).toContainText('1 件要处理');
  await openFromMenu(page, '雨夜站台', '作品设置');
  await expect(page.getByLabel('名称')).toHaveValue('雨夜站台');
});

test('点作品直接到上次停下的地方：有集就到画布，还没有剧本就去导入', async ({ page }) => {
  await signInWithPassword(page);
  await page.getByRole('link', { name: '雨夜站台', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('画布：第 1 集 · 重逢');
  await openHome(page);
  await expect(workCard(page, '空白的')).toContainText('还没有剧本');
  await page.getByRole('button', { name: '空白的', exact: true }).click();
  await expect(importDialog(page)).toBeVisible();
});

test('从首页导入剧本：点作品、要你处理和接着上次做，都到剧本页对的那一集', async ({ page }) => {
  test.slow();
  await signInWithPassword(page);
  await drop(page, '鱼摊.txt', FISH);
  const dialog = importDialog(page);
  await dialog.getByRole('button', { name: '新建作品并导入' }).click();
  await expect(dialog).toContainText('分成 2 集');
  // 先关掉，列表里马上有这部作品；点它就到第一集的原文。
  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(workCard(page, '鱼摊')).toContainText('剧本已导入，还没有拆');
  await page.getByRole('link', { name: '鱼摊', exact: true }).click();
  await expect(source(page)).toContainText('十二一斤');
  await page.getByRole('button', { name: '开始拆' }).click();
  await expect(heading(page)).toBeVisible(SLOW);
  const first = page.url();
  await page.getByRole('button', { name: /换一集剧本$/ }).click();
  await page.getByRole('menuitem', { name: /第 2 集 · 天台/ }).click();
  await page.getByRole('button', { name: '开始拆' }).click();
  await expect(heading(page)).toBeVisible(SLOW);
  const second = page.url();
  expect(second).not.toBe(first);

  await openHome(page);
  const todos = region(page, '要你处理');
  await todos.getByRole('link', { name: /^去确认：鱼摊，第 2 集 · 天台/ }).click();
  await expect(page).toHaveURL(second);
  await expect(source(page)).toContainText('你走吧。');
  await openHome(page);
  await expect(workCard(page, '鱼摊')).toContainText('拆分稿等你确认');
  await page.getByRole('link', { name: '鱼摊', exact: true }).click();
  await expect(page).toHaveURL(first);

  // 先确认第二集：它成了正在做的一集，第一集仍然等着确认。
  await page.goto(second);
  await confirmButton(page).click();
  await expect(page).toHaveURL(/\/settings$/);
  await openHome(page);
  const card = region(page, '接着上次做');
  await expect(card.getByRole('heading')).toHaveText('第 1 集 · 天台');
  await expect(card).toContainText('剧本 已经确认');
  await expect(todos.getByRole('link', { name: /^去确认：鱼摊，第 2 集/ })).toHaveCount(0);
  await todos.getByRole('link', { name: /^去确认：鱼摊，第 1 集 · 鱼摊/ }).click();
  await expect(page).toHaveURL(first);
});

test('从作品菜单导入时，把文件拖到对话框外面，仍然导入到这部作品', async ({ page }) => {
  await signInWithPassword(page);
  await page.getByRole('button', { name: '空白的：更多' }).click();
  await page.getByRole('menuitem', { name: '导入剧本' }).click();
  const dialog = importDialog(page);
  await expect(dialog.getByRole('button', { name: '导入', exact: true })).toBeDisabled();
  const files = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['陆沉：走吧。'], '补上的.txt'));
    return transfer;
  });
  await page.locator('body').dispatchEvent('drop', { dataTransfer: files });
  await expect(dialog).toContainText('补上的.txt');
  await expect(dialog.getByLabel('作品名称')).toHaveCount(0);
  await dialog.getByRole('button', { name: '导入', exact: true }).click();
  await expect(dialog).toContainText('导入好了');
  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(workCard(page, '空白的')).toContainText('剧本已导入，还没有拆');
});

test('真实的任务一直查不到、不再等、付了钱没下载下来：从首页一下就到要点的按钮', async ({
  page,
}) => {
  test.slow();
  await signInWithPassword(page);
  const { origin } = new URL(page.url());
  const added = await page.request.post('/api/providers', {
    headers: { origin },
    data: {
      requestId: crypto.randomUUID(),
      name: 'Sand.ai',
      protocol: 'sand_ai',
      auth: 'bearer',
      key: SAND_AI_KEY,
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const step = (value: 'broken' | 'finished') => setStep('撑伞等人', value);
  await step('broken');
  await openReadyShot(page, { name: '断了信号', action: '撑伞等人' });
  await openTab(page, '生成');
  await choose(videos(page).getByLabel('视频模型'), 'MAGI-2');
  await answer(page, 'MAGI-2 会真的花钱', '用 MAGI-2');
  await clickPaid(videos(page).getByRole('button', { name: /^花 1\.50 元 生成视频/ }));
  const records = recordsOf(page);
  await expect(records.locator('article')).toHaveCount(1);

  await openHome(page);
  const todos = region(page, '要你处理');
  const mine = todos.getByRole('listitem').filter({ hasText: '断了信号' });
  await expect(mine).toContainText('镜头 1 的视频一直查不到结果', { timeout: 90_000 });
  await expect(mine).toContainText('占用 1.50 元');
  await mine.getByRole('link', { name: /^处理/ }).click();
  const job = page.getByRole('article', { name: '视频' });
  await expect(job).toBeFocused();
  const stop = job.getByRole('button', { name: '按扣费记账，不再等' });
  await expect(stop).toBeInViewport();
  await stop.click();
  await answer(page, '可以回来点“接着查”', '记账，不再等');
  await expect(job).toContainText('不再等了');

  // 不再等的不算“要你处理”，从“接着上次做”回去。
  await openHome(page);
  await expect(mine).toHaveCount(0);
  const card = region(page, '接着上次做');
  await expect(card).toContainText('停在镜头 1：上次的视频：一直查不到结果');
  await expect(card).toContainText('这一集的视频和配音花了 1.50 元');
  await expect(card).not.toContainText('模拟');
  await expect(region(page, '本月花费')).toContainText('1.50 元真实花费');
  await step('finished');
  await card.getByRole('link', { name: '继续' }).click();
  await expect(job).toBeFocused();
  const resume = job.getByRole('button', { name: '接着查', exact: true });
  await expect(resume).toBeInViewport();
  await resume.click();
  await expect(page.getByRole('button', { name: '选用候选 1' })).toBeVisible(SLOW);
  // 接回来之后按实际用量重新结算，没有多记一份。
  await openHome(page);
  await expect(mine).toContainText('镜头 1 选一个候选');
  await expect(card).toContainText('这一集的视频和配音花了 1.50 元');

  await openReadyShot(page, { name: '没下载下来' });
  await openTab(page, '生成');
  await choose(videos(page).getByLabel('模拟哪种情况'), '第一次下载不下来，要手动重试');
  await videos(page)
    .getByRole('button', { name: /^生成视频，/ })
    .click();
  await openHome(page);
  const paid = todos.getByRole('listitem').filter({ hasText: '没下载下来' });
  await expect(paid).toContainText('镜头 1 的视频已经生成，没有下载好', SLOW);
  await paid.getByRole('link', { name: /^处理/ }).click();
  await expect(job).toBeFocused();
  const again = job.getByRole('button', { name: '重新下载' });
  await expect(again).toBeInViewport();
  await again.click();
  await expect(page.getByRole('button', { name: '选用候选 1' })).toBeVisible(SLOW);
});

for (const theme of THEMES) {
  test(`${theme === 'dark' ? '深色' : '浅色'}下的首页没有无障碍问题`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem('theme', value), theme);
    await signInWithPassword(page);
    await expect(region(page, '要你处理').getByRole('listitem').first()).toBeVisible();
    const check = checkAccessibility(theme);
    await check(page, '首页');
    await page.getByRole('button', { name: '雨夜站台：更多' }).click();
    await expect(page.getByRole('menuitem', { name: '作品设置' })).toBeVisible();
    await check(page, '作品菜单', { popup: true });
  });
}
