/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility } from './accessibility.ts';
import { setStep } from './sand-ai.ts';
import { answer, choose, clickPaid, openReadyShot, stayBehind } from './support.ts';

// 要让这里停在旧的内容上，才会没有存上。
test.beforeEach(({ page }) => stayBehind(page));

/** 写了还没保存就去补齐：报价框先问，没有选之前不能付钱。 */
const SLOW = { timeout: 30_000 };
const dialog = (page: Page) => page.getByRole('dialog', { name: '补齐整集' });
const pay = (page: Page) => dialog(page).locator('.batch-total').getByRole('button');
const notice = (page: Page) => dialog(page).getByRole('region', { name: '没保存的镜头' });
const save = (page: Page) => notice(page).getByRole('button', { name: '保存再报价' });
const keep = (page: Page) => notice(page).getByRole('button', { name: '不保存，按原来的报' });

/** 画布上选中镜头 1，改了时长和动作没有保存，收起右边一栏，再打开报价框。 */
async function openUnsaved(page: Page, name: string, isReal: boolean) {
  const action = `抬起伞沿，${name}`;
  await setStep(action, 'running');
  const story = await openReadyShot(page, { name, action });
  await story.addShot({ action });
  await page.goto(`/episodes/${story.episodeId}?shot=${story.shotId}`);
  await page.getByLabel('动作').fill(`${action}，改过了`);
  await page.getByLabel('时长（秒）').fill('10');
  await page.getByRole('button', { name: '收起右边一栏' }).click();
  await page.getByRole('button', { name: /^补齐整集/ }).click();
  if (isReal) await choose(dialog(page).getByLabel('视频模型'), 'MAGI-2');
  await expect(notice(page)).toContainText('镜头 1 有没保存的改动');
  const jobs = async () =>
    (await (await page.request.get(`/api/shots/${story.shotId}/jobs`)).json()).jobs;
  return { ...story, action, jobs };
}

test('真的花钱：没有选之前付不了；保存再报价，按新的内容和价格做', async ({ page }) => {
  test.slow();
  const { jobs, action } = await openUnsaved(page, '没保存就补齐', true);
  await expect(pay(page)).toHaveText('花 3.00 元 做 2 个视频');
  await expect(pay(page)).toBeDisabled();
  await expect(notice(page)).toBeInViewport();
  await checkAccessibility('dark')(page, '有没保存的改动', { popup: true });

  let submissions = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/batches')) submissions++;
  });
  // 双击也不会点到付费按钮。
  await save(page).dblclick();
  await expect(notice(page)).toContainText('镜头 1 存好了，价格是按新的内容算的');
  await expect(pay(page)).toHaveText('花 4.50 元 做 2 个视频');
  // 是自己存的，价格变了不用再点一次。
  await expect(pay(page)).toBeEnabled();
  expect(submissions).toBe(0);
  await clickPaid(pay(page));
  await answer(page, 'MAGI-2 会真的花钱', '花 4.50 元 生成');
  await expect(dialog(page)).toContainText('2 个任务', SLOW);
  const [job] = await jobs();
  expect(job.estimatedCents).toBe(300);
  await dialog(page).getByRole('button', { name: '关掉' }).click();
  await expect(page.locator('.canvas-shot').first()).toContainText(`${action}，改过了`);
});

