/// <reference lib="dom" />
import { expect, type Locator, type Page, test } from '@playwright/test';
import { checkAccessibility } from './accessibility.ts';
import { setStep } from './sand-ai.ts';
import {
  answer,
  choose,
  clickPaid,
  comeBack,
  listedShot,
  openReadyShot,
  openTab,
  stayBehind,
} from './support.ts';

// 别处改了什么时候看到，由测试定，所以不接推送。推送来了也停住，由 live.test.ts 测。
test.beforeEach(({ page }) => stayBehind(page));

/**
 * 付费按钮上的价格、个数或模型不是人在这里改的时，先停住，在另一个位置点一下才恢复。拆剧本的见
 * script-failure.test.ts。
 */
const SLOW = { timeout: 30_000 };
const region = (page: Page, name: string) =>
  page.getByRole('region', { name, exact: true, includeHidden: true });
const panel = (page: Page) => region(page, '生成视频');
const records = (page: Page) => region(page, '这个镜头的生成记录').locator('article');
const accept = (page: Page) => page.getByRole('button', { name: '按现在的价格' });

/** 鼠标停在按钮上不动。返回的函数在它自己变过之后，马上在原来的位置双击。 */
async function restOn(page: Page, button: Locator) {
  await button.hover();
  const box = await button.boundingBox();
  if (!box) throw new Error('看不见付费按钮');
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
  return () => page.mouse.dblclick(...at);
}
/** 双击确认：按钮不能移到鼠标下面，第二下不能付钱。 */
async function acceptTwice(page: Page, pay: Locator) {
  await accept(page).scrollIntoViewIfNeeded();
  await expect(accept(page)).toBeEnabled();
  const before = await pay.boundingBox();
  await accept(page).dblclick();
  expect(await pay.boundingBox()).toEqual(before);
  await expect(accept(page)).toBeDisabled();
  await expect(accept(page)).toBeFocused();
  await expect(pay).toBeEnabled();
}

test('别的窗口改了时长、换了模型，付费按钮先停住；鼠标不动点下去不会付钱', async ({ page }) => {
  test.slow();
  const action = '抬起伞沿，价格自己变了';
  await setStep(action, 'running');
  const story = await openReadyShot(page, { name: '价格自己变了', action });
  await openTab(page, '生成');
  await choose(panel(page).getByLabel('视频模型'), 'MAGI-2');
  await answer(page, 'MAGI-2 会真的花钱，要用它吗？', '用 MAGI-2');
  const pay = panel(page).getByRole('button', { name: /^花 .* 生成视频/ });
  await expect(pay).toHaveText('花 1.50 元 生成视频（批量）');
  // 自己换的模型，不用再点一次。
  await expect(pay).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);

  let click = await restOn(page, pay);
  await story.send('patch', `/api/shots/${story.shotId}`, {
    version: 2,
    saveId: crypto.randomUUID(),
    durationMs: 20_000,
  });
  await comeBack(page);
  await expect(pay).toHaveText('花 6.00 元 生成视频（批量）');
  await click();
  await expect(panel(page)).toContainText(
    '刚才是 MAGI-2（批量），1.50 元；现在是 MAGI-2（批量），6.00 元',
  );
  await expect(accept(page)).toBeInViewport();
  await expect(pay).toBeDisabled();
  await checkAccessibility('dark')(page, '价格或要做的内容刚刚变了');
  await acceptTwice(page, pay);
  await expect(records(page)).toHaveCount(0);

  // 自己换方式，也不用再点一次。
  await panel(page).getByRole('radio', { name: /实时/ }).check();
  await expect(pay).toHaveText('花 10.00 元 生成视频（实时）');
  await expect(pay).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);

  await choose(panel(page).getByLabel('视频模型'), '模拟 MAGI-2');
  const pretend = panel(page).getByRole('button', { name: /^生成视频，预计/ });
  await expect(pretend).toBeEnabled();
  click = await restOn(page, pretend);
  const shot = await (await page.request.get(`/api/shots/${story.shotId}`)).json();
  const preview = await (await page.request.get(`/api/segments/${shot.segment.id}/preview`)).json();
  await story.send('post', `/api/segments/${shot.segment.id}/video-model`, {
    videoModel: 'magi-2',
    replaces: preview.modelChoice.own,
  });
  await comeBack(page);
  await expect(pay).toBeVisible();
  await click();
  await expect(panel(page)).toContainText(/刚才是 模拟 MAGI-2.*（模拟.*）；现在是 MAGI-2/);
  await expect(accept(page)).toBeInViewport();
  await expect(pay).toBeDisabled();
  await expect(records(page)).toHaveCount(0);
  await acceptTwice(page, pay);
  await clickPaid(pay);
  await expect(records(page)).toHaveCount(1, SLOW);
  await expect(accept(page)).toHaveCount(0);
});

