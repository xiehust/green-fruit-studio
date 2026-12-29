/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { answer, createWork, openReadyShot, openStep, signIn } from './support.ts';

const SLOW = { timeout: 30_000 };
const board = (page: Page) => page.getByRole('region', { name: '画布', exact: true });
const card = (page: Page, number: number) =>
  board(page).getByRole('button', { name: new RegExp(`^镜头 ${number}\\b`) });
const selected = (page: Page) => board(page).locator('.canvas-shot[aria-pressed="true"]');
/** 画布上镜头的编号，按先后。 */
const order = (page: Page) =>
  board(page)
    .locator('.canvas-shot-name')
    .evaluateAll((cards) => cards.map((one) => /\d+/.exec(one.textContent)?.[0]).join(' '));

/** 直接用接口再加几个镜头，写好动作，然后打开这一集的画布。返回请求接口的办法。 */
async function openCanvas(page: Page, name: string, more = 0) {
  await openReadyShot(page, { name });
  const shot = await (await page.request.get(`/api${new URL(page.url()).pathname}`)).json();
  const headers = { origin: new URL(page.url()).origin };
  const send = async (method: 'post' | 'patch', url: string, data: object) => {
    const response = await page.request[method](url, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.status() === 204 ? null : response.json();
  };
  const episode = await (await page.request.get(`/api/episodes/${shot.episode.id}`)).json();
  const scene = episode.scenes[0];
  const shots = [shot];
  for (let index = 0; index < more; index += 1) {
    const added = await send('post', `/api/scenes/${scene.id}/shots`, {
      requestId: crypto.randomUUID(),
    });
    shots.push(
      await send('patch', `/api/shots/${added.id}`, {
        version: 1,
        saveId: crypto.randomUUID(),
        action: `第 ${index + 2} 个动作`,
        size: 'medium',
        cast: index % 2 === 0 ? [] : shot.cast,
      }),
    );
  }
  const url = `/episodes/${episode.id}`;
  await page.goto(url);
  await expect(card(page, 1)).toBeVisible();
  return { url, episode, scene, shots, send };
}

/** 离开一会儿，又回到这个页面。 */
const comeBack = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

/** 用接口按现在的报价提交一个视频。 */
async function submitVideo(
  page: Page,
  { send, shots }: Awaited<ReturnType<typeof openCanvas>>,
  scenario = 'success',
) {
  const { id } = shots[0].segment;
  const { quote } = await (await page.request.get(`/api/segments/${id}/preview`)).json();
  return send('post', `/api/segments/${id}/videos`, {
    requestId: crypto.randomUUID(),
    fingerprint: quote.fingerprint,
    scenario,
  });
}

test('顶栏最前面是画布；点镜头亮出它用的定稿，点定稿亮出用到它的镜头，写明第几版', async ({
  page,
}) => {
  await openCanvas(page, '画布总览', 3);
  const steps = page.getByRole('navigation', { name: '这一集的步骤' });
  await expect(steps.getByRole('link').first()).toHaveText('画布');
  await expect(steps.getByRole('link', { name: '画布' })).toHaveAttribute('aria-current', 'step');
  const scene = board(page).getByRole('region', { name: '第 1 场 · 旧站台 · 雨夜' });
  await expect(scene).toContainText('4 个镜头 · 20 秒');
  const look = board(page).getByRole('button', { name: /^阿栀 · 校服/ });
  const place = board(page).getByRole('button', { name: /^旧站台/ });
  await expect(look).toContainText('第 1 版');
  await expect(look).toContainText('青年女声·沉静 · 用在 2 个镜头');
  await expect(place).toContainText('用在 4 个镜头');

  // 镜头 2 没有人出场，只用到地点。
  const lines = page.locator('.canvas-wires path.lit');
  await expect(lines).toHaveCount(0);
  await card(page, 2).click();
  await expect(page.getByRole('region', { name: '镜头 2' })).toContainText('第 2 个动作');
  await expect(lines).toHaveCount(1);
  await card(page, 1).click();
  await expect(lines).toHaveCount(2);

  await look.click();
  const side = page.getByRole('region', { name: '阿栀 · 校服' });
  await expect(side).toContainText('镜头用的是第 1 版');
  await expect(side.getByRole('button')).toContainText([/收起|^$/, '镜头 1', '镜头 3']);
  await expect(board(page).locator('.canvas-shot.lit')).toHaveCount(2);
  await expect(selected(page)).toHaveCount(0);
  await side.getByRole('button', { name: '镜头 3' }).click();
  await expect(selected(page)).toHaveAccessibleName(/^镜头 3\b/);

  // 选中的写在地址里，去别的页面再回来还在。
  await page
    .getByRole('region', { name: '镜头 3' })
    .getByRole('link', { name: '打开镜头 3' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: '镜头 3' })).toBeVisible();
  await page.goBack();
  await expect(selected(page)).toHaveAccessibleName(/^镜头 3\b/);
});

