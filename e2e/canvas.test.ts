/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import {
  answer,
  comeBack,
  createWork,
  openReadyShot,
  openStep,
  savePreviz,
  signIn,
  stayBehind,
} from './support.ts';

const SLOW = { timeout: 30_000 };
const board = (page: Page) => page.getByRole('region', { name: '画布', exact: true });
const card = (page: Page, number: number) =>
  board(page).getByRole('button', { name: new RegExp(`^镜头 ${number}\\b`) });
/** 选中一个镜头时，右边的一栏。 */
const side = (page: Page, number: number) =>
  page.getByRole('region', { name: `镜头 ${number}`, exact: true });
/** 画布上展开的制作过程。 */
const process = (page: Page) => board(page).getByRole('region', { name: '制作过程' });
const drawerTab = (page: Page, name: '整集预演' | '任务') =>
  page.getByRole('group', { name: '下面显示什么' }).getByRole('button', { name });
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
  await expect(side(page, 2).getByLabel('动作')).toHaveValue('第 2 个动作');
  await expect(lines).toHaveCount(1);
  await card(page, 1).click();
  await expect(lines).toHaveCount(2);

  await look.click();
  const reference = page.getByRole('region', { name: '阿栀 · 校服' });
  await expect(reference).toContainText('镜头用的是第 1 版');
  await expect(reference.getByRole('button')).toContainText([/收起|^$/, '镜头 1', '镜头 3']);
  await expect(board(page).locator('.canvas-shot.lit')).toHaveCount(2);
  await expect(selected(page)).toHaveCount(0);
  await reference.getByRole('button', { name: '镜头 3' }).click();
  await expect(selected(page)).toHaveAccessibleName(/^镜头 3\b/);

  // 选中的写在地址里，去别的页面再回来还在。
  await side(page, 3).getByRole('link', { name: '去分镜页打开这个镜头' }).click();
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
  // 回车展开制作过程，Esc 收起；不选之后，再从头走一遍，连按两下就到分镜页。
  await page.keyboard.press('Enter');
  await expect(process(page)).toContainText('镜头 1 的制作过程');
  await page.keyboard.press('Escape');
  await expect(process(page)).toHaveCount(0);
  await expect(selected(page)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(selected(page)).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(process(page)).toContainText('镜头 1 的制作过程');
  await expect(card(page, 1)).toBeFocused();
  // 从镜头按 Tab，就走进它的制作过程。
  await page.keyboard.press('Tab');
  await expect(process(page).getByRole('button', { name: '收起制作过程' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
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

  // 拖到一半按 Esc 就算了，松手时什么都不问，卡片回到原处。
  const before = await card(page, 1).boundingBox();
  await page.mouse.move((before?.x ?? 0) + 60, (before?.y ?? 0) + 60);
  await page.mouse.down();
  await page.mouse.move((before?.x ?? 0) + 260, (before?.y ?? 0) + 90, { steps: 8 });
  await expect(page.locator('.canvas-drop')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.canvas-drop')).toHaveCount(0);
  await page.mouse.move((before?.x ?? 0) + 280, (before?.y ?? 0) + 90);
  await page.mouse.up();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect((await card(page, 1).boundingBox())?.x).toBeCloseTo(before?.x ?? 0, 0);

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
  test.slow();
  const canvas = await openCanvas(page, '生成进度', 1);
  let reads = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/canvas')) reads += 1;
  });
  await expect(drawerTab(page, '任务')).toHaveText('任务');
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
  await expect(drawerTab(page, '任务')).toContainText('1 个镜头等你处理', SLOW);
  await drawerTab(page, '任务').click();
  const drawer = page.getByRole('region', { name: '任务' });
  await expect(drawer.getByRole('region', { name: '处理状态不明' })).toBeVisible();
  const steps = page.getByRole('region', { name: '下一步' });
  await steps.getByRole('button', { name: /^1 个镜头有任务等你处理/ }).click();
  await expect(selected(page)).toHaveAccessibleName(/^镜头 1\b.*有任务等你处理/);
  await expect(side(page, 1).getByRole('tab', { name: /^记录/ })).toContainText('1 个等你处理');
  // 直接停在那个任务上，不用再找。
  const job = side(page, 1).locator('article.job').filter({ hasText: '状态不明' });
  await expect(job).toBeFocused();
  await expect(job).toBeInViewport();
  // 右边收起着，从卡片上也能直接过去；再点一次还会过去。
  await side(page, 1).getByRole('tab', { name: '画面和台词' }).click();
  await page.getByRole('button', { name: '收起右边一栏' }).click();
  for (let round = 0; round < 2; round += 1) {
    await board(page)
      .getByRole('link', { name: /^去处理\s*镜头 1 的任务$/ })
      .click();
    await expect(job).toBeFocused();
    await expect(job).toBeInViewport();
    await side(page, 1).getByRole('tab', { name: '画面和台词' }).click();
  }
});

test('别的窗口做好了视频、又加了镜头：回到画布，或者从镜头页退回来，看到的都是新的', async ({
  page,
}) => {
  test.slow();
  await stayBehind(page);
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
  await expect(card(page, 3)).toContainText('还不能生成');
  await expect(frame).toContainText('1 待处理');
  await expect(frame).toContainText('2 还没有');

  // 在镜头页时，别的窗口又做好一个。
  await card(page, 2).dblclick();
  await expect(page.getByRole('heading', { level: 1, name: '镜头 2' })).toBeVisible();
  await submitVideo(page, canvas);
  await expect.poll(isDone, SLOW).toBe(2);
  await page.goBack();
  await expect(card(page, 1)).toContainText('2 个候选，待选用');
});

test('只剩可能过期的镜头时，下面仍有“补齐整集”，打开之后勾上就能再做', async ({ page }) => {
  test.slow();
  const canvas = await openCanvas(page, '只剩过期的');
  await submitVideo(page, canvas);
  const { id } = canvas.shots[0];
  const jobs = async () => (await page.request.get(`/api/shots/${id}/jobs`)).json();
  await expect.poll(async () => (await jobs()).candidates.length, SLOW).toBe(1);
  const { version } = await (await page.request.get(`/api/shots/${id}`)).json();
  await canvas.send('patch', `/api/shots/${id}`, {
    ...{ version, saveId: crypto.randomUUID() },
    action: '转身走开',
  });
  await page.reload();
  await expect(card(page, 1)).toContainText('可能过期');
  await board(page).getByRole('button', { name: '补齐整集', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '补齐整集' });
  await dialog.getByRole('checkbox', { name: /可能过期的也再做一个/ }).check();
  await expect(dialog.getByRole('button', { name: /^做 1 个视频/ })).toBeEnabled();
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

/** 给第一个镜头加一句台词。 */
async function addLine(
  page: Page,
  { shots, send }: Awaited<ReturnType<typeof openCanvas>>,
  index = 0,
) {
  const url = `/api/shots/${shots[index].id}`;
  const shot = await (await page.request.get(url)).json();
  await send('patch', url, {
    version: shot.version,
    saveId: crypto.randomUUID(),
    lines: [
      {
        id: crypto.randomUUID(),
        characterId: shot.cast[0].characterId,
        text: '你来了。',
        tone: '',
        offscreen: false,
      },
    ],
  });
}

/** 给第一个镜头加一句台词并配好音，再出 count 个候选。 */
async function produce(page: Page, canvas: Awaited<ReturnType<typeof openCanvas>>, count: number) {
  const { shots, send } = canvas;
  const { id } = shots[0];
  const read = async (url: string) => (await page.request.get(url)).json();
  await addLine(page, canvas);
  const { lines } = await read(`/api/shots/${id}/jobs`);
  await send('post', `/api/shots/${id}/speech`, {
    requestId: crypto.randomUUID(),
    lines: [{ lineId: lines[0].lineId, fingerprint: lines[0].fingerprint }],
    scenario: 'success',
  });
  const settled = async () => {
    const { jobs } = await read(`/api/shots/${id}/jobs`);
    return jobs.every(({ status }: { status: string }) => status === 'succeeded');
  };
  await expect.poll(settled, SLOW).toBe(true);
  for (let index = 0; index < count; index += 1) {
    await submitVideo(page, canvas);
    await expect.poll(settled, SLOW).toBe(true);
  }
}

test('点开镜头看制作过程：听配音、看候选、选用；右边和卡片马上跟着变；再出几个要先看价格', async ({
  page,
}) => {
  test.slow();
  const canvas = await openCanvas(page, '制作过程', 1);
  await produce(page, canvas, 2);
  await page.reload();
  await card(page, 1).click();
  const steps = process(page);
  await expect(steps).toContainText('镜头 1 的制作过程');
  await expect(steps.getByRole('region', { name: '配音' })).toContainText('阿栀：你来了。');
  await steps.getByRole('button', { name: '播放：你来了。' }).click();
  await expect(steps.locator('audio')).toHaveCount(1);
  // 一次只放一个。
  await steps.getByRole('button', { name: '播放候选 1' }).click();
  await expect(steps.locator('audio')).toHaveCount(0);
  await expect(steps.getByLabel('候选 1的视频')).toBeVisible();
  await steps.getByRole('button', { name: '停下候选 1' }).click();
  await expect(steps.locator('video')).toHaveCount(0);

  await steps.getByRole('button', { name: '选用候选 1' }).click();
  await expect(steps.getByRole('button', { name: '取消选用候选 1' })).toBeVisible();
  await expect(card(page, 1)).toContainText('已选用');
  const scene = board(page).getByRole('region', { name: /^第 1 场/ });
  await expect(scene).toContainText('1 已选用');
  // 没选成时写在制作过程里，原来选用的不变。
  await page.route('**/selection', (route) => route.abort());
  await steps.getByRole('button', { name: '选用候选 2', exact: true }).click();
  await expect(steps.getByRole('alert')).toContainText('不确定有没有选用');
  await expect(steps.getByRole('button', { name: '取消选用候选 1' })).toBeVisible();
  await page.unroute('**/selection');

  // 再出几个：右边收起着也会展开，停在生成；点了才提交。
  let submitted = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/videos')) submitted += 1;
  });
  await page.getByRole('button', { name: '收起右边一栏' }).click();
  await expect(steps.getByRole('button', { name: '播放候选 1' })).toBeVisible();
  await steps.getByRole('button', { name: '再出几个' }).click();
  await expect(side(page, 1).getByRole('tab', { name: /^生成/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const generate = side(page, 1).getByRole('button', { name: /^生成视频，/ });
  await expect(generate).toBeInViewport({ ratio: 0.99 });
  expect(submitted).toBe(0);
  await generate.click();
  await expect(steps.getByRole('region', { name: '候选' })).toContainText('1 个正在做');
  await expect(steps.getByRole('button', { name: '播放候选 3' })).toBeVisible(SLOW);
  expect(submitted).toBe(1);
  await steps.getByRole('button', { name: '收起制作过程' }).click();
  await expect(process(page)).toHaveCount(0);
  // 焦点回到镜头上。从里面按 Esc 也一样。
  await expect(card(page, 1)).toBeFocused();
  await page.keyboard.press('Enter');
  await steps.getByRole('button', { name: '再出几个' }).focus();
  await page.keyboard.press('Escape');
  await expect(process(page)).toHaveCount(0);
  await expect(card(page, 1)).toBeFocused();
  await expect(selected(page)).toHaveCount(1);
});

test('右边写到一半时换镜头、点定稿、不选，都先问；留下的话写的还在；收起右边也不会丢', async ({
  page,
}) => {
  await openCanvas(page, '写到一半', 2);
  await card(page, 2).click();
  const action = side(page, 2).getByLabel('动作');
  await action.fill('写到一半的动作');
  await card(page, 3).click();
  await answer(page, '有未保存的修改', '留在这里');
  await expect(selected(page)).toHaveAccessibleName(/^镜头 2\b/);
  await expect(process(page)).toContainText('镜头 2 的制作过程');
  await expect(action).toHaveValue('写到一半的动作');
  await board(page)
    .getByRole('button', { name: /^旧站台/ })
    .click();
  await answer(page, '有未保存的修改', '留在这里');
  await expect(process(page)).toContainText('镜头 2 的制作过程');
  await page.getByRole('button', { name: '收起右边一栏' }).click();
  await expect(action).toBeHidden();
  await page.getByRole('button', { name: '展开右边一栏' }).click();
  await expect(action).toHaveValue('写到一半的动作');
  await side(page, 2).getByRole('button', { name: '保存' }).click();
  await expect(card(page, 2)).toContainText('写到一半的动作');
  await card(page, 3).click();
  await expect(side(page, 3).getByLabel('动作')).toHaveValue('第 3 个动作');
});

test('补齐一场和整集：按钮上写着多少钱，和报价框里的一致；提交之后画布跟着变', async ({ page }) => {
  await openCanvas(page, '补齐一场', 2);
  const scene = board(page).getByRole('region', { name: /^第 1 场/ });
  // 三个镜头都能出视频，各 2.50 元。
  await expect(scene.getByRole('button', { name: /^补齐\s*第 1 场/ })).toHaveText(
    '补齐第 1 场 · 7.50 元（模拟）',
  );
  const whole = board(page).getByRole('button', { name: /^补齐整集/ });
  await expect(whole).toHaveText('补齐整集 · 7.50 元（模拟）');
  await whole.click();
  await expect(page.getByRole('dialog', { name: '补齐整集' })).toContainText('预计 7.50 元');
  await page.keyboard.press('Escape');
  await scene.getByRole('button', { name: /^补齐\s*第 1 场/ }).click();
  const dialog = page.getByRole('dialog', { name: '补齐第 1 场' });
  await dialog.getByRole('button', { name: /^做 3 个视频，预计 7.50 元/ }).click();
  await expect(dialog.getByRole('status')).toContainText('3 个任务');
  await dialog.getByRole('button', { name: '关掉' }).click();
  await expect(card(page, 3)).toContainText('正在生成');
  // 正在做的另外算，和预演的图例一样。
  const overall = page.getByRole('region', { name: '进度', exact: true });
  await expect(overall).toContainText('生成中 3');
  await expect(overall).not.toContainText('还没有');
  await expect(scene).toContainText('3 待处理', SLOW);
  await expect(whole).toHaveCount(0);
});

test('有台词的分两步：配音好了，选中着镜头、收起右边都看得到接着生成视频；第一步选的几个候选还在', async ({
  page,
}) => {
  test.slow();
  const canvas = await openCanvas(page, '分两步', 1);
  await addLine(page, canvas);
  await page.reload();
  await card(page, 1).click();
  await page.getByRole('button', { name: /^补齐整集/ }).click();
  const dialog = page.getByRole('dialog', { name: '补齐整集' });
  await dialog.getByText('2 个', { exact: true }).click();
  await expect(dialog).toContainText('分两步：这次先配音');
  await expect(dialog).toContainText('出这 1 段的视频');
  // 另一个没有台词的，这次先不做。
  await dialog.getByRole('checkbox', { name: '镜头 2' }).uncheck();
  await dialog.getByRole('button', { name: /^做 1 句配音/ }).click();
  await expect(dialog).toContainText('还有第二步。配音好了之后不会自动出视频');
  await dialog.getByRole('button', { name: '关掉' }).click();
  // 选中着镜头，右边不是“下一步”；收起右边、刷新之后也一样，下面的按钮上都看得到。
  const fill = board(page).getByRole('button', {
    name: '配音好了，接着生成视频 · 10.00 元（模拟）',
  });
  await expect(fill).toBeInViewport({ ratio: 1, ...SLOW });
  await expect(selected(page)).toHaveAccessibleName(/^镜头 1\b/);
  await page.getByRole('button', { name: '收起右边一栏' }).click();
  await page.reload();
  await expect(fill).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: '展开右边一栏' }).click();
  await card(page, 1).focus();
  // 先收起制作过程，再不选。
  await page.keyboard.press('Escape');
  await expect(process(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(selected(page)).toHaveCount(0);
  const next = page
    .getByRole('region', { name: '下一步' })
    .getByRole('button', { name: /^配音好了，接着生成视频/ });
  await expect(next).toContainText('4 个视频 · 10.00 元（模拟）');
  await expect(next).toBeInViewport();

  // 只补齐这一场的，做法没有选过，还是默认的。
  await board(page).getByRole('button', { name: '看全部' }).click();
  await board(page)
    .getByRole('button', { name: /^补齐\s*第 1 场.* 5\.00 元/ })
    .click();
  const scene = page.getByRole('dialog', { name: '补齐第 1 场' });
  await expect(scene.getByRole('button', { name: /^做 2 个视频，预计 5\.00 元/ })).toBeEnabled();
  await expect(scene).not.toContainText('第一步选的');
  await scene.getByRole('button', { name: '关闭' }).click();

  await fill.click();
  await expect(dialog).toContainText('上面的做法是第一步选的，这次接着用，可以改');
  await expect(dialog).not.toContainText('分两步');
  await expect(dialog.getByRole('button', { name: /^做 4 个视频，预计 10\.00 元/ })).toBeEnabled();
  await dialog.getByRole('checkbox', { name: '镜头 2' }).uncheck();
  await dialog.getByRole('button', { name: /^做 2 个视频，预计 5\.00 元/ }).click();
  await dialog.getByRole('button', { name: '关掉' }).click();
  // 用上了就不再记着，剩下的又是默认的 1 个。
  await expect(
    board(page).getByRole('button', { name: '补齐整集 · 2.50 元（模拟）' }),
  ).toBeVisible();
});

test('配音好了之后又加了有台词的镜头：写补齐整集，不说配音好了，同一件事只说一遍', async ({
  page,
}) => {
  test.slow();
  const canvas = await openCanvas(page, '又加了台词', 2);
  await produce(page, canvas, 0);
  await addLine(page, canvas, 2);
  await page.reload();
  const steps = page.getByRole('region', { name: '下一步' });
  await expect(steps.getByRole('button', { name: /^补齐整集/ })).toContainText(
    '1 句配音、2 个视频 · 5.01 元（模拟）',
  );
  await expect(
    board(page).getByRole('button', { name: '补齐整集 · 5.01 元（模拟）' }),
  ).toBeInViewport({ ratio: 1 });
  await expect(steps).not.toContainText('配音好了');
  await expect(steps).not.toContainText('还没有配音');
});

test('1440×900 时，按钮不盖住画布；小地图盖住下一场的标题时让开，移开了就回来', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { episode, scene, send } = await openCanvas(page, '不遮挡', 6);
  const second = await send('post', `/api/episodes/${episode.id}/scenes`, {
    requestId: crypto.randomUUID(),
    locationId: scene.locationId,
    time: '清晨',
  });
  await send('post', `/api/scenes/${second.id}/shots`, { requestId: crypto.randomUUID() });
  await page.reload();
  const title = board(page)
    .getByRole('region', { name: /^第 2 场/ })
    .locator('header');
  const map = page.getByRole('img', { name: '小地图' });
  const pane = page.locator('.react-flow');
  const move = async (y: number) => {
    await card(page, 1).hover();
    await page.mouse.wheel(0, y);
  };
  const bottomOf = async (one: ReturnType<Page['locator']>) => {
    const box = await one.boundingBox();
    if (!box) throw new Error('量不到');
    return box.y + box.height;
  };
  // 把第 2 场的标题移到画布最下面，正好是小地图的位置。
  await move(2 * ((await bottomOf(title)) - (await bottomOf(pane)) + 40));
  await expect(map).toBeHidden();
  // 标题右边的按钮点得到，没有别的东西盖着。
  await title.getByRole('button', { name: /第 2 场/ }).click();
  await expect(page.getByRole('dialog', { name: '补齐第 2 场' })).toBeVisible();
  await page.keyboard.press('Escape');
  const toolbar = await page.locator('.canvas-dock').boundingBox();
  expect(toolbar?.y).toBeGreaterThanOrEqual((await bottomOf(pane)) - 1);
  await move(-2000);
  await expect(map).toBeVisible();
});

test('等人处理的镜头在右下角时，小地图让开，“去处理”点得到', async ({ page }) => {
  test.slow();
  await page.setViewportSize({ width: 1440, height: 900 });
  const canvas = await openCanvas(page, '小地图让开', 11);
  // 最右边一列、最下面的那个，移一下就在小地图的下面。
  const places = await Promise.all(
    canvas.shots.map(async (_, index) => {
      const box = await card(page, index + 1).boundingBox();
      return Math.round(box?.x ?? 0) * 10_000 + (box?.y ?? 0);
    }),
  );
  const at = places.indexOf(Math.max(...places));
  await submitVideo(page, { ...canvas, shots: [canvas.shots[at]] }, 'submit_timeout');
  await page.reload();
  const attend = board(page).getByRole('link', { name: /^去处理/ });
  await expect(attend).toBeVisible(SLOW);
  const map = page.getByRole('img', { name: '小地图' });
  // 让开时只是看不见，位置照样量得到。
  const corner = await page.locator('.react-flow__minimap').boundingBox();
  const target = await attend.boundingBox();
  if (!target || !corner) throw new Error('量不到');
  // 移到小地图的正下面。
  await card(page, 1).hover();
  await page.mouse.wheel(0, target.y - corner.y - 40);
  await expect(map).toBeHidden();
  const isReachable = () =>
    attend.evaluate((one) => {
      const { left, top, width, height } = one.getBoundingClientRect();
      return one.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    });
  await expect.poll(isReachable).toBe(true);
  await page.mouse.wheel(0, 2000);
  await expect(map).toBeVisible();
});

test('1280×720 竖屏、开着抽屉：展开之后不用再移，就看得到“选用”', async ({ page }) => {
  test.slow();
  await page.setViewportSize({ width: 1280, height: 720 });
  const canvas = await openCanvas(page, '矮窗口', 6);
  await produce(page, canvas, 1);
  await page.reload();
  await drawerTab(page, '整集预演').click();
  await card(page, 1).click();
  await expect(process(page).getByRole('button', { name: '选用候选 1' })).toBeInViewport({
    ratio: 0.99,
  });
});

test('没有读到报价时，补齐的按钮还在，只是不写金额，照样能打开', async ({ page }) => {
  await page.route('**/api/batches/quote', (route) => route.abort());
  await openCanvas(page, '没有报价', 1);
  const whole = board(page).getByRole('button', { name: /^补齐整集/ });
  await expect(whole).toHaveText('补齐整集');
  await expect(board(page).getByRole('button', { name: /^补齐\s*第 1 场/ })).toBeVisible();
  await page.unroute('**/api/batches/quote');
  await whole.click();
  await expect(page.getByRole('dialog', { name: '补齐整集' })).toContainText('预计 5.00 元');
  await page.keyboard.press('Escape');
  await comeBack(page);
  await expect(whole).toHaveText('补齐整集 · 5.00 元（模拟）');
});

test('双击下面几行的镜头也去分镜页，不会点到别处', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { url } = await openCanvas(page, '双击下面', 14);
  for (const number of [7, 10]) {
    const box = await card(page, number).boundingBox();
    if (!box) throw new Error('看不见这个镜头');
    const at = [box.x + 40, box.y + Math.min(20, box.height / 2)] as const;
    await page.mouse.click(...at);
    // 人的双击没有那么快。
    await page.waitForTimeout(200);
    await page.mouse.click(...at, { clickCount: 2 });
    await expect(page.getByRole('heading', { level: 1, name: `镜头 ${number}` })).toBeVisible();
    // 回来时停在这个镜头，展开的制作过程也看得全。
    await page.goBack();
    await expect(process(page)).toBeInViewport({ ratio: 0.99 });
    await page.goto(url);
    await expect(card(page, 1)).toBeInViewport({ ratio: 0.99 });
  }
});

test('制作过程和整集预演不会一起出声；移到看不见的地方就停下；从下一步过来直接展开', async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 1280, height: 860 });
  const canvas = await openCanvas(page, '一起出声', 12);
  await page.getByRole('button', { name: /个镜头可以生成视频了/ }).click();
  await expect(process(page)).toBeVisible();
  await produce(page, canvas, 1);
  await page.goto(`${canvas.url}?shot=${canvas.shots[0].id}`);
  const steps = process(page);
  const candidate = steps.locator('video');
  const preview = page.getByRole('region', { name: '整集预演' });
  await drawerTab(page, '整集预演').click();
  await steps.getByRole('button', { name: '播放候选 1' }).click();
  await expect(candidate).toHaveCount(1);
  await preview.getByRole('button', { name: '播放', exact: true }).click();
  await expect(preview.getByRole('button', { name: '暂停' })).toBeVisible();
  await expect(candidate).toHaveCount(0);
  await expect(steps.getByRole('button', { name: '播放候选 1' })).toBeVisible();
  await steps.getByRole('button', { name: '播放候选 1' }).click();
  await expect(preview.getByRole('button', { name: '播放', exact: true })).toBeVisible();
  await expect(candidate).toHaveCount(1);

  // 右边的配音也一样，两个方向都停。
  const wave = (action: '播放' | '暂停') =>
    side(page, 1).getByRole('button', { name: `${action}配音候选 1：你来了。` });
  await wave('播放').click();
  await expect(wave('暂停')).toBeVisible();
  await expect(candidate).toHaveCount(0);
  await steps.getByRole('button', { name: '播放：你来了。' }).click();
  await expect(steps.locator('audio')).toHaveCount(1);
  await expect(wave('播放')).toBeVisible();
  await wave('播放').click();
  await expect(steps.locator('audio')).toHaveCount(0);

  await preview.getByRole('button', { name: '收起' }).click();
  await steps.getByRole('button', { name: '播放：你来了。' }).click();
  await expect(steps.locator('audio')).toHaveCount(1);
  await steps.getByRole('button', { name: '播放候选 1' }).click();
  await expect(candidate).toHaveCount(1);
  await card(page, 1).hover();
  await page.mouse.wheel(0, 2500);
  await expect(steps).not.toBeInViewport();
  // 视频有 5 秒，不是自己放完的。
  await expect(candidate).toHaveCount(0, { timeout: 2000 });
});