test('报价框里的总价和镜头自己变了，也先停住；自己勾掉的不用再点', async ({ page }) => {
  test.slow();
  const action = '转身，总价自己变了';
  await page.addInitScript(() => localStorage.setItem('theme', 'light'));
  await setStep(action, 'running');
  const story = await openReadyShot(page, { name: '总价自己变了', action });
  const second = await story.addShot({ action });
  await page.goto(`/episodes/${story.episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  const dialog = page.getByRole('dialog', { name: '补齐整集' });
  const pay = dialog.locator('.batch-total').getByRole('button');
  await choose(dialog.getByLabel('视频模型'), 'MAGI-2');
  await expect(pay).toHaveText('花 3.00 元 做 2 个视频');
  await expect(pay).toBeEnabled();
  let submissions = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/batches')) submissions++;
  });

  const click = await restOn(page, pay);
  const changed = await story.send('patch', `/api/shots/${second.id}`, {
    version: 2,
    saveId: crypto.randomUUID(),
    durationMs: 20_000,
  });
  await comeBack(page);
  await expect(pay).toHaveText('花 7.50 元 做 2 个视频');
  await click();
  await expect(dialog).toContainText('刚才是 2 个视频，3.00 元；现在是 2 个视频，7.50 元');
  await expect(accept(page)).toBeInViewport();
  await checkAccessibility('light')(page, '价格或要做的内容刚刚变了', { popup: true });
  await expect(pay).toBeDisabled();
  await acceptTwice(page, pay);

  // 金额一样，要做的镜头换了：第 1 个长了多少，第 2 个就短了多少。
  await story.send('patch', `/api/shots/${second.id}`, {
    version: changed.version,
    saveId: crypto.randomUUID(),
    durationMs: 5000,
  });
  await story.send('patch', `/api/shots/${story.shotId}`, {
    version: 2,
    saveId: crypto.randomUUID(),
    durationMs: 20_000,
  });
  await comeBack(page);
  await expect(dialog).toContainText('要做的内容刚刚变了，金额没有变：2 个视频，7.50 元');
  await expect(pay).toBeDisabled();
  await acceptTwice(page, pay);

  await dialog.getByRole('checkbox', { name: '镜头 1' }).uncheck();
  await expect(pay).toHaveText('花 1.50 元 做 1 个视频');
  await expect(pay).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);
  expect(submissions).toBe(0);
});

test('第一步配音时选的真的模型和方式，第二步还在，但不算这次亲手选的：先停住，点过才能付', async ({
  page,
}) => {
  test.slow();
  const text = '第一步选好了模型。';
  await setStep(text, 'running');
  const story = await openReadyShot(page, { name: '带到第二步', action: '' });
  await story.addShot({ text });
  await page.goto(`/episodes/${story.episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  const dialog = page.getByRole('dialog', { name: '补齐整集' });
  const pay = dialog.locator('.batch-total').getByRole('button');
  await choose(dialog.getByLabel('视频模型'), 'MAGI-2');
  await choose(dialog.getByLabel('生成方式'), '实时');
  await dialog.getByText('2 个', { exact: true }).click();
  await expect(pay).toHaveText('做 1 句配音，预计 0.01 元（模拟，没有花钱）');
  await clickPaid(pay);
  await expect(dialog.getByRole('status')).toContainText('1 个做好了', SLOW);
  await dialog.getByRole('button', { name: '关掉' }).click();
  let submissions = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/batches')) submissions++;
  });

  // 刷新之后也还在。
  await page.reload();
  await page.getByRole('button', { name: '补齐整集' }).click();
  await expect(pay).toHaveText('花 5.00 元 做 2 个视频');
  await expect(dialog.getByLabel('视频模型')).toContainText('MAGI-2');
  await expect(dialog.getByLabel('生成方式')).toContainText('实时');
  await expect(dialog).toContainText(
    '刚才是 1 句配音，0.01 元（模拟，没有花钱）；现在是 2 个视频，5.00 元',
  );
  await (await restOn(page, pay))();
  await expect(pay).toBeDisabled();
  // 只改个数也一样，模型还不是这次选的。
  await dialog.getByText('1 个', { exact: true }).click();
  await expect(pay).toHaveText('花 2.50 元 做 1 个视频');
  await expect(pay).toBeDisabled();
  await acceptTwice(page, pay);
  expect(submissions).toBe(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);

  // 这次又只配了音，不关掉接着看：模型仍然是第一步选的，也要停。
  await dialog.getByRole('button', { name: '关闭' }).click();
  await story.addShot({ text: '又加了一句。' });
  await page.reload();
  await page.getByRole('button', { name: '补齐整集' }).click();
  await dialog.getByRole('checkbox', { name: '镜头 2' }).uncheck();
  await expect(pay).toHaveText('做 1 句配音，预计 0.01 元（模拟，没有花钱）');
  await clickPaid(pay);
  await expect(dialog.getByRole('status')).toContainText('1 个做好了', SLOW);
  await dialog.getByRole('button', { name: '再看还能做什么' }).click();
  await expect(pay).toHaveText('花 5.00 元 做 2 个视频');
  await expect(accept(page)).toBeVisible();
  await expect(pay).toBeDisabled();
  await page.waitForTimeout(1000);
  await expect(pay).toBeDisabled();
});

