/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { setStep } from './sand-ai.ts';
import {
  answer,
  changeAnswer,
  choose,
  clickPaid,
  dropNextRequest,
  fillBudget,
  listedShot,
  loseNextResponse,
  openReadyShot,
  signIn,
  stayBehind,
} from './support.ts';

/** 等模拟供应商排队、生成和下载。 */
const SLOW = { timeout: 45_000 };
const dialog = (page: Page, name = '补齐整集') => page.getByRole('dialog', { name });
const total = (page: Page) => dialog(page).locator('.batch-total');
const pay = (page: Page) => total(page).getByRole('button');
const BATCHES = '**/api/batches';

/** 一集里四个镜头：两个能直接出视频，一个缺配音，一个什么都没填。停在集的页面，打开报价框。 */
async function openBatch(page: Page, name: string, budgetYuan = '300') {
  const story = await openReadyShot(page, { name, budgetYuan });
  await story.addShot({ action: '转身' });
  await story.addShot({ action: '回头', text: '这么晚，还有车吗？' });
  await story.addShot({ action: '' });
  await page.goto(`/episodes/${story.episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  await expect(pay(page)).toHaveText('做 1 句配音、2 个视频，预计 5.01 元（模拟，没有花钱）');
  return story;
}

test('看报价、改做法、勾掉一段、提交，看到进度，配音好了再出视频', async ({ page }) => {
  test.slow();
  await openBatch(page, '批量');
  const list = dialog(page).getByRole('region', { name: /第 1 场/ });
  await expect(list.getByRole('listitem').nth(2)).toContainText(
    '配 1 句台词。配音好了之后再出视频，到时要另外确认',
  );
  await expect(dialog(page).getByRole('region', { name: '现在不能做的' })).toContainText(
    '镜头 4 的动作和台词都是空的，请至少写一样 去处理',
  );
  await dialog(page).getByText('3 个', { exact: true }).click();
  await expect(pay(page)).toContainText('6 个视频，预计 15.01 元');
  await expect(total(page)).toContainText('提交之后预算还剩 284.99 元');
  await dialog(page).getByRole('checkbox', { name: '镜头 2' }).uncheck();
  await expect(pay(page)).toContainText('1 句配音、3 个视频，预计 7.51 元');
  await choose(dialog(page).getByLabel('视频模型'), '模拟 MAGI-2');
  await expect(pay(page)).toContainText('预计 4.51 元');
  await choose(dialog(page).getByLabel('视频模型'), '按每段现在选的');
  await dialog(page).getByText('1 个', { exact: true }).click();
  await expect(pay(page)).toContainText('1 句配音、1 个视频，预计 2.51 元');
  await clickPaid(pay(page));
  await expect(dialog(page).getByRole('status')).toContainText('2 个任务');
  await expect(dialog(page).getByRole('status')).toContainText('2 个做好了', SLOW);

  await dialog(page).getByRole('button', { name: '再看还能做什么' }).click();
  await expect(pay(page)).toHaveText('做 1 个视频，预计 2.50 元（模拟，没有花钱）');
  await dialog(page).getByRole('button', { name: '关闭' }).click();
  // 关掉之后再打开，重新选，不记着上次勾掉的。
  await page.getByRole('button', { name: '补齐整集' }).click();
  await expect(pay(page)).toContainText('2 个视频，预计 5.00 元');
  await dialog(page).getByRole('button', { name: '关闭' }).click();
  await expect(listedShot(page, 1)).toContainText('待选用');
});

test('可能过期的也再做一个：第一步勾了，第二步还勾着，说好再出的视频真的在里面', async ({
  page,
}) => {
  test.slow();
  const story = await openReadyShot(page, { name: '过期的也再做', text: '等一下。' });
  await page.goto(`/episodes/${story.episodeId}/shots`);
  const open = () => page.getByRole('button', { name: '补齐整集' }).click();
  const close = () => dialog(page).getByRole('button', { name: '关闭' }).click();
  const send = async (text: string) => {
    await open();
    await expect(pay(page)).toContainText(text);
    await clickPaid(pay(page));
    await expect(dialog(page).getByRole('status')).toContainText('1 个做好了', SLOW);
    await close();
  };
  await send('做 1 句配音');
  await send('做 1 个视频');
  const { version, lines } = await (await page.request.get(`/api/shots/${story.shotId}`)).json();
  await story.change(`/api/shots/${story.shotId}`, version, {
    lines: [{ ...lines[0], text: '再等一下。' }],
  });
  await open();
  await dialog(page)
    .getByRole('checkbox', { name: /可能过期的/ })
    .check();
  await expect(total(page)).toContainText('出这 1 段的视频');
  await clickPaid(pay(page));
  await expect(dialog(page).getByRole('status')).toContainText('1 个做好了', SLOW);
  await close();
  await open();
  await expect(dialog(page).getByRole('checkbox', { name: /可能过期的/ })).toBeChecked();
  await expect(pay(page)).toHaveText('做 1 个视频，预计 2.50 元（模拟，没有花钱）');
});

test('没收到回答时先弄清那一份，关掉再打开也记得；不会多交一份', async ({ page }) => {
  await openBatch(page, '批量断网');
  const notice = dialog(page).getByRole('region', { name: '弄清上次的提交' });
  await dropNextRequest(page, BATCHES);
  await clickPaid(pay(page));
  await expect(notice).toContainText('1 句配音、2 个视频，5.01 元（模拟，没有花钱）');
  await expect(notice).toBeInViewport();
  await expect(pay(page)).toBeDisabled();
  await dialog(page).getByRole('button', { name: '关闭' }).click();
  await page.getByRole('button', { name: '补齐整集' }).click();
  await expect(notice).toBeVisible();
  await expect(pay(page)).toBeDisabled();
  await clickPaid(notice.getByRole('button', { name: /再试上次那一份/ }));
  await expect(dialog(page).getByRole('status')).toContainText('3 个任务');
});

test('其实已经提交成功、只是没收到回答：马上认出来，不用再交', async ({ page }) => {
  await openBatch(page, '批量丢回答');
  await loseNextResponse(page, BATCHES, 'POST');
  await clickPaid(pay(page));
  await expect(dialog(page)).toContainText('上次已经提交成功');
  await expect(dialog(page)).toContainText('3 个任务');
});

test('连点两下只交一份；别处交过之后旧的报价不能再用', async ({ page, context }) => {
  await stayBehind(page);
  const { episodeId } = await openBatch(page, '批量连点');
  const other = await context.newPage();
  await other.goto(`/episodes/${episodeId}/shots`);
  await other.getByRole('button', { name: '补齐整集' }).click();
  await expect(pay(other)).toContainText('5.01 元');
  await pay(page).dblclick();
  await expect(dialog(page).getByRole('status')).toContainText('3 个任务');
  await clickPaid(pay(other));
  await expect(dialog(other).getByRole('alert')).toContainText('没有提交');
  await expect(dialog(other).getByRole('alert')).toBeInViewport();
});

test('还没有预算时，不收费的直接能提交；有收费的在框里当场填好；别人正好设好的不动；不能改预算的照旧说明', async ({
  page,
  browser,
}) => {
  await stayBehind(page);
  test.slow();
  const story = await openBatch(page, '当场填预算');
  const readWork = async () => (await page.request.get(`/api/works/${story.workId}`)).json();
  const setLimit = async (budgetLimitCents: number | null) => {
    const { version } = await readWork();
    const change = { version, saveId: crypto.randomUUID(), budgetLimitCents };
    await story.send('patch', `/api/works/${story.workId}`, change);
  };
  /** 打开报价框，统一换成收费的模型，只出视频。 */
  const openPaid = async (on: Page) => {
    await on.getByRole('button', { name: '补齐整集' }).click();
    // 全是模拟的，没有预算也能提交，不催着去填。
    await expect(pay(on)).toBeEnabled();
    await expect(dialog(on)).not.toContainText('预算');
    await dialog(on).getByRole('checkbox', { name: '还没有的配音' }).uncheck();
    await choose(dialog(on).getByLabel('视频模型'), 'MAGI-2');
    await expect(pay(on)).toHaveText('花 3.00 元 做 2 个视频');
    await expect(pay(on)).toBeDisabled();
    await expect(dialog(on)).toContainText('镜头 1、2 的视频（MAGI-2）是收费的');
  };
  await setLimit(null);
  await page.reload();
  await openPaid(page);
  await checkAccessibility('dark')(page, '当场填预算', { popup: true });
  await fillBudget(dialog(page), '20.5');
  // 做好了的通知不压住付费按钮。
  const toast = page.getByText('预算上限设好了：20.50 元');
  await expect(toast).toBeVisible();
  const [notice, button] = [await toast.boundingBox(), await pay(page).boundingBox()];
  expect((notice?.x ?? 0) + (notice?.width ?? 0)).toBeLessThan(button?.x ?? 0);
  await expect(total(page)).toContainText('提交之后预算还剩 17.50 元');
  await expect(pay(page)).toBeEnabled();
  expect((await readWork()).budgetLimitCents).toBe(2050);

  await setLimit(null);
  await page.reload();
  await openPaid(page);
  await setLimit(5000);
  await fillBudget(dialog(page), '1');
  await expect(page.getByText('别人刚设好了预算上限：50 元，没有改动它')).toBeVisible();
  await expect(pay(page)).toBeEnabled();
  expect((await readWork()).budgetLimitCents).toBe(5000);

  await setLimit(null);
  const username = `budget-${crypto.randomUUID().slice(0, 8)}`;
  const password = 'budget pass phrase';
  const created = await page.request.post('/api/members', {
    headers: { origin: new URL(page.url()).origin },
    data: { username, password },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const member = await context.newPage();
  await signIn(member, username, password);
  await member.goto(page.url());
  await openPaid(member);
  await expect(dialog(member).getByRole('link', { name: '去作品设置里填写' })).toBeVisible();
  await expect(dialog(member).getByLabel('预算上限（元）')).toHaveCount(0);
  await context.close();
});

test('不能选的模型写在选项下面，占满一行，不把列表往下推', async ({ page }) => {
  const problem =
    '还不能用 MAGI-2：没有密钥。请管理员在“模型”页添加供应商“Sand.ai（视频生成）”并填写密钥';
  await changeAnswer(page, '**/api/video-models', (models: { id: string; simulated: boolean }[]) =>
    models.map((model) =>
      model.simulated ? model : { ...model, available: model.id !== 'magi-2', problem },
    ),
  );
  await openBatch(page, '不能选的模型');
  const reason = dialog(page).getByRole('listitem').filter({ hasText: '还不能用 MAGI-2' });
  const [line, choices] = [
    await reason.boundingBox(),
    await dialog(page).locator('.batch-choices').boundingBox(),
  ];
  expect(line?.width).toBe(choices?.width);
  // 最多两行。
  expect(line?.height).toBeLessThan(48);
});

test('预算不够时写明差多少，不能提交；少做一些就可以', async ({ page }) => {
  await openBatch(page, '批量超预算', '5');
  await expect(total(page)).toContainText('超过预算，还差 0.01 元');
  await expect(pay(page)).toBeDisabled();
  await dialog(page).getByRole('checkbox', { name: '还没有的配音' }).uncheck();
  await expect(total(page)).toContainText('提交之后预算还剩 0.00 元');
  await expect(pay(page)).toBeEnabled();
});

for (const color of THEMES) {
  test(`报价框的${color === 'dark' ? '深色' : '浅色'}通过无障碍检查，只用键盘也能提交`, async ({
    page,
  }) => {
    await page.addInitScript((theme) => localStorage.setItem('theme', theme), color);
    await openBatch(page, `批量${color}`);
    await checkAccessibility(color)(page, '报价框', { popup: true });
    for (let step = 0; step < 40; step += 1) {
      await page.keyboard.press('Tab');
      if (await pay(page).evaluate((element) => element === document.activeElement)) break;
    }
    await expect(pay(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog(page).getByRole('status')).toContainText('3 个任务');
    await checkAccessibility(color)(page, '提交之后', { popup: true });
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(page.getByRole('button', { name: '补齐整集' })).toBeFocused();
  });
}

test('真的花钱的：橙色按钮写明金额，第一次用先问；配音是提示音时一起问；能取消还没交的', async ({
  page,
}) => {
  test.slow();
  const action = '抬起伞沿，一次很多个';
  await setStep(action, 'running');
  const story = await openReadyShot(page, { name: '批量真实', action });
  await story.addShot({ text: '你来了。' });
  await page.goto(`/episodes/${story.episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  await choose(dialog(page).getByLabel('视频模型'), 'MAGI-2');
  await dialog(page).getByRole('checkbox', { name: '还没有的配音' }).uncheck();
  await expect(pay(page)).toHaveText('花 1.50 元 做 1 个视频');
  await expect(pay(page)).toHaveClass(/paid/);
  await expect(total(page)).toContainText('交上去之后不能取消');
  await choose(dialog(page).getByLabel('生成方式'), '实时');
  await expect(pay(page)).toHaveText('花 2.50 元 做 1 个视频');
  await choose(dialog(page).getByLabel('生成方式'), '批量');
  await clickPaid(pay(page));
  await answer(page, 'MAGI-2 会真的花钱，要用它吗？', '取消');
  await expect(pay(page)).toBeEnabled();
  await clickPaid(pay(page));
  await answer(page, '真实花费的上限', '花 1.50 元 生成');
  await expect(dialog(page).getByRole('status')).toContainText('1 个任务');
  await expect(dialog(page).getByRole('status')).toContainText('1 个已经提交', SLOW);
  await dialog(page).getByRole('button', { name: '再看还能做什么' }).click();
  await expect(dialog(page).getByRole('region', { name: '现在不能做的' })).toContainText(
    '正在生成视频',
  );
  await setStep(action, 'finished');
});