test('只用键盘：走到镜头、换镜头、缩放、不选、打开；看不见的镜头会移进来', async ({ page }) => {
  await openCanvas(page, '键盘画布', 23);
  await card(page, 1).focus();
  await page.keyboard.press('ArrowRight');
  await expect(card(page, 2)).toBeFocused();
  await expect(selected(page)).toHaveAccessibleName(/^镜头 2\b/);
  await expect(card(page, 2)).toHaveCSS('outline-style', 'solid');
  await expect(card(page, 24)).not.toBeInViewport();
  await page.keyboard.press('End');
  await expect(card(page, 24)).toBeFocused();
  await expect(card(page, 24)).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press('Home');
  await expect(card(page, 1)).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press('ArrowDown');
  await expect(card(page, 1)).not.toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(card(page, 1)).toBeFocused();
  // 整个画布只占一个 Tab，不用一个一个按过去。
  await expect(board(page).locator('[data-shot][tabindex="0"]')).toHaveCount(1);

  const zoom = board(page).getByRole('button', { name: /恢复到 100%$/ });
  const before = await zoom.innerText();
  await page.keyboard.press('+');
  await expect(zoom).not.toHaveText(before);
  await page.keyboard.press('0');
  await expect(card(page, 24)).toBeInViewport({ ratio: 0.99 });
  await expect(card(page, 1)).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press('Escape');
  await expect(selected(page)).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: '镜头 1' })).toBeVisible();
});

test('改镜头的先后：拖动或用键盘，先写明影响，确认了才改；取消、没改成都留在原处', async ({
  page,
}) => {
  const { scene, episode } = await openCanvas(page, '拖动镜头', 3);
  const saved = async () => {
    const latest = await (await page.request.get(`/api/episodes/${episode.id}`)).json();
    return latest.scenes[0].shots.map(({ number }: { number: number }) => number).join(' ');
  };
  const drag = async (from: number, to: number) => {
    const start = await card(page, from).boundingBox();
    const end = await card(page, to).boundingBox();
    if (!start || !end) throw new Error('镜头不在画面里');
    await page.mouse.move(start.x + 60, start.y + 60);
    await page.mouse.down();
    await page.mouse.move(end.x + 50, end.y + 70, { steps: 8 });
    await expect(page.locator('.canvas-drop')).toBeVisible();
    await page.mouse.up();
  };
  await drag(1, 3);
  const asked = await answer(page, '把镜头 1 移到镜头 3 后面？', '取消');
  expect(asked).toContain('不会重做，也不花钱');
  expect(await order(page)).toBe('1 2 3 4');

  await drag(1, 3);
  await answer(page, '把镜头 1 移到镜头 3 后面？', '移动');
  await expect.poll(() => order(page)).toBe('2 3 1 4');
  expect(await saved()).toBe('2 3 1 4');
  await expect(page.getByText('镜头 1 已经移到镜头 3 后面')).toBeVisible();

  await card(page, 1).focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await answer(page, '把镜头 1 移到镜头 2 后面？', '移动');
  await expect.poll(() => order(page)).toBe('2 1 3 4');

  // 没改成时，说明写在画布上，不会自己消失。
  await page.route('**/api/shots/*/move', (route) => route.abort());
  await card(page, 4).focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await answer(page, '把镜头 4 移到镜头 1 后面？', '移动');
  await expect(board(page).getByRole('alert')).toContainText('不确定有没有移动');
  await expect(board(page).getByRole('alert')).toBeInViewport({ ratio: 0.99 });
  expect(await saved()).toBe('2 1 3 4');
  expect(scene.shots).toHaveLength(1);
});

