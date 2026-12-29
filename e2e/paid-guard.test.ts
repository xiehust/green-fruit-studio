/// <reference lib="dom" />
import { expect, type Locator, type Page, test } from '@playwright/test';
import { setStep } from './sand-ai.ts';
import {
  answer,
  choose,
  comeBack,
  dropNextRequest,
  listedShot,
  loseNextResponse,
  openReadyShot,
  openTab,
  save,
  stayBehind,
} from './support.ts';

// 别处改了、这里还没看到时，人同时又自己改：先后要由测试定，所以不接推送。推送来了也停住，由 live.test.ts 测。
test.beforeEach(({ page }) => stayBehind(page));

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

/** 在别处改一个镜头的时长。 */
async function lengthenElsewhere(
  page: Page,
  story: Awaited<ReturnType<typeof openReadyShot>>,
  durationMs: number,
) {
  const { version } = await (await page.request.get(`/api/shots/${story.shotId}`)).json();
  const change = { version, saveId: crypto.randomUUID(), durationMs };
  await story.send('patch', `/api/shots/${story.shotId}`, change);
}

test('自己改时长时没收到回答，再存一次弄清了：不说成别处改的，不用多点', async ({ page }) => {
  test.slow();
  const story = await openReal(page, '没收到回答再存');
  await openTab(page, '画面和台词');
  await loseNextResponse(page, `**/api/shots/${story.shotId}`, 'PATCH');
  await page.getByLabel('时长（秒）').fill('10');
  await save(page);
  await expect(page.getByText('不确定有没有保存成功')).toBeVisible();
  await save(page);
  await expect(page.getByText('已保存', { exact: true }).first()).toBeVisible();
  await openTab(page, '生成');
  await expect(pay(page)).toHaveText('花 3.00 元 生成视频（批量）');
  await expect(pay(page)).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);
});

test('别处把它和别的镜头合成了一段：停住，说明的是合成，不说时长从 0 秒变成了几秒', async ({
  page,
}) => {
  test.slow();
  const story = await openReal(page, '别处合成一段');
  const second = await story.addShot();
  const picker = panel(page).getByLabel('视频模型');
  await choose(picker, '模拟 MAGI-2');
  await expect(panel(page).getByRole('button', { name: /^生成视频，预计/ })).toBeEnabled();
  const { segment } = await (await page.request.get(`/api/shots/${story.shotId}`)).json();
  await story.send('post', '/api/segments/regroup', {
    segments: [segment.id, second.segment.id],
    groups: [[story.shotId, second.id]],
  });
  await comeBack(page);
  await page.getByRole('button', { name: '换成最新的' }).click();
  await expect(panel(page).getByRole('button', { name: /^生成视频，预计/ })).toBeEnabled();
  await choose(picker, 'MAGI-2');
  await expect(pay(page)).toHaveText('花 3.00 元 生成视频（批量）');
  await expect(panel(page)).toContainText('别处还变了：它和镜头 2 合成了一段');
  await expect(panel(page)).not.toContainText('从 0 秒');
  await expect(pay(page)).toBeDisabled();
});

