import { expect, type Page, test } from '@playwright/test';
import {
  answer,
  choose,
  listedShot,
  openReadyShot,
  openStep,
  openTab,
  save,
  stayBehind,
} from './support.ts';

const SLOW = { timeout: 30_000 };
const candidate = (page: Page, number: number) =>
  page.getByRole('article', { name: `候选 ${number}`, exact: true });
async function generate(page: Page, count: number) {
  await openTab(page, '生成');
  await page.getByRole('button', { name: /^生成视频，/ }).click();
  await expect(candidate(page, count)).toBeVisible(SLOW);
  await openTab(page, '画面和台词');
}

test('确认改动不影响后不再提示，再改又提示；取消选用后候选还在', async ({ page }) => {
  test.slow();
  await openReadyShot(page, { name: '继续用' });
  await generate(page, 1);
  await page.getByRole('button', { name: '选用候选 1' }).click();
  await page.getByLabel('动作').fill('放下伞');
  await save(page);
  const first = candidate(page, 1);
  await expect(first).toContainText('可能过期：动作改了');
  await first.getByRole('button', { name: '没影响，继续用' }).click();
  await expect(first).toContainText('生成后改动过（动作改了），admin 确认不影响');
  await expect(first).not.toContainText('可能过期');
  await page.getByRole('radio', { name: '特写', exact: true }).check();
  await save(page);
  // 只说确认之后又改了什么，不把看过的再说一遍。
  await expect(first).toContainText('可能过期：admin 上次确认不影响之后，又改了：景别改了');
  await expect(first).not.toContainText('又改了：景别改了；动作改了');

  await page.getByRole('button', { name: '不指定景别' }).click();
  await page.getByLabel('动作').fill('抬起伞沿');
  await save(page);
  await expect(first.locator('.badge')).toHaveText(['已选用']);
  await first.getByRole('button', { name: '取消选用' }).click();
  await expect(first.locator('.badge')).toHaveCount(0);
  await expect(first.locator('video')).toBeVisible();
});

test('别处刚换过选用时不会覆盖，提示先看最新的', async ({ page, context }) => {
  test.slow();
  await stayBehind(page);
  await openReadyShot(page, { name: '选用冲突' });
  await generate(page, 1);
  await generate(page, 2);
  // 视频刚做好，这一页可能还会自己再读一次。读到了别处的选用再点，就是看过才换的，不算冲突，所以先不让它读到。
  const reading = Promise.withResolvers<void>();
  await page.route('**/api/**', async (route) => {
    if (route.request().method() === 'GET') await reading.promise;
    await route.continue();
  });
  const selecting = page.waitForResponse('**/api/segments/*/selection');
  const other = await context.newPage();
  await other.goto(page.url());
  await other.getByRole('button', { name: '选用候选 2' }).click();
  await expect(candidate(other, 2)).toContainText('已选用');
  await expect(candidate(page, 2)).not.toContainText('已选用');
  await page.getByRole('button', { name: '选用候选 1' }).click();
  await selecting;
  reading.resolve();
  await expect(page.getByRole('alert')).toContainText('选用的候选刚被改过，没有更换');
  await expect(candidate(page, 2)).toContainText('已选用');
});

test('配音能选回更早的一次；台词改了可以确认继续用', async ({ page }) => {
  test.slow();
  await openReadyShot(page, { name: '配音候选' });
  await page.getByRole('button', { name: '加一句台词' }).click();
  await page.getByLabel('台词原文').fill('你来了。');
  await save(page);
  const speech = page.getByRole('region', { name: '配音', exact: true });
  const take = (number: number) =>
    speech.getByRole('article', { name: new RegExp(`^配音候选 ${number}：`) });
  await speech.getByRole('button', { name: /^生成 1 句/ }).click();
  await expect(take(1)).toContainText('自动用最新的', SLOW);
  await speech.getByRole('button', { name: /^重做/ }).click();
  await expect(take(2)).toContainText('自动用最新的', SLOW);
  await speech.getByText('其他 1 个配音候选').click();
  await take(1).getByRole('button', { name: '选用配音候选 1' }).click();
  await expect(take(1)).toContainText('已选用');

  await page.getByLabel('台词原文').fill('你来了！');
  await save(page);
  await expect(take(1)).toContainText('可能过期：台词改了');
  await openTab(page, '生成');
  await page
    .getByRole('listitem')
    .filter({ hasText: '镜头 1 有 1 句台词的配音可能过期' })
    .getByRole('button', { name: '去看配音' })
    .click();
  await expect(speech).toBeFocused();
  await take(1).getByRole('button', { name: '没影响，继续用' }).click();
  await expect(take(1)).toContainText('admin 确认不影响');
  await generate(page, 1);
});

