/// <reference lib="dom" />
import { type BrowserContext, expect, type Page, type Request, test } from '@playwright/test';
import { buildEpisode } from './episode.ts';
import { at, play, stills, strip } from './preview.ts';
import { card, count, openScript, saved } from './script.ts';
import {
  answer,
  createLook,
  createWork,
  listedShot,
  loseNextResponse,
  openReadyShot,
  openTab,
  signIn,
  workCard,
} from './support.ts';

/**
 * 别的窗口改了，这里不用回来、不用刷新，一两秒内就变；写到一半的、正在拖的、正在放的都不动。
 * 断开时照旧，由别的测试用 stayBehind 检查。
 */
const SOON = { timeout: 2500 };

/** 另一个浏览器，和这一个互不相通，只能经过服务知道对方改了什么。 */
async function anotherBrowser(page: Page): Promise<Page> {
  const browser = page.context().browser();
  if (!browser) throw new Error('没有浏览器');
  const context = await browser.newContext({ storageState: await page.context().storageState() });
  return context.newPage();
}
/** 等页面连上，之后变了才会马上知道。 */
const connected = (page: Page) =>
  page.waitForResponse((response) => response.url().includes('/api/changes'));
async function openLive(page: Page, path: string) {
  const ready = connected(page);
  await page.goto(path);
  await ready;
}
const read = async <T>(page: Page, url: string): Promise<T> => (await page.request.get(url)).json();

test('两个窗口互相改：镜头、列表和画布都马上变，焦点和滚动的位置不变', async ({ page }) => {
  const { shotId, episodeId, addShot } = await openReadyShot(page, { name: '互相改' });
  await addShot({ action: '第二个镜头' });
  const other = await anotherBrowser(page);
  await openLive(other, `/shots/${shotId}`);
  await openLive(page, `/shots/${shotId}`);
  const action = (at: Page) => at.getByLabel('动作');
  const save = (at: Page) => at.getByRole('button', { name: '保存', exact: true }).click();
  await expect(action(page)).toHaveValue('抬起伞沿');

  const pane = page.locator('.inspector');
  await pane.evaluate((one) => one.scrollTo(0, 120));
  const focused = page.getByRole('tab', { name: /^画面和台词/ });
  await focused.focus({});
  const scrolled = await pane.evaluate((one) => one.scrollTop);
  await action(other).fill('对面写的');
  await save(other);
  await expect(action(page)).toHaveValue('对面写的', SOON);
  await expect(listedShot(page, 1)).toContainText('对面写的', SOON);
  await expect(focused).toBeFocused();
  expect(await pane.evaluate((one) => one.scrollTop)).toBe(scrolled);

  await action(page).fill('这边写的');
  await save(page);
  await expect(action(other)).toHaveValue('这边写的', SOON);

  await openLive(other, `/episodes/${episodeId}`);
  const shot = other.locator(`[data-shot="${shotId}"]`);
  await expect(shot).toContainText('这边写的');
  await action(page).fill('画布上也看得到');
  await save(page);
  await expect(shot).toContainText('画布上也看得到', SOON);
  await other.context().close();
});

test('写到一半的不会被盖掉，保存时照常提示冲突', async ({ page }) => {
  const { shotId, change } = await openReadyShot(page, { name: '写到一半' });
  await openLive(page, `/shots/${shotId}`);
  const action = page.getByLabel('动作');
  await action.fill('写到一半');
  await change(`/api/shots/${shotId}`, 2, { action: '别处改的' });
  await expect(listedShot(page, 1)).toContainText('别处改的', SOON);
  await expect(action).toHaveValue('写到一半');
  await expect(action).toBeFocused();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('动作：别处改的');
});

test('价格在别处变了：付费按钮马上停住，写明刚才和现在的价格', async ({ page }) => {
  const { shotId, change, send } = await openReadyShot(page, { name: '马上停住' });
  const { segment } = await read<{ segment: { id: string } }>(page, `/api/shots/${shotId}`);
  const { modelChoice } = await read<{ modelChoice: { own: string | null } }>(
    page,
    `/api/segments/${segment.id}/preview`,
  );
  await send('post', `/api/segments/${segment.id}/video-model`, {
    videoModel: 'magi-2',
    replaces: modelChoice.own,
  });
  await openLive(page, `/shots/${shotId}`);
  await openTab(page, '生成');
  const pay = page.getByRole('button', { name: /^花 .* 生成视频/ });
  await expect(pay).toBeEnabled();
  await change(`/api/shots/${shotId}`, 2, { durationMs: 10_000 });
  await expect(page.getByRole('button', { name: '按现在的价格' })).toBeVisible(SOON);
  await expect(pay).toBeDisabled();
  await expect(page.getByRole('region', { name: '生成视频' }).locator('.price-hold')).toContainText(
    '价格或要做的内容刚刚变了',
  );
});