test('选了不保存：写明按原来的做，改动还留着；勾掉那个镜头就不用问', async ({ page }) => {
  const { jobs, action } = await openUnsaved(page, '不保存就补齐', false);
  const two = '做 2 个视频，预计 5.00 元（模拟，没有花钱）';
  await expect(pay(page)).toHaveText(two);
  await expect(pay(page)).toBeDisabled();
  await dialog(page).getByRole('checkbox', { name: '镜头 1' }).uncheck();
  await expect(notice(page)).toHaveCount(0);
  await expect(pay(page)).toBeEnabled();
  await dialog(page).getByRole('checkbox', { name: '镜头 1' }).check();
  await expect(pay(page)).toHaveText(two);
  await expect(pay(page)).toBeDisabled();

  const before = await pay(page).boundingBox();
  await keep(page).dblclick();
  await expect(notice(page)).toContainText('按镜头 1 上次保存的内容做');
  await expect(pay(page)).toBeEnabled();
  expect((await pay(page).boundingBox())?.x).toBe(before?.x);
  // 关掉再打开，重新问。
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^补齐整集/ }).click();
  await expect(notice(page)).toContainText('镜头 1 有没保存的改动');
  await expect(pay(page)).toBeDisabled();
  await keep(page).click();
  await clickPaid(pay(page));
  await expect(dialog(page)).toContainText('2 个任务', SLOW);
  expect(await jobs()).toHaveLength(1);
  await dialog(page).getByRole('button', { name: '关掉' }).click();
  await page.getByRole('button', { name: '展开右边一栏' }).click();
  await expect(page.getByLabel('动作')).toHaveValue(`${action}，改过了`);
});

test('没有存上：写明原因，付费按钮一直停着；处理好了再来', async ({ page }) => {
  const { send, shotId } = await openUnsaved(page, '存不上就补齐', false);
  await send('patch', `/api/shots/${shotId}`, {
    version: 2,
    saveId: crypto.randomUUID(),
    action: '别人先改了',
  });
  await save(page).click();
  await expect(notice(page)).toContainText('镜头 1 没有存上：别人刚改过，要先选怎么处理');
  await expect(pay(page)).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '展开右边一栏' }).click();
  await page.getByRole('button', { name: '保留我的修改，继续编辑' }).click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: /^补齐整集/ }).click();
  await expect(pay(page)).toBeEnabled();
  await expect(notice(page)).toHaveCount(0);
});

test('分镜页的补齐也一样：先问，保存之后按新的价格', async ({ page }) => {
  const story = await openReadyShot(page, { name: '分镜页没保存', action: '抬起伞沿' });
  await story.addShot({ action: '转身' });
  await page.goto(`/shots/${story.shotId}`);
  await page.getByLabel('时长（秒）').fill('10');
  await page.getByRole('button', { name: '补齐整集' }).click();
  await expect(notice(page)).toContainText('镜头 1 有没保存的改动');
  await expect(pay(page)).toBeDisabled();
  await save(page).click();
  await expect(notice(page)).toContainText('镜头 1 存好了');
  await expect(pay(page)).toHaveText('做 2 个视频，预计 7.50 元（模拟，没有花钱）');
  await expect(pay(page)).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
});

test('没保存的镜头这次不会做的，不用问：正在做的，和已经有候选的', async ({ page }) => {
  test.slow();
  const action = '抬起伞沿，这次不做';
  const story = await openReadyShot(page, { name: '这次不做', action });
  await story.addShot({ action: '转身' });
  const { segment } = await (await page.request.get(`/api/shots/${story.shotId}`)).json();
  const { quote } = await (await page.request.get(`/api/segments/${segment.id}/preview`)).json();
  await story.send('post', `/api/segments/${segment.id}/videos`, {
    requestId: crypto.randomUUID(),
    fingerprint: quote.fingerprint,
    scenario: 'long_queue',
  });
  const open = async () => {
    await page.goto(`/episodes/${story.episodeId}?shot=${story.shotId}`);
    await page.getByLabel('动作').fill('写到一半');
    await page.getByRole('button', { name: /^补齐整集/ }).click();
    await expect(pay(page)).toHaveText('做 1 个视频，预计 2.50 元（模拟，没有花钱）');
    await expect(pay(page)).toBeEnabled();
    await expect(notice(page)).toHaveCount(0);
  };
  await open();
  await expect(dialog(page)).toContainText('正在生成视频');
  await page.keyboard.press('Escape');
  const jobs = async () =>
    (await (await page.request.get(`/api/shots/${story.shotId}/jobs`)).json()).candidates.length;
  await expect.poll(jobs, { timeout: 60_000 }).toBe(1);
  page.on('dialog', (asked) => void asked.accept());
  await open();
  await expect(dialog(page)).not.toContainText('正在生成视频');
});