test('过期后照提示一路走到重新选用：先配音，再生成视频，再选用', async ({ page }) => {
  test.slow();
  await openReadyShot(page, { name: '照提示做' });
  await page.getByRole('button', { name: '加一句台词' }).click();
  await page.getByLabel('台词原文').fill('别走。');
  await save(page);
  const speech = page.getByRole('region', { name: '配音', exact: true });
  const take = (number: number) =>
    speech.getByRole('article', { name: new RegExp(`^配音候选 ${number}：`) });
  await speech.getByRole('button', { name: /^生成 1 句/ }).click();
  await take(1).getByText('自动用最新的').waitFor(SLOW);
  // 选用过一次，之后重做的不会自动换上。
  await speech.getByRole('button', { name: /^重做/ }).click();
  await take(2).getByText('自动用最新的').waitFor(SLOW);
  await take(2).getByRole('button', { name: '选用配音候选 2' }).click();
  await generate(page, 1);
  await page.getByRole('button', { name: '选用候选 1', exact: true }).click();
  const next = page.getByRole('region', { name: '下一步' });
  await expect(next).toBeHidden();

  await page.getByLabel('台词原文').fill('先别走。');
  await save(page);
  // 打开页面第一眼就能看到，不用往下找。
  await page.getByRole('button', { name: '去看怎么处理' }).click();
  await expect(next).toBeFocused();
  await expect(next).toContainText('选用的候选 1 可能过期了');
  await expect(next).toContainText('改动：台词改了');
  await expect(next.locator('[aria-current=step]')).toContainText('处理配音');
  await openTab(page, '画面和台词');
  // 过期的不再标成绿色的“自动用最新的”，重做只有一个按钮。
  await expect(take(2)).toContainText('可能过期：台词改了');
  await expect(speech.getByText('自动用最新的')).toHaveCount(0);
  await expect(speech.getByRole('button', { name: /重做|生成 / })).toHaveCount(1);
  // 视频的提示也给出两条路，“有影响”带到上面的步骤。
  const expired = candidate(page, 1);
  await expect(expired.getByRole('button', { name: '没影响，继续用' })).toBeVisible();
  // 右边滚在下面的配音那里。换到的标签短一些，也要停在步骤那里，不能停在它下面。
  await speech.getByRole('button', { name: /重做/ }).scrollIntoViewIfNeeded();
  await expired.getByRole('button', { name: '有影响，重做' }).click();
  await expect(next).toBeFocused();
  await expect(next).toBeInViewport();

  await next.getByRole('button', { name: '去处理配音' }).click();
  await expect(speech).toBeFocused();
  await take(2)
    .getByRole('button', { name: /^有影响，重做/ })
    .click();
  await expect(speech).toContainText('已经有新的配音，请选用它', SLOW);
  await expect(take(3)).toBeVisible();
  await expect(speech.getByRole('button', { name: /重做/ })).toHaveCount(0);
  await take(3).getByRole('button', { name: '选用配音候选 3' }).click();
  await expect(speech.getByText('已经有新的配音')).toBeHidden();

  await openTab(page, '生成');
  await expect(next.locator('[aria-current=step]')).toContainText('生成视频');
  await next.getByRole('button', { name: '去生成视频' }).click();
  await generate(page, 2);
  await openTab(page, '生成');
  await expect(next.locator('[aria-current=step]')).toContainText('看过候选 2，满意就选用它');
  await next.getByRole('button', { name: '去选用新的候选' }).click();
  await page.getByRole('button', { name: '选用候选 2', exact: true }).click();
  await expect(next).toBeHidden();
  await expect(candidate(page, 2).locator('.badge')).toHaveText(['已选用']);
  await expect(listedShot(page, 1)).toContainText('已选用');
});