test('生成时不用刷新就能看到进度和画面，也不重新读整张画布；任务在下面的抽屉里', async ({
  page,
}) => {
  const canvas = await openCanvas(page, '生成进度', 1);
  let reads = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/canvas')) reads += 1;
  });
  const drawer = page.getByRole('region', { name: '任务' });
  await expect(drawer).toContainText('现在没有任务');
  // 任务是在别的窗口提交的，回到这个页面时重新读一次，之后跟着刷新，不用重新打开。
  await submitVideo(page, canvas);
  await comeBack(page);
  await expect(card(page, 1)).toHaveAccessibleName(/正在生成/);
  await expect.poll(() => reads).toBe(1);
  await expect(card(page, 1)).toHaveAccessibleName(/1 个候选，待选用/, SLOW);
  await expect(card(page, 1).locator('img')).toHaveJSProperty('naturalWidth', 320);
  expect(reads).toBe(1);
  const scene = board(page).getByRole('region', { name: /^第 1 场/ });
  await expect(scene).toContainText('1 待处理');

  await submitVideo(page, canvas, 'submit_timeout');
  await page.reload();
  await expect(drawer).toContainText('1 个镜头等你处理', SLOW);
  await drawer.getByRole('button', { name: '展开' }).click();
  await expect(drawer.getByRole('region', { name: '处理状态不明' })).toBeVisible();
  const steps = page.getByRole('region', { name: '下一步' });
  await steps.getByRole('button', { name: /^1 个镜头有任务等你处理/ }).click();
  await expect(selected(page)).toHaveAccessibleName(/^镜头 1\b.*有任务等你处理/);
  await expect(page.getByRole('link', { name: '去看这个任务' })).toBeVisible();
});

test('别的窗口做好了视频、又加了镜头：回到画布，或者从镜头页退回来，看到的都是新的', async ({
  page,
}) => {
  const canvas = await openCanvas(page, '两个窗口', 1);
  const { scene, shots, send } = canvas;
  const isDone = async () => {
    const { candidates } = await (await page.request.get(`/api/shots/${shots[0].id}/jobs`)).json();
    return candidates.length;
  };
  const frame = board(page).getByRole('region', { name: /^第 1 场/ });
  await submitVideo(page, canvas);
  await expect.poll(isDone, SLOW).toBe(1);
  await send('post', `/api/scenes/${scene.id}/shots`, { requestId: crypto.randomUUID() });
  await expect(card(page, 1)).toContainText('没生成');
  await comeBack(page);
  await expect(card(page, 1)).toContainText('1 个候选，待选用');
  await expect(card(page, 3)).toContainText('没填完');
  await expect(frame).toContainText('1 待处理');
  await expect(frame).toContainText('2 没生成');

  // 在镜头页时，别的窗口又做好一个。
  await card(page, 2).dblclick();
  await expect(page.getByRole('heading', { level: 1, name: '镜头 2' })).toBeVisible();
  await submitVideo(page, canvas);
  await expect.poll(isDone, SLOW).toBe(2);
  await page.goBack();
  await expect(card(page, 1)).toContainText('2 个候选，待选用');
});

test('平时只下载小图，鼠标停在镜头上才下载视频', async ({ page }) => {
  const canvas = await openCanvas(page, '小图', 0);
  await submitVideo(page, canvas);
  const videos: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'media') videos.push(request.url());
  });
  await page.reload();
  await expect(card(page, 1).locator('img')).toHaveJSProperty('complete', true, SLOW);
  expect(videos).toEqual([]);
  await card(page, 1).hover();
  await expect(card(page, 1).locator('video')).toBeVisible();
  expect(videos.length).toBeGreaterThan(0);
  await page.mouse.move(5, 5);
  await expect(card(page, 1).locator('video')).toHaveCount(0);
});