test('换成模拟、别处改了时长、再换回真的：停住，写清楚；一直是模拟的，第一次换成真的不停', async ({
  page,
}) => {
  test.slow();
  const story = await openReal(page, '去了又回');
  const picker = panel(page).getByLabel('视频模型');
  const pretend = panel(page).getByRole('button', { name: /^生成视频，预计/ });
  await lengthenElsewhere(page, story, 20_000);
  await choose(picker, '模拟 MAGI-2');
  await expect(pretend).toHaveText(/预计 6\.00 元/);
  await expect(pretend).toBeEnabled();
  await choose(picker, 'MAGI-2');
  await expect(pay(page)).toHaveText('花 6.00 元 生成视频（批量）');
  await expect(panel(page)).toContainText('别处还变了：时长从 5 秒变成了 20 秒。刚才是');
  await expect(pay(page)).toBeDisabled();
  await accept(page).click();
  await expect(pay(page)).toBeEnabled();

  // 说过一次就不再说。
  await choose(picker, '模拟 MAGI-2');
  await expect(pretend).toBeEnabled();
  await choose(picker, 'MAGI-2');
  await expect(pay(page)).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);

  // 从来没有看过真的价格，没有什么可比。
  await choose(picker, '模拟 MAGI-2');
  await expect(pretend).toBeEnabled();
  await page.reload();
  await openTab(page, '生成');
  await expect(pretend).toHaveText(/预计 6\.00 元/);
  await lengthenElsewhere(page, story, 10_000);
  await comeBack(page);
  await expect(pretend).toHaveText(/预计 3\.00 元/);
  await choose(picker, 'MAGI-2');
  await expect(pay(page)).toHaveText('花 3.00 元 生成视频（批量）');
  await expect(pay(page)).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);
});

test('保存时和别处冲突：保留自己填的时长，不说成别处变了；用别处的，写清楚', async ({ page }) => {
  test.slow();
  const story = await openReal(page, '冲突之后');
  const content = page.getByRole('tabpanel', { name: /^画面和台词/ });
  const conflict = async (seconds: string, elsewhereMs: number, choice: RegExp) => {
    await openTab(page, '画面和台词');
    await page.getByLabel(/时长/).first().fill(seconds);
    await lengthenElsewhere(page, story, elsewhereMs);
    await save(page);
    await content.getByRole('button', { name: choice }).click();
  };
  await conflict('10', 20_000, /^保留我的修改/);
  await save(page);
  await expect(page.getByText('已保存', { exact: true }).first()).toBeVisible();
  await openTab(page, '生成');
  await expect(pay(page)).toHaveText('花 3.00 元 生成视频（批量）');
  await expect(pay(page)).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);

  await conflict('15', 20_000, /^放弃我的修改/);
  await editAndContinue(page, '动作', '再改几个字');
  await expect(pay(page)).toHaveText('花 6.00 元 生成视频（批量）');
  await expect(panel(page)).toContainText('别处还变了：时长从 10 秒变成了 20 秒');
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

/** 在别处换这一段的模型。 */
async function pickElsewhere(
  page: Page,
  story: Awaited<ReturnType<typeof openReadyShot>>,
  shotId: string,
  videoModel: string,
) {
  const { segment } = await (await page.request.get(`/api/shots/${shotId}`)).json();
  const { modelChoice } = await (
    await page.request.get(`/api/segments/${segment.id}/preview`)
  ).json();
  const change = { videoModel, replaces: modelChoice.own };
  await story.send('post', `/api/segments/${segment.id}/video-model`, change);
}
async function setDefaultsElsewhere(
  page: Page,
  story: Awaited<ReturnType<typeof openReadyShot>>,
  changes: object,
) {
  const { version } = await (await page.request.get(`/api/works/${story.workId}`)).json();
  await story.send('patch', `/api/works/${story.workId}`, {
    ...{ version, saveId: crypto.randomUUID() },
    ...changes,
  });
}
async function editAndContinue(page: Page, label: string | RegExp, text: string) {
  await openTab(page, '画面和台词');
  await page.getByLabel(label).first().fill(text);
  await page.getByRole('tab', { name: /^生成/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '保存并继续' }).click();
}

test('从模拟变成真的一律停住，不管自己同时改了什么；只有亲手选的那个不停', async ({ page }) => {
  test.slow();
  const story = await openReal(page, '模拟变真的');
  const picker = panel(page).getByLabel('视频模型');
  const pretend = panel(page).getByRole('button', { name: /^生成视频，预计/ });
  // 亲手选的：以前同意过，不再问，也不停。
  await choose(picker, '模拟 MAGI-2');
  await expect(pretend).toBeEnabled();
  await choose(picker, 'MAGI-2');
  await expect(pay(page)).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);

  // 只改了几个字，或者改了时长，同时别处换成了真的。
  for (const [label, text, price] of [
    ['动作', '只改了几个字', '1.50'],
    [/时长/, '10', '3.00'],
  ] as const) {
    await choose(picker, '模拟 MAGI-2');
    await expect(pretend).toBeEnabled();
    await pickElsewhere(page, story, story.shotId, 'magi-2');
    await editAndContinue(page, label, text);
    await expect(pay(page)).toHaveText(`花 ${price} 元 生成视频（批量）`);
    await expect(panel(page)).toContainText(
      '除了你刚改的，别处还变了：视频模型从 模拟 MAGI-2 变成了 MAGI-2。刚才是 模拟 MAGI-2',
    );
    await expect(pay(page)).toBeDisabled();
    await page.mouse.dblclick(...(await middleOf(pay(page))));
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(records(page)).toHaveCount(0);
    await accept(page).click();
    await expect(pay(page)).toBeEnabled();
  }

  // 变的时候没有打开“生成”，打开之后也停住。
  await choose(picker, '模拟 MAGI-2');
  await expect(pretend).toBeEnabled();
  await openTab(page, '画面和台词');
  await pickElsewhere(page, story, story.shotId, 'magi-2');
  await page.getByLabel('动作').first().fill('存好再过去');
  await save(page);
  await expect(page.getByText('已保存', { exact: true }).first()).toBeVisible();
  await comeBack(page);
  await page.waitForTimeout(500);
  await openTab(page, '生成');
  await expect(panel(page)).toContainText('别处还变了：视频模型从 模拟 MAGI-2 变成了 MAGI-2');
  await expect(pay(page)).toBeDisabled();
  await accept(page).click();
  await expect(pay(page)).toBeEnabled();

  // 自己选过它，别处换掉又换回来，不算亲手选的。
  await choose(picker, '模拟 MAGI-2');
  await expect(pretend).toBeEnabled();
  await choose(picker, 'MAGI-2');
  await expect(pay(page)).toBeEnabled();
  await pickElsewhere(page, story, story.shotId, 'simulated:magi-2');
  await comeBack(page);
  await expect(pretend).toBeEnabled();
  await pickElsewhere(page, story, story.shotId, 'magi-2');
  await editAndContinue(page, '动作', '又改了几个字');
  await expect(accept(page)).toBeEnabled();
  await expect(pay(page)).toBeDisabled();
});