test('改了台词，先确认视频、再确认配音：视频不会又变成可能过期；重做过程中不催着再生成', async ({
  page,
}) => {
  test.slow();
  await openReadyShot(page, { name: '确认先后' });
  await page.getByRole('button', { name: '加一句台词' }).click();
  await page.getByLabel('台词原文').fill('别走。');
  await save(page);
  const speech = page.getByRole('region', { name: '配音', exact: true });
  await speech.getByRole('button', { name: /^生成 1 句/ }).click();
  await speech.getByText('自动用最新的').waitFor(SLOW);
  await generate(page, 1);
  await page.getByRole('button', { name: '选用候选 1', exact: true }).click();
  await page.getByLabel('台词原文').fill('先别走。');
  await save(page);

  const next = page.getByRole('region', { name: '下一步' });
  const first = candidate(page, 1);
  await first.getByRole('button', { name: '没影响，继续用' }).click();
  await expect(next).toBeHidden();
  await expect(speech).toContainText('现在的视频不受影响');
  await speech.getByRole('button', { name: '没影响，继续用' }).click();
  await expect(speech).toContainText('admin 确认不影响');
  await expect(speech).not.toContainText('可能过期');
  await expect(first).toContainText('admin 确认不影响');
  await expect(first).not.toContainText('可能过期');
  await expect(next).toBeHidden();

  // 换个改动，正在生成时，引导里不再有“去生成视频”。
  await page.getByLabel('动作').fill('放下伞');
  await save(page);
  await openTab(page, '生成');
  const step = next.locator('[aria-current=step]');
  await expect(step).toContainText('生成视频');
  await choose(
    page.getByRole('region', { name: '生成视频' }).getByLabel('模拟哪种情况'),
    '排队很久',
  );
  await page.getByRole('button', { name: /^生成视频，/ }).click();
  await expect(step).toContainText('正在生成');
  await expect(step.getByRole('button')).toHaveCount(0);
  await expect(page.getByText('再点会另外生成一个，费用另算')).toBeVisible();
});