/** 两个有台词的镜头，停在补齐整集的报价框。 */
async function openTwoSpoken(page: Page, name: string) {
  const text = `${name}。`;
  await setStep(text, 'running');
  const story = await openReadyShot(page, { name, text });
  const second = await story.addShot({ text });
  await page.goto(`/episodes/${story.episodeId}/shots`);
  const dialog = page.getByRole('dialog', { name: '补齐整集' });
  const pay = dialog.locator('.batch-total').getByRole('button');
  const open = () => page.getByRole('button', { name: '补齐整集' }).click();
  const close = () => dialog.getByRole('button', { name: '关闭' }).click();
  /** 第一步：只配音，等它做好。 */
  const speak = async () => {
    await expect(pay).toHaveText('做 2 句配音，预计 0.02 元（模拟，没有花钱）');
    await clickPaid(pay);
    await expect(dialog.getByRole('status')).toContainText('2 个做好了', SLOW);
  };
  await open();
  return { story, second, dialog, pay, open, close, speak };
}

test('第二步点过“按现在的价格”之后，关掉再开、刷新都不再停；之后别处又改了才停，“刚才”是点过的那份', async ({
  page,
}) => {
  test.slow();
  const { story, second, dialog, pay, open, close, speak } = await openTwoSpoken(
    page,
    '点过不再停',
  );
  await choose(dialog.getByLabel('视频模型'), 'MAGI-2');
  await speak();
  await close();
  await open();
  await expect(dialog).toContainText('刚才是 2 句配音，0.02 元');
  await expect(pay).toHaveText('花 3.00 元 做 2 个视频');
  await acceptTwice(page, pay);
  await close();
  await open();
  await expect(pay).toHaveText('花 3.00 元 做 2 个视频');
  await expect(pay).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);
  await page.reload();
  await open();
  await expect(pay).toHaveText('花 3.00 元 做 2 个视频');
  await expect(pay).toBeEnabled();
  await close();

  const { version } = await (await page.request.get(`/api/shots/${second.id}`)).json();
  await story.send('patch', `/api/shots/${second.id}`, {
    ...{ version, saveId: crypto.randomUUID() },
    durationMs: 20_000,
  });
  await open();
  await expect(pay).toHaveText('花 7.50 元 做 2 个视频');
  await expect(dialog).toContainText('刚才是 2 个视频，3.00 元；现在是 2 个视频，7.50 元');
  await expect(pay).toBeDisabled();
});

