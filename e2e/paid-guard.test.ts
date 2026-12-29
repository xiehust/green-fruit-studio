/// <reference lib="dom" />
import { expect, type Locator, type Page, test } from '@playwright/test';
import { setStep } from './sand-ai.ts';
import {
  answer,
  choose,
  comeBack,
  dropNextRequest,
  listedShot,
  openReadyShot,
  openTab,
  save,
} from './support.ts';

/**
 * 付费按钮自己出现、刚刚能点或移到鼠标下面时，双击的第二下不能点中它；自己改的价格不用多点一次；页面自己换了
 * 镜头要停住。都用真的鼠标，不动，在同一个位置点两下。拆剧本的见 script-failure.test.ts。
 */
const SLOW = { timeout: 30_000 };
const region = (page: Page, name: string) =>
  page.getByRole('region', { name, exact: true, includeHidden: true });
const panel = (page: Page) => region(page, '生成视频');
const records = (page: Page) => region(page, '这个镜头的生成记录').locator('article');
const pay = (page: Page) => panel(page).getByRole('button', { name: /^花 .* 生成视频/ });
const accept = (page: Page) => page.getByRole('button', { name: '按现在的价格' });
const reread = (page: Page) => panel(page).getByRole('button', { name: '重新读取' });

async function openReal(page: Page, name: string) {
  await setStep(name, 'running');
  const story = await openReadyShot(page, { name, action: name });
  await openTab(page, '生成');
  await choose(panel(page).getByLabel('视频模型'), 'MAGI-2');
  await answer(page, 'MAGI-2 会真的花钱，要用它吗？', '用 MAGI-2');
  await expect(pay(page)).toHaveText('花 1.50 元 生成视频（批量）');
  await expect(pay(page)).toBeEnabled();
  return story;
}

async function middleOf(target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error('看不见');
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
}
/** 点两下，中间隔这么久，鼠标不动。返回点的位置。 */
async function clickTwice(page: Page, target: Locator, gap: number) {
  await target.scrollIntoViewIfNeeded();
  await target.hover();
  await page.waitForTimeout(150);
  await expect(target).toBeEnabled();
  const at = await middleOf(target);
  await page.mouse.click(...at);
  await page.waitForTimeout(gap);
  await page.mouse.click(...at);
  return at;
}
const isUnder = (button: Locator, [x, y]: readonly [number, number]) =>
  button.evaluate((element, at) => element.contains(document.elementFromPoint(...at)), [x, y] as [
    number,
    number,
  ]);
/** 报价读不到，或者慢一点才读到。 */
async function holdPreview(page: Page) {
  let answerWith: 'fail' | number = 'fail';
  await page.route('**/preview', async (route) => {
    if (answerWith === 'fail') return route.abort();
    await new Promise((done) => setTimeout(done, answerWith as number));
    await route.continue().catch(() => {});
  });
  return (next: 'fail' | number) => {
    answerWith = next;
  };
}

/**
 * 读到之后上面的说明没有了，内容变短，滚在下面的会被浏览器往回挪。滚到这里时，付费按钮正好挪到“重新读取”
 * 现在的位置。
 */
async function lineUp(page: Page) {
  const [, from] = await middleOf(reread(page));
  const [, to] = await middleOf(pay(page));
  await page.locator('.inspector').evaluate((pane, above) => {
    pane.scrollTop = pane.scrollHeight - pane.clientHeight - above;
  }, to - from);
}