test('还没有场时写明去哪里建；建集之后先到场和镜头，再去画布', async ({ page }) => {
  await signIn(page);
  await createWork(page, '空的一集');
  const steps = page.getByRole('navigation', { name: '这一集的步骤' });
  await expect(steps.getByRole('button', { name: /^画布.*这部作品还没有集/ })).toBeVisible();
  await openStep(page, '分镜');
  await page.getByLabel('标题（可以不填）').fill('第一夜');
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page).toHaveURL(/\/episodes\/[^/]+\/shots$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('第 1 集 · 第一夜');
  await steps.getByRole('link', { name: '画布' }).click();
  await expect(board(page)).toContainText('这一集还没有场和镜头');
  await board(page).getByRole('link', { name: '去新建场和镜头' }).click();
  await expect(page).toHaveURL(/\/shots$/);
});

test('收起右边一栏后画布更宽，刷新后还是收起的；1280 宽时场的标题和按钮都放得下', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openCanvas(page, '窄屏', 7);
  const width = async () => (await board(page).boundingBox())?.width ?? 0;
  const before = await width();
  const frame = board(page).locator('.canvas-scene');
  await expect(frame).toBeInViewport();
  for (const part of [frame.locator('h2'), frame.locator('.canvas-scene-counts')]) {
    const [outer, inner] = [await frame.boundingBox(), await part.boundingBox()];
    if (!outer || !inner) throw new Error('没有显示');
    expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1280);
  await page.getByRole('button', { name: '收起右边一栏' }).click();
  await expect.poll(width).toBeGreaterThan(before + 300);
  await page.reload();
  await expect(page.getByRole('button', { name: '展开右边一栏' })).toBeVisible();
  await page.getByRole('button', { name: '展开右边一栏' }).click();
  await expect.poll(width).toBe(before);
});

test('画布没有读到时写明，能重试；操作之后没有读到，也写在看得见的地方', async ({ page }) => {
  const { url } = await openCanvas(page, '读不到画布', 1);
  await page.route('**/canvas', (route) => route.abort());
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(board(page).getByRole('alert')).toContainText('没有读到最新内容', SLOW);
  await expect(card(page, 1)).toBeVisible();
  await page.goto(url);
  await expect(page.getByRole('main').getByRole('alert')).toContainText('读取失败', SLOW);
  await page.unroute('**/canvas');
  await page.getByRole('button', { name: '重试' }).click();
  await expect(card(page, 1)).toBeVisible();
});

for (const color of THEMES) {
  test(`${color === 'dark' ? '深色' : '浅色'}下的无障碍检查：总览、选中镜头和定稿、抽屉、操作方法`, async ({
    page,
  }) => {
    test.slow();
    const check = checkAccessibility(color);
    await page.addInitScript((value) => localStorage.setItem('theme', value), color);
    const canvas = await openCanvas(page, `检查画布${color}`, 5);
    await submitVideo(page, canvas);
    await page.reload();
    await expect(card(page, 1)).toHaveAccessibleName(/1 个候选，待选用/, SLOW);
    await expect(card(page, 1).locator('img')).toHaveJSProperty('complete', true);
    await check(page, '总览');
    await card(page, 1).click();
    await expect(selected(page)).toHaveCount(1);
    await check(page, '选中镜头');
    await board(page)
      .getByRole('button', { name: /^阿栀 · 校服/ })
      .click();
    await expect(page.getByRole('region', { name: '阿栀 · 校服' })).toBeVisible();
    await check(page, '选中定稿');
    await submitVideo(page, canvas, 'submit_timeout');
    await page.reload();
    const drawer = page.getByRole('region', { name: '任务' });
    await expect(drawer).toContainText('等你处理', SLOW);
    await drawer.getByRole('button', { name: '展开' }).click();
    await expect(drawer.getByRole('region', { name: '处理状态不明' })).toBeVisible();
    await check(page, '抽屉');
    await page.getByRole('button', { name: '操作方法' }).click();
    await expect(page.getByRole('dialog', { name: '操作方法' })).toBeVisible();
    await check(page, '操作方法', { popup: true });
  });
}