test('第一步统一选了模拟，第二步只交一部分：剩下的再打开还是模拟；都交完了才回到每段自己的', async ({
  page,
}) => {
  test.slow();
  const { story, second, dialog, pay, open, close, speak } = await openTwoSpoken(page, '分几次交');
  for (const shotId of [story.shotId, second.id]) {
    const { segment } = await (await page.request.get(`/api/shots/${shotId}`)).json();
    const change = { videoModel: 'magi-2', replaces: null };
    await story.send('post', `/api/segments/${segment.id}/video-model`, change);
  }
  await choose(dialog.getByLabel('视频模型'), '模拟 MAGI-2');
  await speak();
  await close();
  await open();
  await expect(pay).toHaveText('做 2 个视频，预计 3.00 元（模拟，没有花钱）');
  await dialog.getByRole('checkbox', { name: '镜头 2' }).uncheck();
  await clickPaid(pay);
  await expect(dialog.getByRole('status')).toContainText('1 个任务');
  await close();
  await page.reload();
  await open();
  await expect(dialog.getByLabel('视频模型')).toContainText('模拟 MAGI-2');
  await expect(pay).toHaveText('做 1 个视频，预计 1.50 元（模拟，没有花钱）');
  await clickPaid(pay);
  await expect(dialog.getByRole('status')).toContainText('1 个任务');
  await close();
  await open();
  await expect(dialog.getByLabel('视频模型')).toContainText('按每段现在选的');
});

test('第一步做完不关掉，直接再看：别处加了真的镜头，也先停住说明', async ({ page }) => {
  test.slow();
  const { story, dialog, pay, speak } = await openTwoSpoken(page, '不关掉再看');
  await choose(dialog.getByLabel('视频模型'), 'MAGI-2');
  await speak();
  await story.addShot();
  await dialog.getByRole('button', { name: '再看还能做什么' }).click();
  await expect(pay).toHaveText('花 4.50 元 做 3 个视频');
  await expect(dialog).toContainText('刚才是 2 句配音，0.02 元');
  await expect(pay).toBeDisabled();
  await acceptTwice(page, pay);
});

test('第一步选的模型后来没有了：照样打得开，说明之后按每段自己的算，变成真的仍然先停', async ({
  page,
}) => {
  test.slow();
  const { story, dialog, pay, open, close, speak } = await openTwoSpoken(page, '模型没有了');
  await choose(dialog.getByLabel('视频模型'), '模拟 MAGI-2');
  await speak();
  await close();
  await page.evaluate(() => {
    const stored = sessionStorage.getItem('batch-carried') ?? '';
    sessionStorage.setItem(
      'batch-carried',
      stored.replace(/"videoModel":"[^"]*"/, '"videoModel":"gone"'),
    );
  });
  const { segment } = await (await page.request.get(`/api/shots/${story.shotId}`)).json();
  const change = { videoModel: 'magi-2', replaces: null };
  await story.send('post', `/api/segments/${segment.id}/video-model`, change);
  await page.reload();
  await open();
  await expect(dialog).toContainText('第一步选的视频模型已经没有了');
  await expect(pay).toHaveText('花 1.50 元 做 2 个视频');
  await expect(pay).toBeDisabled();
  await acceptTwice(page, pay);
});

test('自己改了时长再去生成：价格是新的，不用再点一次；播放整集预演时，按钮还是打开的这个镜头的', async ({
  page,
}) => {
  test.slow();
  const action = '抬起伞沿，自己改时长';
  const story = await openReadyShot(page, { name: '自己改时长', action });
  await story.addShot({ action, durationMs: 10_000 });
  await openTab(page, '生成');
  await choose(panel(page).getByLabel('视频模型'), 'MAGI-2');
  await answer(page, 'MAGI-2 会真的花钱，要用它吗？', '用 MAGI-2');
  const pay = panel(page).getByRole('button', { name: /^花 .* 生成视频/ });
  await expect(pay).toHaveText('花 1.50 元 生成视频（批量）');
  await openTab(page, '画面和台词');
  await page.getByLabel('时长（秒）').fill('6');
  await page.getByRole('tab', { name: /^生成/ }).click();
  await answer(page, '画面和台词还没有保存', '保存并继续');
  await expect(pay).toHaveText('花 1.80 元 生成视频（批量）');
  await expect(pay).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);

  const strip = page.getByRole('region', { name: '整集预演' });
  await strip.getByRole('button', { name: '播放', exact: true }).click();
  await expect(listedShot(page, 2)).toContainText('正在放', SLOW);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('镜头 1');
  await expect(pay).toHaveText('花 1.80 元 生成视频（批量）');
});