test('补齐的报价框开着时别处改了：付费按钮马上停住，写明变了什么；关掉再开照常', async ({
  page,
}) => {
  const { shotId, episodeId, workId, change, addShot, send } = await openReadyShot(page, {
    name: '报价框开着',
  });
  await addShot();
  const { version } = await read<{ version: number }>(page, `/api/works/${workId}`);
  const saveId = crypto.randomUUID();
  await send('patch', `/api/works/${workId}`, { version, saveId, videoModel: 'magi-2' });
  await openLive(page, `/episodes/${episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  const dialog = page.getByRole('dialog', { name: '补齐整集' });
  const pay = dialog.getByRole('button', { name: /^花 3\.00 元/ });
  await expect(pay).toBeEnabled();
  await change(`/api/shots/${shotId}`, 2, { durationMs: 10_000 });
  await expect(dialog.getByRole('button', { name: '按现在的价格' })).toBeVisible(SOON);
  await expect(dialog.getByRole('button', { name: /^花 4\.50 元/ })).toBeDisabled();
  await dialog.getByRole('button', { name: '按现在的价格' }).click();
  await expect(dialog.getByRole('button', { name: /^花 4\.50 元/ })).toBeEnabled();
});

test('首页、设定、造型、作品设置和生成记录也一样', async ({ page }) => {
  const other = await anotherBrowser(page);
  await signIn(page);
  await createLook(page, '各页都变');
  const lookPath = new URL(page.url()).pathname;
  const look = await read<{ version: number; work: { id: string } }>(page, `/api${lookPath}`);
  const headers = { origin: new URL(page.url()).origin };
  const patch = async (url: string, data: object) => {
    const { version } = await read<{ version: number }>(page, url);
    const body = { version, saveId: crypto.randomUUID(), ...data };
    const response = await page.request.patch(url, { headers, data: body });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await openLive(page, lookPath);
  await patch(`/api${lookPath}`, { description: '灰色大衣' });
  await expect(page.getByLabel(/^外观描述/)).toHaveValue('灰色大衣', SOON);

  await openLive(page, `/works/${look.work.id}/settings`);
  await patch(`/api${lookPath}`, { name: '冬装' });
  await expect(page.getByRole('link', { name: '冬装' })).toBeVisible(SOON);

  await openLive(page, `/works/${look.work.id}`);
  await openLive(other, '/works');
  await expect(workCard(other, '各页都变')).toBeVisible();
  await patch(`/api/works/${look.work.id}`, { name: '改过名字了' });
  await expect(page.getByLabel('名称', { exact: true })).toHaveValue('改过名字了', SOON);
  await expect(workCard(other, '改过名字了')).toBeVisible({ timeout: 4000 });

  await openLive(page, `/works/${look.work.id}/jobs`);
  await expect(page.getByRole('region', { name: '设置预算上限' })).toBeVisible();
  await patch(`/api/works/${look.work.id}`, { budgetLimitCents: 12_300 });
  await expect(page.getByRole('main')).toContainText('123.00 元', SOON);
  await other.context().close();
});

test('拆分稿：别处改的马上看得到；没收到确认的回答时，页面自己发现已经建好了', async ({ page }) => {
  const { url } = await openScript(page, '拆分稿跟着变');
  await openLive(page, url);
  const other = await anotherBrowser(page);
  await openLive(other, url);
  const before = await count(page);
  await card(other, 1).click();
  await other.getByRole('button', { name: '和下一个合并' }).click();
  await saved(other);
  await expect.poll(() => count(page), SOON).toBe(before - 1);
  // 那是别处做的，这里不能撤掉，只说明原因。
  await page.getByRole('button', { name: /^撤销/ }).click();
  await expect(page.getByText('不是在这个页面里做的')).toBeInViewport();
  expect(await count(page)).toBe(before - 1);
  // 接着在这边改，不会冲突。
  await card(page, 1).click();
  await page.getByRole('button', { name: '和下一个合并' }).click();
  await saved(page);
  await expect(page.getByRole('alert')).toHaveCount(0);

  await loseNextResponse(page, '**/api/breakdowns/*/confirm', 'POST');
  await page.getByRole('button', { name: '确认，去做设定' }).click();
  await expect(
    page.getByRole('heading', { name: '已经确认，镜头建好了' }).or(page.getByText('都已定稿')),
  ).toBeVisible();
  await expect(other.getByRole('heading', { name: '已经确认，镜头建好了' })).toBeVisible(SOON);
  await other.context().close();
});

test('空的剧本页上正粘贴着，别处先导入了一份：写的还在；别处再导入，也不会自己换到那一份', async ({
  page,
}) => {
  await signIn(page);
  await createWork(page, '别处先导入');
  const workId = new URL(page.url()).pathname.split('/')[2];
  const importElsewhere = async (text: string) => {
    const response = await page.request.post(`/api/works/${workId}/scripts`, {
      headers: { origin: new URL(page.url()).origin },
      data: { requestId: crypto.randomUUID(), name: '', text },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await openLive(page, `/works/${workId}/script`);
  await page.getByRole('button', { name: '导入剧本' }).click();
  const dialog = page.getByRole('dialog', { name: '导入剧本' });
  await dialog.getByRole('button', { name: '粘贴文字' }).click();
  const text = dialog.getByLabel('剧本', { exact: true });
  await text.fill('写到一半的剧本');
  await importElsewhere('第1集 先来的\n1-1 菜市场 日 外\n清晨的菜市场。');
  await expect(page.getByText('清晨的菜市场。')).toBeAttached(SOON);
  await expect(text).toHaveValue('写到一半的剧本');
  await dialog.getByRole('button', { name: '关闭' }).click();
  await answer(page, '粘贴的内容还没有导入', '不要了');

  const list = page.waitForResponse((response) => response.url().endsWith('/scripts'));
  await importElsewhere('第1集 后来的\n1-1 天台 夜 外\n风很大。');
  await list;
  await page.waitForTimeout(500);
  await expect(page.getByText('清晨的菜市场。')).toBeVisible();
});

test('正写着时别处确认了、删掉了：写的都不会突然没有', async ({ page }) => {
  const { url } = await openScript(page, '写着时确认');
  await openLive(page, url);
  await card(page, 1).click();
  await page.getByRole('button', { name: '改写' }).click();
  const form = page.getByRole('form', { name: /^改写镜头/ });
  await form.getByLabel('动作').fill('写到一半的动作');
  const other = await anotherBrowser(page);
  await openLive(other, url);
  const noticed = page.waitForResponse((one) => /script-episodes\/[^/]+$/.test(one.url()));
  await other.getByRole('button', { name: '确认，去做设定' }).click();
  await expect(other).toHaveURL(/\/settings$/);
  await noticed;
  await page.waitForTimeout(500);
  await expect(form.getByLabel('动作')).toHaveValue('写到一半的动作');
  await form.getByRole('button', { name: '改好了' }).click();
  await expect(page.getByText(/写到一半的动作/).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: '已经确认，镜头建好了' })).toBeVisible();
  await other.context().close();

  const { episodeId, shotId } = await openReadyShot(page, { name: '写着时删掉' });
  await openLive(page, `/episodes/${episodeId}?shot=${shotId}`);
  const action = page.getByLabel('动作');
  await action.fill('还没有存的');
  const removed = await page.request.delete(`/api/shots/${shotId}`, {
    headers: { origin: new URL(page.url()).origin },
  });
  expect(removed.ok()).toBe(true);
  await expect(page.getByText('这个镜头刚在别处删掉了')).toBeVisible(SOON);
  await expect(action).toHaveValue('还没有存的');
});

test('正拖着镜头时画布不变，松开之后才换成新的', async ({ page }) => {
  const { episodeId, shotId, change, addShot } = await openReadyShot(page, { name: '拖着的时候' });
  await addShot();
  await openLive(page, `/episodes/${episodeId}`);
  const shot = page.locator(`[data-shot="${shotId}"]`);
  await expect(shot).toContainText('抬起伞沿');
  // 按下之前焦点在别处：它失去焦点，不算松开了鼠标。
  await page
    .getByLabel('动作')
    .or(page.getByRole('link', { name: '设定' }))
    .first()
    .focus();
  const box = await shot.boundingBox();
  if (!box) throw new Error('看不到镜头');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 10, { steps: 5 });
  const canvasRead = page.waitForResponse((response) => response.url().endsWith('/canvas'));
  await change(`/api/shots/${shotId}`, 2, { action: '拖的时候改的' });
  await canvasRead;
  await page.waitForTimeout(500);
  await expect(shot).toContainText('抬起伞沿');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(shot).toContainText('拖的时候改的', SOON);
});

test('正在放整集预演时别处改了：不停下，由人决定什么时候换上', async ({ page }) => {
  const { change, shotIds } = await buildEpisode(page, '放着的时候', stills(20, 20));
  await openLive(page, `/shots/${shotIds[0]}`);
  await play(page).click();
  await at(page, 1);
  await change(`/api/shots/${shotIds[0]}`, 2, { action: '放的时候改的' });
  await expect(strip(page).getByRole('button', { name: '换上新的' })).toBeVisible(SOON);
  await expect(strip(page).getByRole('button', { name: '暂停', exact: true })).toBeVisible();
  await expect(strip(page).locator('.preview-slot.front')).not.toContainText('放的时候改的');
});

/** 让页面以为自己看不见了，或者又看得见了。 */
const setVisible = (page: Page, visible: boolean) =>
  page.evaluate(
    (state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    },
    visible ? 'visible' : 'hidden',
  );
/** 现在开着几个收变化的连接。 */
function countStreams(context: BrowserContext) {
  const open = new Set<Request>();
  const isStream = (url: string) => url.includes('/api/changes');
  context.on('request', (request) => isStream(request.url()) && open.add(request));
  context.on('requestfailed', (request) => open.delete(request));
  context.on('requestfinished', (request) => open.delete(request));
  // 关掉的页面，连接已经跟着断了，但不一定再说一声。
  return () => [...open].filter((request) => !request.frame().page().isClosed()).length;
}

test('看不见的标签页断开，别处改了也不读；回来时补读', async ({ page }) => {
  const { shotId, change } = await openReadyShot(page, { name: '看不见' });
  const streams = countStreams(page.context());
  await openLive(page, `/shots/${shotId}`);
  await expect(page.getByLabel('动作')).toHaveValue('抬起伞沿');
  expect(streams()).toBe(1);
  await setVisible(page, false);
  await expect.poll(streams).toBe(0);
  const requests: string[] = [];
  page.on('request', (request) => {
    // 刚打开时的图片可能这时才开始下载。
    if (/\/api\/(?!media)/.test(request.url())) requests.push(request.url());
  });
  await change(`/api/shots/${shotId}`, 2, { action: '看不见时改的' });
  await page.waitForTimeout(1500);
  expect(requests).toEqual([]);
  const ready = connected(page);
  await setVisible(page, true);
  await expect(page.getByLabel('动作')).toHaveValue('看不见时改的', SOON);
  await ready;
  await change(`/api/shots/${shotId}`, 3, { action: '回来之后改的' });
  await expect(page.getByLabel('动作')).toHaveValue('回来之后改的', SOON);
});

test('同时开着 8 个窗口：一共只用一个连接，每个都马上变；关掉那一个，别的接着连', async ({
  page,
  context,
}) => {
  test.slow();
  const { shotId, change } = await openReadyShot(page, { name: '八个窗口' });
  const streams = countStreams(context);
  await openLive(page, `/shots/${shotId}`);
  const others: Page[] = [];
  for (let count = 0; count < 7; count += 1) {
    const other = await context.newPage();
    // 连接占满了的话，后面几个会一直打不开。
    await other.goto(`/shots/${shotId}`, { timeout: 10_000 });
    await expect(other.getByLabel('动作')).toHaveValue('抬起伞沿');
    others.push(other);
  }
  expect(streams()).toBe(1);
  await change(`/api/shots/${shotId}`, 2, { action: '八个都看得到' });
  for (const one of [page, ...others]) {
    await expect(one.getByLabel('动作')).toHaveValue('八个都看得到', { timeout: 5000 });
  }
  const next = context.waitForEvent('response', (one) => one.url().includes('/api/changes'));
  await page.close();
  await next;
  expect(streams()).toBe(1);
  await change(`/api/shots/${shotId}`, 3, { action: '换了一个连着' });
  for (const one of others) {
    await expect(one.getByLabel('动作')).toHaveValue('换了一个连着', { timeout: 5000 });
  }
});

test('告诉服务主人在看哪部作品、哪一集、哪个镜头和标签', async ({ page }) => {
  const { workId, episodeId, shotId } = await openReadyShot(page, { name: '在看哪里' });
  const told = (matches: (place: Record<string, unknown> | null) => boolean) =>
    page.waitForRequest((request) => {
      if (!request.url().endsWith('/api/viewing')) return false;
      return matches(request.postDataJSON().place);
    });
  const opened = told((place) => place?.shotId === shotId && place.tab === 'content');
  await page.goto(`/shots/${shotId}`);
  const own = { path: `/shots/${shotId}`, workId, episodeId, shotId, tab: 'content' };
  await expect
    .poll(async () => (await opened).postDataJSON().place)
    .toMatchObject({ path: own.path, shotId });
  const generating = told((place) => place?.tab === 'generate');
  await openTab(page, '生成');
  const request = await generating;
  expect(request.postDataJSON().place).toEqual({ ...own, tab: 'generate' });
  expect((await request.response())?.status()).toBe(204);
  const settings = told((place) => place?.shotId === null);
  await page.goto(`/works/${workId}/settings`);
  await settings;
});