test('候选多的时候，最右边的不会被小地图盖住；收起制作过程，小地图就回来', async ({ page }) => {
  test.slow();
  await page.setViewportSize({ width: 1440, height: 900 });
  const canvas = await openCanvas(page, '四个候选', 1);
  await produce(page, canvas, 4);
  await page.reload();
  const map = page.getByRole('img', { name: '小地图' });
  await expect(map).toBeVisible();
  await card(page, 1).click();
  const last = process(page).getByRole('button', { name: '选用候选 1', exact: true });
  await expect(page.getByRole('region', { name: '整集预演' })).toBeVisible();
  await expect(map).toBeHidden();
  await last.click();
  await expect(process(page).getByRole('button', { name: '取消选用候选 1' })).toBeVisible();
  await process(page).getByRole('button', { name: '收起制作过程' }).click();
  await expect(map).toBeVisible();
});

test('整集预演在下面：点一格就选中那个镜头；播放时选中的镜头和付费按钮都不变', async ({ page }) => {
  await openCanvas(page, '画布预演', 2);
  await drawerTab(page, '整集预演').click();
  const preview = page.getByRole('region', { name: '整集预演' });
  await card(page, 2).click();
  await expect(preview).toContainText('镜头 2');
  await preview.getByRole('button', { name: '下一个镜头' }).click();
  await expect(selected(page)).toHaveAccessibleName(/^镜头 3\b/);
  await preview.getByRole('button', { name: '上一个镜头' }).click();
  await preview.getByRole('button', { name: '上一个镜头' }).click();
  await expect(selected(page)).toHaveAccessibleName(/^镜头 1\b/);
  await page.getByRole('tab', { name: '生成' }).click();
  const generate = page.getByRole('button', { name: /^生成视频，/ });
  await expect(generate).toBeVisible();
  const before = await generate.elementHandle();
  await preview.getByRole('button', { name: '播放', exact: true }).click();
  await expect(card(page, 2)).toContainText('正在放', { timeout: 15_000 });
  await expect(selected(page)).toHaveAccessibleName(/^镜头 1\b/);
  // 还是原来那个按钮，没有重新画过。
  expect(await before?.evaluate((button) => button.isConnected)).toBe(true);
  await preview.getByRole('button', { name: '暂停' }).click();
  await expect(card(page, 2)).not.toContainText('正在放');
  await expect(selected(page)).toHaveAccessibleName(/^镜头 1\b/);
  await preview.getByRole('button', { name: '收起' }).click();
  await expect(preview).toHaveCount(0);
  await page.reload();
  await expect(drawerTab(page, '整集预演')).toHaveAttribute('aria-pressed', 'false');
});