test('自己改字的同时，别处改了作品默认的模型或生成方式：停住，写清楚变了什么', async ({ page }) => {
  test.slow();
  const story = await openReal(page, '默认的变了');
  await setDefaultsElsewhere(page, story, { videoMode: 'realtime' });
  await editAndContinue(page, '动作', '改几个字');
  await expect(pay(page)).toHaveText('花 2.50 元 生成视频（实时）');
  await expect(panel(page)).toContainText('别处还变了：生成方式从 批量变成了 实时。刚才是');
  await expect(pay(page)).toBeDisabled();
  await accept(page).click();
  await expect(pay(page)).toBeEnabled();

  await choose(panel(page).getByLabel('视频模型'), 0);
  await expect(panel(page).getByRole('button', { name: /^生成视频，预计/ })).toBeEnabled();
  await setDefaultsElsewhere(page, story, { videoModel: 'magi-2' });
  await editAndContinue(page, '动作', '再改几个字');
  await expect(panel(page)).toContainText('别处还变了：视频模型从 模拟');
  await expect(pay(page)).toBeDisabled();
});

test('批量里自己换选项，同时别处把其中一段换成真的：停住；自己统一选了真的模型不停', async ({
  page,
}) => {
  test.slow();
  const action = '转身，其中一段变成真的';
  await setStep(action, 'running');
  const story = await openReadyShot(page, { name: '其中一段变真的', action });
  const second = await story.addShot({ action });
  await page.goto(`/episodes/${story.episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  const dialog = page.getByRole('dialog', { name: '补齐整集' });
  const button = dialog.locator('.batch-total').getByRole('button');
  await expect(button).toHaveText(/^做 2 个视频，预计/);
  await pickElsewhere(page, story, second.id, 'magi-2');
  await dialog.getByRole('radio', { name: '2 个' }).check();
  await expect(button).toHaveText('花 3.00 元 做 4 个视频');
  await expect(dialog).toContainText('别处还变了：镜头 2 的视频模型从 模拟');
  await expect(button).toBeDisabled();
  await accept(page).click();
  await expect(button).toBeEnabled();
  // 已经有真的了，别处又多了一段真的，也停。
  await pickElsewhere(page, story, story.shotId, 'magi-2');
  await dialog.getByRole('radio', { name: '1 个' }).check();
  await expect(button).toHaveText('花 3.00 元 做 2 个视频');
  await expect(dialog).toContainText('别处还变了：镜头 1 的视频模型从 模拟');
  await expect(button).toBeDisabled();
  await accept(page).click();
  await expect(button).toBeEnabled();

  // 自己统一选的。换回按每段的也一样，和看过的没有不同。
  await choose(dialog.getByLabel('视频模型'), '模拟 MAGI-2');
  await expect(button).toHaveText(/^做 2 个视频，预计/);
  await choose(dialog.getByLabel('视频模型'), 'MAGI-2');
  await expect(button).toHaveText('花 3.00 元 做 2 个视频');
  await expect(button).toBeEnabled();
  await expect(accept(page)).toHaveCount(0);
  // 没有亲手选，从模拟变成真的。
  await choose(dialog.getByLabel('视频模型'), '模拟 MAGI-2');
  await expect(button).toHaveText(/^做 2 个视频，预计/);
  await choose(dialog.getByLabel('视频模型'), '按每段现在选的');
  await expect(button).toHaveText('花 3.00 元 做 2 个视频');
  await expect(button).toBeDisabled();
  await expect(accept(page)).toBeVisible();
});

/**
 * 批量里自己动一下选项，同时别处新加了镜头，或者把做不了的改好了。镜头 1、2 都是真的；要改好的那种，镜头 2
 * 一开始做不了，因为 MAGI-2 只能要整数秒。
 */
const speechOff = (dialog: Locator) =>
  dialog.getByRole('checkbox', { name: '还没有的配音' }).uncheck();
const remakeOn = (dialog: Locator) => dialog.getByRole('checkbox', { name: /可能过期的/ }).check();
const realtime = (dialog: Locator) => choose(dialog.getByLabel('生成方式'), '实时');
const magi = (dialog: Locator) => choose(dialog.getByLabel('视频模型'), 'MAGI-2');
async function openRealBatch(page: Page, name: string, secondMs = 5000) {
  await setStep(name, 'running');
  const story = await openReadyShot(page, { name, action: name });
  const second = await story.addShot({ durationMs: secondMs });
  await pickElsewhere(page, story, story.shotId, 'magi-2');
  await pickElsewhere(page, story, second.id, 'magi-2');
  await page.goto(`/episodes/${story.episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  const dialog = page.getByRole('dialog', { name: '补齐整集' });
  const button = dialog.locator('.batch-total').getByRole('button');
  return { story, second, dialog, button };
}
for (const [index, { what, choice, isAdded, price, says }] of [
  { what: '勾掉配音', choice: speechOff, isAdded: true, price: '10.50', says: '多了 5 段' },
  { what: '勾上过期的也做', choice: remakeOn, isAdded: true, price: '10.50', says: '多了 5 段' },
  { what: '勾掉配音', choice: speechOff, price: '7.50', says: '镜头 2 的视频从 不能做变成了 能做' },
  { what: '选实时', choice: realtime, price: '12.50', says: '镜头 2 的视频从 不能做变成了 能做' },
  { what: '统一选模型', choice: magi, price: '7.50', says: '镜头 2 的视频从 不能做变成了 能做' },
].entries()) {
  const other = isAdded ? '新加了 5 个真的镜头' : '把做不了的改好了';
  test(`批量里自己${what}，同时别处${other}：停住，写清楚`, async ({ page }) => {
    test.slow();
    const name = `别处加镜头 ${index}`;
    const { story, second, dialog, button } = await openRealBatch(
      page,
      name,
      isAdded ? 5000 : 7500,
    );
    const seen = isAdded ? '花 3.00 元 做 2 个视频' : '花 1.50 元 做 1 个视频';
    await expect(button).toHaveText(seen);
    await expect(button).toBeEnabled();
    if (isAdded) {
      for (let count = 0; count < 5; count++) {
        const added = await story.addShot();
        await pickElsewhere(page, story, added.id, 'magi-2');
      }
    } else {
      await story.send('patch', `/api/shots/${second.id}`, {
        ...{ version: 2, saveId: crypto.randomUUID() },
        durationMs: 20_000,
      });
    }
    await choice(dialog);
    await expect(button).toHaveText(new RegExp(`^花 ${price.replace('.', '\\.')} 元`));
    await expect(dialog).toContainText(`除了你刚改的，别处还变了：${says}。刚才是`);
    await expect(button).toBeDisabled();
    await accept(page).click();
    await expect(button).toBeEnabled();
  });
}

test('批量里先全部勾掉、再只勾一个，途中别处改了它的时长：停住，写清楚', async ({ page }) => {
  test.slow();
  const { story, second, dialog, button } = await openRealBatch(page, '全勾掉再勾一个');
  await magi(dialog);
  await expect(button).toHaveText('花 3.00 元 做 2 个视频');
  await expect(button).toBeEnabled();
  await story.send('patch', `/api/shots/${second.id}`, {
    ...{ version: 2, saveId: crypto.randomUUID() },
    durationMs: 20_000,
  });
  await dialog.getByRole('checkbox', { name: /^第 1 场/ }).uncheck();
  await expect(button).toBeDisabled();
  await dialog.getByRole('checkbox', { name: '镜头 2' }).check();
  await expect(button).toHaveText('花 6.00 元 做 1 个视频');
  await expect(dialog).toContainText('除了你刚改的，别处还变了：镜头 2 的时长');
  await expect(dialog).toContainText('刚才是 2 个视频，3.00 元');
  await expect(button).toBeDisabled();
  await accept(page).click();
  await expect(button).toBeEnabled();
});

test('批量里关掉视频、再打开，途中别处新加了真的镜头：停住，写清楚', async ({ page }) => {
  test.slow();
  const { story, dialog, button } = await openRealBatch(page, '关掉视频再打开');
  await magi(dialog);
  await expect(button).toHaveText('花 3.00 元 做 2 个视频');
  await expect(button).toBeEnabled();
  for (let count = 0; count < 5; count++) {
    const added = await story.addShot();
    await pickElsewhere(page, story, added.id, 'magi-2');
  }
  const video = dialog.getByRole('checkbox', { name: '还没有的视频' });
  await video.uncheck();
  await expect(button).toBeDisabled();
  await video.check();
  await expect(button).toHaveText('花 10.50 元 做 7 个视频');
  // 选项又和原来一样了，所以不说“你刚改的”。
  await expect(dialog).toContainText(
    '价格或要做的内容刚刚变了：刚才是 2 个视频，3.00 元；现在是 7 个视频，10.50 元',
  );
  await expect(button).toBeDisabled();
  await accept(page).click();
  await expect(button).toBeEnabled();
});

test('批量里只有自己改选项时，一次都不多停；别处只改了几个字也不停', async ({ page }) => {
  test.slow();
  const { story, dialog, button } = await openRealBatch(page, '只有自己改选项');
  const settle = async (text: string) => {
    await expect(button).toHaveText(text);
    await expect(button).toBeEnabled();
    await expect(accept(page)).toHaveCount(0);
  };
  await settle('花 3.00 元 做 2 个视频');
  await speechOff(dialog);
  await settle('花 3.00 元 做 2 个视频');
  await remakeOn(dialog);
  await settle('花 3.00 元 做 2 个视频');
  await realtime(dialog);
  await settle('花 5.00 元 做 2 个视频');
  await dialog.getByRole('checkbox', { name: '镜头 2' }).uncheck();
  await settle('花 2.50 元 做 1 个视频');
  await dialog.getByRole('checkbox', { name: '镜头 2' }).check();
  await magi(dialog);
  await settle('花 5.00 元 做 2 个视频');
  const { version } = await (await page.request.get(`/api/shots/${story.shotId}`)).json();
  await story.send('patch', `/api/shots/${story.shotId}`, {
    ...{ version, saveId: crypto.randomUUID() },
    action: '别处只改了几个字',
  });
  const edited = dialog.getByText('的内容刚改过');
  await expect(edited).toHaveCount(0);
  await dialog.getByRole('radio', { name: '2 个' }).check();
  await settle('花 10.00 元 做 4 个视频');
  // 不拦人，只提一句。
  await expect(edited).toHaveText('镜头 1 的内容刚改过，会按改过的做。');
  await expect(edited).toBeInViewport();
  await choose(dialog.getByLabel('视频模型'), '按每段现在选的');
  await settle('花 10.00 元 做 4 个视频');
  await dialog.getByRole('checkbox', { name: '镜头 1' }).uncheck();
  await settle('花 5.00 元 做 2 个视频');
  await expect(edited).toHaveCount(0);
});

/** 页面卡住多久。短的按点下去的时间算，长的要重新等。 */
for (const stuckMs of [650, 1200])
  test(`页面卡住 ${stuckMs} 毫秒时，排队的第二下不会付钱`, async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 1050 });
    await openReal(page, `页面卡住 ${stuckMs}`);
    const setPreview = await holdPreview(page);
    setPreview('fail');
    await comeBack(page);
    await expect(reread(page)).toBeVisible();
    await lineUp(page);
    await reread(page).hover();
    await page.waitForTimeout(300);
    const at = await middleOf(reread(page));
    // 提示一收起，付费按钮到了鼠标下面，页面就卡住。
    await page.evaluate((ms) => {
      const note = [...document.querySelectorAll('button')].find(
        ({ textContent }) => textContent === '重新读取',
      );
      const observer = new MutationObserver(() => {
        if (note?.isConnected) return;
        observer.disconnect();
        setTimeout(() => {
          document.body.dataset.stuck = 'yes';
          const start = performance.now();
          while (performance.now() - start < ms);
        }, 30);
      });
      observer.observe(document.body, { subtree: true, childList: true });
    }, stuckMs);
    setPreview(0);
    // 真的双击不会等页面处理完上一步，所以不用 page.mouse，它会等。
    const cdp = await page.context().newCDPSession(page);
    const press = (type: 'mousePressed' | 'mouseReleased') =>
      cdp.send('Input.dispatchMouseEvent', {
        ...{ type, x: at[0], y: at[1] },
        ...{ button: 'left', clickCount: 1 },
      });
    const click = () => Promise.all([press('mousePressed'), press('mouseReleased')]);
    const first = click();
    await page.waitForTimeout(300);
    await Promise.all([first, click()]);
    await expect(page.locator('body')).toHaveAttribute('data-stuck', 'yes');
    await expect(pay(page)).toBeEnabled();
    await expect(records(page)).toHaveCount(0);
    expect(await isUnder(pay(page), at)).toBe(true);
    await page.mouse.click(...at);
    await expect(records(page)).toHaveCount(1, SLOW);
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
    '除了你刚改的，别处还变了：镜头 2 的时长从 5 秒变成了 20 秒。刚才是 2 个视频，3.00 元；现在是 4 个视频，15.00 元',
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