test('过期后的引导：没有预算时直接去填；有新候选、还有一次状态不明时，不说它已完成', async ({
  page,
}) => {
  test.slow();
  const { workId } = await openReadyShot(page, { name: '引导写对' });
  const shotPage = page.url();
  const setBudget = async (yuan: string) => {
    await page.goto(`/works/${workId}`);
    await page.getByLabel(/预算上限/).fill(yuan);
    await save(page);
    await expect(page.getByRole('status')).toHaveText('已保存');
    await page.goto(shotPage);
    await openTab(page, '生成');
  };
  await generate(page, 1);
  await page.getByRole('button', { name: '选用候选 1', exact: true }).click();
  await page.getByLabel('动作').fill('放下伞');
  await save(page);
  const next = page.getByRole('region', { name: '下一步' });
  const step = next.locator('[aria-current=step]');
  await openTab(page, '生成');
  await expect(step).toContainText('按现在的内容再生成一个候选');

  // 模拟的不收费，没有预算也照样能做；换成收费的才要。
  await setBudget('');
  await expect(step).toContainText('按现在的内容再生成一个候选');
  const making = page.getByRole('region', { name: '生成视频' });
  await expect(making.getByRole('region', { name: '设置预算上限' })).toHaveCount(0);
  await expect(making.getByRole('button', { name: /^生成视频，/ })).toBeEnabled();
  const usual = (await making.getByLabel('视频模型').textContent()) ?? '';
  await choose(making.getByLabel('视频模型'), 'MAGI-2');
  await answer(page, '还没有设置预算上限，设好之后才能生成', '用 MAGI-2');
  await expect(step).toContainText('还没有设置预算上限，在“生成视频”那里填好就能生成');
  await step.getByRole('button', { name: '去生成视频' }).click();
  const field = making.getByRole('region', { name: '设置预算上限' });
  await expect(field).toContainText('MAGI-2 是收费的');
  await expect(field.getByLabel('预算上限（元）')).toBeInViewport();
  // 不是金额的不收，写明怎么填；回车也能保存。
  await field.getByLabel('预算上限（元）').fill('三百');
  await field.getByRole('button', { name: '保存预算上限' }).click();
  await expect(field.getByRole('alert')).toContainText('请填写金额，最多两位小数');
  await field.getByLabel('预算上限（元）').fill('300');
  await field.getByLabel('预算上限（元）').press('Enter');
  await expect(field).toHaveCount(0);
  await expect(step).toContainText('按现在的内容再生成一个候选');
  await choose(making.getByLabel('视频模型'), usual);

  const scenario = page.getByRole('region', { name: '生成视频' }).getByLabel('模拟哪种情况');
  await choose(scenario, '提交超时，但其实已经收到');
  await page.getByRole('button', { name: /^生成视频，/ }).click();
  await expect(step).toContainText('处理上一次生成', SLOW);
  await choose(scenario, '成功');
  await generate(page, 2);
  await openTab(page, '生成');
  await expect(step).toContainText('看过候选 2，满意就选用它');
  await expect(next.getByRole('listitem').filter({ hasText: '已完成' })).toHaveText(/^生成视频/);
  await expect(next).toContainText('还有一次生成没有处理，它可能已经花了钱');
  await next.getByRole('button', { name: '去处理那一次生成' }).click();
  await expect(page.locator('article.job:focus')).toContainText('状态不明');
});

test('等你处理的任务，直接到那一个；没有预算时不催着去填；改了没定稿时说明', async ({ page }) => {
  test.slow();
  const { workId } = await openReadyShot(page, { name: '早点提醒', budgetYuan: '10' });
  const video = page.getByRole('region', { name: '生成视频' });
  await openTab(page, '生成');
  await choose(video.getByLabel('模拟哪种情况'), '提交超时，但其实已经收到');
  await video.getByRole('button', { name: /^生成视频，/ }).click();
  await openTab(page, '记录');
  const records = page.getByRole('region', { name: '这个镜头的生成记录' });
  await expect(records.locator('.badge')).toHaveText('状态不明', SLOW);
  await openTab(page, '画面和台词');
  await expect(listedShot(page, 1)).toContainText('有任务等你处理');
  await page.getByRole('button', { name: '去处理', exact: true }).click();
  const job = records.getByRole('article', { name: '视频' });
  await expect(job).toBeFocused();
  await expect(job).toBeInViewport();
  await expect(job.getByRole('button', { name: '按编号接着查' })).toBeVisible();

  await page.goto(`/works/${workId}`);
  await page.getByLabel(/预算上限/).fill('');
  await save(page);
  await expect(page.getByText('没有设置预算上限。用自己的机器和模拟的不收费')).toBeVisible();
  await page.getByRole('link', { name: '集和镜头' }).click();
  await page.getByRole('link', { name: '第 1 集 · 重逢' }).click();
  await openStep(page, '分镜');
  // 先等它打开镜头：填到一半时换页，会先问要不要保存。
  await expect(page).toHaveURL(/\/shots\/[^/]+$/);
  await expect(page.getByRole('region', { name: '设置预算上限' })).toHaveCount(0);

  await openStep(page, '设定');
  await page.getByRole('link', { name: '旧站台' }).click();
  await page.getByLabel('描述').fill('着火了');
  await save(page);
  await expect(page.getByText('镜头仍用原来的定稿（第 1 版），重新定稿后')).toBeVisible();
});