test('合成一段的镜头挪不动时，直接去右边拆开；拆开之后就能挪，没保存的先请人保存', async ({
  page,
}) => {
  const { shots, send } = await openCanvas(page, '画布拆开', 2);
  await send('post', '/api/segments/regroup', {
    segments: shots.slice(0, 2).map(({ segment }) => segment.id),
    groups: [shots.slice(0, 2).map(({ id }) => id)],
  });
  await page.reload();
  await card(page, 2).click();
  await page.getByLabel('动作').fill('还没有保存');
  await page.getByRole('button', { name: '收起右边一栏' }).click();
  await card(page, 2).focus();
  await page.keyboard.press('Alt+ArrowRight');
  const notice = page.getByRole('alert').filter({ hasText: '没有移动。镜头 1、2 合成了一段' });
  await expect(notice).toBeInViewport();
  // 已经在镜头 2 上，不用换到镜头 1，写到一半的也就不用问。
  await notice.getByRole('button', { name: '去拆开镜头 1、2' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(selected(page)).toHaveAccessibleName(/^镜头 2\b/);
  await expect(page.getByLabel('动作')).toHaveValue('还没有保存');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled();

  await card(page, 2).focus();
  await page.keyboard.press('Alt+ArrowRight');
  await notice.getByRole('button', { name: '去拆开镜头 1、2' }).click();
  await expect(notice).toHaveCount(0);
  const box = page.getByRole('region', { name: '和谁一起生成' });
  await expect(box).toBeInViewport();
  await expect(box).toBeFocused();
  await box.getByRole('button', { name: '拆开，每个镜头一段' }).click();
  await page
    .getByRole('dialog', { name: '拆开镜头 1、2' })
    .getByRole('button', { name: '拆开镜头 1、2' })
    .click();
  await expect(box).toContainText('这个镜头自己一段');
  await expect(board(page)).not.toContainText('合成一段生成');
  await card(page, 2).focus();
  await page.keyboard.press('Alt+ArrowRight');
  await answer(page, '把镜头 2 移到镜头 3 后面？', '移动');
  await expect.poll(() => order(page)).toBe('1 3 2');
});

test('窗口很矮时用 Tab 走到看不见的定稿，画布会移过去；小图没读到，网好了自己再试', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 400 });
  await page.route('**/thumbnail?*', (route) => route.abort());
  await openCanvas(page, '矮窗口', 1);
  const place = board(page).getByRole('button', { name: /^旧站台/ });
  await expect(place).not.toBeInViewport({ ratio: 0.5 });
  await board(page)
    .getByRole('button', { name: /^阿栀 · 校服/ })
    .focus();
  await page.keyboard.press('Tab');
  await expect(place).toBeFocused();
  await expect(place).toBeInViewport({ ratio: 0.99 });
  await expect(place.locator('img')).toHaveCount(0);
  await page.unroute('**/thumbnail?*');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(place.locator('img')).toHaveJSProperty('naturalWidth', 600);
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
  await expect(page.getByRole('banner')).toContainText('第 1 集 · 第一夜');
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

const PREVIZ = `const a = person('阿栀', { color: 'orange' })
a.walk([0, 2], [1, 0])
camera(1, { look: a })`;
/** 卡片上白模的标记，编号是这一段的全部镜头。 */
const previzMark = (page: Page, numbers: string) =>
  board(page).getByRole('link', { name: new RegExp(`^镜头 ${numbers} 的白模`) });

test('有白模的镜头上有标记，agent 写好、去掉时跟着变；点它直接打开白模，不选中也不拖动镜头', async ({
  page,
}) => {
  const { url, shots, send } = await openCanvas(page, '画布上的白模', 2);
  const marks = board(page).locator('.canvas-shot-previz');
  await expect(marks).toHaveCount(0);
  const { height } = (await card(page, 2).boundingBox()) ?? {};
  await savePreviz(page, shots[1].id, PREVIZ);
  await expect(previzMark(page, '2')).toHaveText('白模');
  await expect(marks).toHaveCount(1);
  await expect(card(page, 2)).toHaveAccessibleName(/有白模/);
  expect((await card(page, 2).boundingBox())?.height).toBe(height);

  // 按住它拖，镜头不动，也不问要不要移动。
  const box = await previzMark(page, '2').boundingBox();
  if (!box) throw new Error('没有标记');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 260, box.y + 20, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(await order(page)).toBe('1 2 3');
  await expect(selected(page)).toHaveCount(0);

  await previzMark(page, '2').click();
  await expect(page).toHaveURL(new RegExp(`/shots/${shots[1].id}#previz$`));
  await expect(page.getByRole('region', { name: '白模第 1 版' })).toBeVisible();
  await page.goBack();
  await expect(previzMark(page, '2')).toBeVisible();
  await expect(selected(page)).toHaveCount(0);

  // 时长改过之后不能用，写明原因。
  const { version } = await (await page.request.get(`/api/shots/${shots[1].id}`)).json();
  const saveId = crypto.randomUUID();
  await send('patch', `/api/shots/${shots[1].id}`, { version, saveId, durationMs: 7000 });
  await expect(previzMark(page, '2')).toHaveText('白模对不上');
  await expect(previzMark(page, '2')).toHaveAccessibleName(/白模是 5 秒，这一段现在是 7 秒/);
  await previzMark(page, '2').hover();
  await expect(page.locator('.tooltip')).toContainText('白模是 5 秒，这一段现在是 7 秒');

  // 只用键盘：走到这个镜头，再按 Tab。
  await card(page, 1).focus();
  await page.keyboard.press('ArrowRight');
  await expect(card(page, 2)).toBeFocused();
  // 焦点先到，选中的晚一点才换过来，标记这时才能用 Tab 走到。
  await expect(card(page, 2)).toHaveAttribute('tabindex', '0');
  await page.keyboard.press('Tab');
  await expect(previzMark(page, '2')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#previz$/);

  await page.goto(url);
  await expect(previzMark(page, '2')).toBeVisible();
  const { segment } = await (await page.request.get(`/api/shots/${shots[1].id}`)).json();
  const { current } = await (await page.request.get(`/api/segments/${segment.id}/previz`)).json();
  await send('post', `/api/segments/${segment.id}/previz/choice`, {
    previzId: null,
    replaces: current.id,
  });
  await expect(marks).toHaveCount(0);
});

test('合成一段的镜头，白模的标记只放一个，写明是哪几个镜头的', async ({ page }) => {
  const { shots, send } = await openCanvas(page, '画布上整段的白模', 2);
  const [first, second] = shots;
  await send('post', '/api/segments/regroup', {
    segments: [first.segment.id, second.segment.id],
    groups: [[first.id, second.id]],
  });
  await savePreviz(page, first.id, `${PREVIZ}\ncamera(2, { look: a, angle: 60 })`);
  await expect(previzMark(page, '1、2')).toBeVisible();
  await expect(board(page).locator('.canvas-shot-previz')).toHaveCount(1);
  await expect(card(page, 2)).toHaveAccessibleName(/和镜头 1 合成一段.*有白模/);
  await expect(card(page, 3)).not.toHaveAccessibleName(/白模/);
  await previzMark(page, '1、2').click();
  await expect(page.getByText('镜头 1、2 合成了一段，白模是整段的')).toBeVisible();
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
    // 一个在画面上，一个还没有画面、又对不上。
    await savePreviz(page, canvas.shots[0].id, PREVIZ);
    await savePreviz(page, canvas.shots[1].id, PREVIZ);
    const { version } = await (await page.request.get(`/api/shots/${canvas.shots[1].id}`)).json();
    await canvas.send('patch', `/api/shots/${canvas.shots[1].id}`, {
      version,
      saveId: crypto.randomUUID(),
      durationMs: 7000,
    });
    await page.reload();
    await expect(previzMark(page, '2')).toHaveText('白模对不上');
    await expect(card(page, 1)).toHaveAccessibleName(/1 个候选/, SLOW);
    await expect(card(page, 1).locator('img')).toHaveJSProperty('complete', true);
    await check(page, '总览');
    await card(page, 1).click();
    await expect(process(page).getByRole('button', { name: '播放候选 1' })).toBeVisible();
    await check(page, '选中镜头，展开制作过程');
    await board(page)
      .getByRole('button', { name: /^阿栀 · 校服/ })
      .click();
    await expect(page.getByRole('region', { name: '阿栀 · 校服' })).toBeVisible();
    await check(page, '选中定稿');
    // 抽屉打开之后，第一行的卡片也要看得全，不被截掉一截。
    await page.setViewportSize({ width: 1440, height: 1000 });
    await submitVideo(page, canvas, 'submit_timeout');
    await page.reload();
    await expect(drawerTab(page, '任务')).toContainText('等你处理', SLOW);
    await drawerTab(page, '整集预演').click();
    await expect(page.getByRole('region', { name: '整集预演' })).toContainText('0:00');
    await check(page, '预演');
    await drawerTab(page, '任务').click();
    const drawer = page.getByRole('region', { name: '任务' });
    await expect(drawer.getByRole('region', { name: '处理状态不明' })).toBeVisible();
    await check(page, '抽屉');
    await page.getByRole('button', { name: '操作方法' }).click();
    await expect(page.getByRole('dialog', { name: '操作方法' })).toBeVisible();
    await check(page, '操作方法', { popup: true });
  });
}