for (const height of [900, 1050, 1200, 1500]) {
  test(`双击“重新读取”，第二下不会点中付费按钮；窗口高 ${height}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height });
    await openReal(page, `双击重新读取 ${height}`);
    const setPreview = await holdPreview(page);
    for (const gap of [250, 120]) {
      setPreview('fail');
      await comeBack(page);
      await expect(reread(page)).toBeVisible();
      setPreview(0);
      // 窗口高的时候不用滚，碰不到一起。
      const isLinedUp = height < 1200;
      if (isLinedUp) await lineUp(page);
      const at = await clickTwice(page, reread(page), gap);
      await expect(reread(page)).toHaveCount(0);
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(pay(page)).toBeEnabled();
      await expect(records(page)).toHaveCount(0);
      // 不是碰巧没有点中。
      if (isLinedUp) expect(await isUnder(pay(page), at)).toBe(true);
    }
    // 看清楚再点，一下就行。
    await pay(page).click();
    await expect(records(page)).toHaveCount(1, SLOW);
  });
}

test('键盘也一样：焦点在付费按钮上，刚能点时按回车不算，按住不放也不算', async ({ page }) => {
  test.slow();
  await openReal(page, '键盘连按');
  const setPreview = await holdPreview(page);
  await pay(page).focus();
  setPreview('fail');
  await comeBack(page);
  await expect(reread(page)).toBeVisible();
  await expect(pay(page)).toBeDisabled();
  await expect(pay(page)).toBeFocused();
  setPreview(0);
  await comeBack(page);
  await expect(reread(page)).toHaveCount(0);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await expect(pay(page)).toBeDisabled();
  await page.keyboard.down('Enter');
  await expect(pay(page)).toBeEnabled();
  // 同一个键再按下去，浏览器当成按住不放。
  for (let count = 0; count < 5; count++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(pay(page)).toBeEnabled();
  await expect(records(page)).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(records(page)).toHaveCount(1, SLOW);
});

test('上面的内容变多、或者页面自己滚过来，付费按钮到了鼠标下面，点了不算；人自己滚动的可以马上点', async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 1440, height: 1200 });
  await openReal(page, '推到鼠标下面');
  await pay(page).scrollIntoViewIfNeeded();
  await expect(pay(page)).toBeEnabled();
  await page.waitForTimeout(300);
  await expect(pay(page)).toBeEnabled();
  const push = () =>
    panel(page).evaluate((element) => {
      for (let box: HTMLElement | null = element as HTMLElement; box; box = box.parentElement) {
        box.style.overflowAnchor = 'none';
      }
      const more = document.createElement('div');
      more.style.height = '60px';
      element.prepend(more);
    });
  const [x, y] = await middleOf(pay(page));
  await push();
  const moved = await middleOf(pay(page));
  if (moved[0] === x && moved[1] === y) throw new Error('付费按钮没有动');
  expect(moved[1]).toBeLessThan(1200);
  await page.mouse.click(...moved);
  await page.waitForTimeout(100);
  await page.mouse.click(...moved);
  await expect(pay(page)).toBeDisabled();
  await expect(pay(page)).toBeEnabled();
  await expect(records(page)).toHaveCount(0);

  // 点了“去处理”之类，页面自己滚过来的。
  await page.setViewportSize({ width: 1440, height: 700 });
  await pay(page).scrollIntoViewIfNeeded();
  await expect(pay(page)).toBeEnabled();
  await page.evaluate(() => {
    history.pushState(null, '', '#generate');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(pay(page)).toBeDisabled();
  await expect(pay(page)).toBeEnabled();

  // 人自己滚动，不用等。
  await pay(page).scrollIntoViewIfNeeded();
  await pay(page).hover();
  await page.waitForTimeout(300);
  const [, top] = await middleOf(pay(page));
  await page.mouse.wheel(0, -40);
  await expect.poll(async () => (await middleOf(pay(page)))[1]).not.toBe(top);
  await page.waitForTimeout(250);
  await page.mouse.wheel(0, 40);
  await expect.poll(async () => (await middleOf(pay(page)))[1]).toBe(top);
  await page.waitForTimeout(120);
  await expect(pay(page)).toBeEnabled({ timeout: 1 });
  await page.mouse.click(...(await middleOf(pay(page))));
  await expect(records(page)).toHaveCount(1, SLOW);
});

test('没收到回答时，“再试上次那一份”也是付费的样子，双击不会点中刚出现的它', async ({ page }) => {
  await openReal(page, '再试也要付费');
  await dropNextRequest(page, '**/videos');
  await clickTwice(page, pay(page), 300);
  const again = panel(page).getByRole('button', { name: /^再试上次那一份/ });
  await expect(again).toHaveClass(/paid/);
  await expect(panel(page)).toContainText('不确定上次有没有提交成功');
  await expect(records(page)).toHaveCount(0);
  await again.click();
  await expect(records(page)).toHaveCount(1, SLOW);
});

test('自己改了时长再去生成，按新的价格直接能点，不用多点一次', async ({ page }) => {
  test.slow();
  const story = await openReal(page, '自己改时长');
  const setPreview = await holdPreview(page);
  const setLength = async (seconds: number) => {
    await openTab(page, '画面和台词');
    await page.getByLabel(/时长/).first().fill(String(seconds));
  };
  // 报价马上读到，或者慢一点，人已经在看“生成”了。
  for (const [slow, seconds, price] of [
    [0, 10, '3.00'],
    [1200, 20, '6.00'],
  ] as const) {
    setPreview(slow);
    await setLength(seconds);
    await page.getByRole('tab', { name: /^生成/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '保存并继续' }).click();
    if (slow) await expect(panel(page).getByRole('button', { name: '正在算价格…' })).toBeDisabled();
    await expect(pay(page)).toHaveText(`花 ${price} 元 生成视频（批量）`);
    await expect(pay(page)).toBeEnabled();
    await expect(accept(page)).toHaveCount(0);
  }
  await setLength(5);
  await save(page);
  await expect(page.getByText('已保存', { exact: true }).first()).toBeVisible();
  await openTab(page, '生成');
  await expect(pay(page)).toHaveText('花 1.50 元 生成视频（批量）');
  await expect(pay(page)).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);

  // 改完那一次没有读到，之后重新读到的也是自己改的。
  setPreview('fail');
  await setLength(10);
  await save(page);
  await expect(page.getByText('已保存', { exact: true }).first()).toBeVisible();
  await openTab(page, '生成');
  await expect(reread(page)).toBeVisible();
  await expect(pay(page)).toBeDisabled();
  setPreview(0);
  await reread(page).click();
  await expect(pay(page)).toHaveText('花 3.00 元 生成视频（批量）');
  await expect(pay(page)).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);

  // 自己改过之后，别处再改的照样停住。
  const { version } = await (await page.request.get(`/api/shots/${story.shotId}`)).json();
  await story.send('patch', `/api/shots/${story.shotId}`, {
    version,
    saveId: crypto.randomUUID(),
    durationMs: 20_000,
  });
  await comeBack(page);
  await expect(panel(page)).toContainText('刚才是 MAGI-2（批量），3.00 元；现在是');
  await expect(pay(page)).toBeDisabled();
});

test('换模型之后没有读到报价，重新读到时不用多点一次', async ({ page }) => {
  await openReadyShot(page, { name: '换了模型没读到' });
  await openTab(page, '生成');
  const setPreview = await holdPreview(page);
  await choose(panel(page).getByLabel('视频模型'), 'MAGI-2');
  await answer(page, 'MAGI-2 会真的花钱，要用它吗？', '用 MAGI-2');
  await expect(reread(page)).toBeVisible();
  setPreview(0);
  await reread(page).click();
  await expect(pay(page)).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);
});

test('页面自己换了镜头，付费按钮停住；自己点过去的不停', async ({ page }) => {
  test.slow();
  const story = await openReal(page, '自己换镜头');
  const second = await story.addShot({ durationMs: 20_000 });
  const preview = await (
    await page.request.get(`/api/segments/${second.segment.id}/preview`)
  ).json();
  await story.send('post', `/api/segments/${second.segment.id}/video-model`, {
    videoModel: 'magi-2',
    replaces: preview.modelChoice.own,
  });
  await page.reload();
  await openTab(page, '生成');
  await expect(pay(page)).toHaveText(/^花 1\.50 元/);

  await listedShot(page, 2).click();
  await expect(page.getByRole('heading', { level: 1, name: '镜头 2' })).toBeVisible();
  await expect(pay(page)).toHaveText(/^花 6\.00 元/);
  await expect(pay(page)).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);
  await listedShot(page, 1).click();
  await expect(page.getByRole('heading', { level: 1, name: '镜头 1' })).toBeVisible();
  await expect(pay(page)).toBeEnabled();

  // 过一会儿，页面自己换过去。
  await page.waitForTimeout(700);
  await page.evaluate(() => history.back());
  await expect(page.getByRole('heading', { level: 1, name: '镜头 2' })).toBeVisible();
  await expect(panel(page)).toContainText(
    '刚才是 MAGI-2（批量），1.50 元；现在是 MAGI-2（批量），6.00 元',
  );
  await pay(page).scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  await page.mouse.dblclick(...(await middleOf(pay(page))));
  await expect(accept(page)).toBeVisible();
  await expect(pay(page)).toBeDisabled();
  await expect(records(page)).toHaveCount(0);
  await accept(page).click();
  await expect(pay(page)).toBeEnabled();
});

test('批量里自己选了 2 个，同时别处改了时长：停住，两样都写清楚', async ({ page }) => {
  test.slow();
  const action = '转身，同时改了';
  await setStep(action, 'running');
  const story = await openReadyShot(page, { name: '同时改了', action });
  const second = await story.addShot({ action });
  await page.goto(`/episodes/${story.episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  const dialog = page.getByRole('dialog', { name: '补齐整集' });
  const button = dialog.locator('.batch-total').getByRole('button');
  await choose(dialog.getByLabel('视频模型'), 'MAGI-2');
  await expect(button).toHaveText('花 3.00 元 做 2 个视频');
  await story.send('patch', `/api/shots/${second.id}`, {
    version: 2,
    saveId: crypto.randomUUID(),
    durationMs: 20_000,
  });
  await dialog.getByRole('radio', { name: '2 个' }).check();
  await expect(button).toHaveText('花 15.00 元 做 4 个视频');
  await expect(dialog).toContainText(
    '你改了选项，同时镜头 2 的时长从 5 秒变成了 20 秒。刚才是 2 个视频，3.00 元；现在是 4 个视频，15.00 元',
  );
  await expect(button).toBeDisabled();
  await accept(page).click();
  await expect(button).toBeEnabled();
  // 只有自己改的，不用再点。
  await dialog.getByRole('radio', { name: '3 个' }).check();
  await expect(button).toHaveText('花 22.50 元 做 6 个视频');
  await expect(button).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);
});
