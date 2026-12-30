/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES, theme } from './accessibility.ts';
import {
  answer,
  choose,
  createItem,
  createLook,
  createWork,
  fromShotMenu,
  listedShot,
  loseNextResponse,
  openFromMenu,
  openReadyShot,
  openStep,
  openTab,
  save,
  shotList,
  signIn,
  stayBehind,
} from './support.ts';
import { baseUrlOf } from './text-providers.ts';

const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const SLOW = { timeout: 30_000 };

test('默认深色；换成浅色后刷新仍是浅色，界面的脚本还没运行时就已经是，不会闪一下', async ({
  page,
}) => {
  await signIn(page);
  const dark = await background(page);
  expect(await theme(page)).toBe('dark');
  await page.getByRole('button', { name: '换成浅色' }).click();
  await expect(page.getByRole('button', { name: '换成深色' })).toBeVisible();
  const light = await background(page);
  expect(light).not.toBe(dark);

  // 把界面的脚本换成空的，只剩页面开头那一小段，颜色仍然要对。
  await page.route('**/assets/*.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: '' }),
  );
  await page.reload();
  expect(await theme(page)).toBe('light');
  expect(await background(page)).toBe(light);

  await page.unroute('**/assets/*.js');
  await page.reload();
  await page.getByRole('button', { name: '换成深色' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: '换成浅色' })).toBeVisible();
  expect(await background(page)).toBe(dark);
});

for (const file of ['vendor-*.js', 'index-*.css']) {
  test(`打开时 ${file} 没下载下来，会自动刷新再试，不会一直空白`, async ({ page }) => {
    await page.route(`**/assets/${file}`, (route) => route.abort(), { times: 1 });
    await page.goto('/');
    await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible(SLOW);
    await expect(page.locator('body')).toHaveCSS('margin', '0px');
  });
}

test('打开时一直下载不下来，就写明并能刷新，不会不停地刷新', async ({ page }) => {
  let opened = 0;
  page.on('request', (request) => {
    if (request.isNavigationRequest()) opened += 1;
  });
  await page.route('**/assets/vendor-*.js', (route) => route.abort());
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('页面没有下载完', SLOW);
  await page.waitForTimeout(1500);
  expect(opened).toBe(3);

  await page.unroute('**/assets/vendor-*.js');
  await page.getByRole('button', { name: '刷新' }).click();
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
});

test('样式一直下载不下来，界面照样能用，也写明为什么', async ({ page }) => {
  await page.route('**/assets/index-*.css', (route) => route.abort());
  await page.goto('/');
  await expect(page.getByText('页面没有下载完')).toBeVisible(SLOW);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
  await expect(page.getByText('页面没有下载完')).toBeInViewport();
});

test('同时开着的另一个页面也跟着换颜色', async ({ page, context }) => {
  await signIn(page);
  const other = await context.newPage();
  await signIn(other);
  await page.getByRole('button', { name: '换成浅色' }).click();
  await expect(other.getByRole('button', { name: '换成深色' })).toBeVisible();
  expect(await theme(other)).toBe('light');
});

test('只用键盘走完外壳：跳到内容、换一集、步骤、预算、账号，每一处都看得见焦点', async ({
  page,
}) => {
  await openReadyShot(page, { name: '键盘' });
  await page.reload();
  await expect(page.getByRole('button', { name: /换一集$/ })).toBeVisible();
  const focused = page.locator(':focus');
  /** 按 Tab 直到焦点到了要找的地方，途中每一处都要有看得见的焦点框。 */
  const tabTo = async (name: string | RegExp, role: 'button' | 'link') => {
    const target = page.getByRole(role, { name });
    for (let step = 0; step < 20; step += 1) {
      await page.keyboard.press('Tab');
      await expect(focused).toHaveCSS('outline-style', 'solid');
      if (await target.evaluate((element) => element === document.activeElement)) return;
    }
    throw new Error(`按 Tab 走不到“${name}”`);
  };

  await page.keyboard.press('Tab');
  await expect(focused).toHaveText('跳到页面内容');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  // 从内容开头再按 Tab，进到页面里，不用再走一遍导航。
  await page.keyboard.press('Tab');
  expect(await focused.evaluate((element) => element.closest('main') !== null)).toBe(true);

  await page.reload();
  await expect(page.getByRole('button', { name: /换一集$/ })).toBeVisible();
  await tabTo('作品', 'link');
  await tabTo('换成浅色', 'button');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: '换成深色' })).toBeFocused();
  await tabTo(/^账号：admin（管理员）$/, 'button');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: '退出' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem', { name: '退出' })).toBeHidden();
  await expect(page.getByRole('button', { name: /^账号：/ })).toBeFocused();

  await tabTo(/换一集$/, 'button');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: '第 1 集 · 重逢' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: '管理全部集' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: '键盘' })).toBeVisible();

  await page.getByRole('link', { name: '键盘', exact: true }).focus();
  await tabTo(/^设定/, 'link');
  await tabTo('分镜', 'link');
  await tabTo(/^预算/, 'button');
  await page.keyboard.press('Enter');
  const budget = page.getByRole('dialog', { name: '预算' });
  await expect(budget).toContainText('上限 300.00 元');
  await page.keyboard.press('Escape');
  await expect(budget).toBeHidden();
  await expect(page.getByRole('button', { name: /^预算/ })).toBeFocused();
});

test('只用键盘走完确认框：先停在取消上，焦点不会跑到后面，按 Esc 就是取消，之后回到原来的按钮', async ({
  page,
}) => {
  await openReadyShot(page, { name: '键盘确认' });
  const menu = shotList(page).getByRole('button', { name: '镜头 1的更多操作' });
  const remove = async () => {
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: '删除镜头 1' })).toBeVisible();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
  };
  await menu.focus();
  await remove();
  const dialog = page.getByRole('alertdialog', { name: '删除镜头 1？' });
  const cancel = dialog.getByRole('button', { name: '取消' });
  const confirm = dialog.getByRole('button', { name: '删除' });
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(menu).toBeFocused();
  await expect(listedShot(page, 1)).toBeVisible();

  await remove();
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(shotList(page).getByText('还没有镜头')).toBeVisible();
});

test('顶栏跟着变：定稿进度、选用了几个、预算；换到别的作品不会留着上一部的', async ({ page }) => {
  await openReadyShot(page, { name: '顶栏', budgetYuan: '10' });
  const steps = page.getByRole('navigation', { name: '这一集的步骤' });
  await expect(steps.getByRole('link', { name: '设定' })).toHaveAccessibleName('设定 都已定稿');
  await expect(steps.getByRole('link', { name: '分镜' })).toHaveText('分镜0 / 1');
  await expect(steps.getByRole('link', { name: '分镜' })).toHaveAttribute('aria-current', 'step');
  await openTab(page, '生成');
  await page.getByRole('button', { name: /^生成视频，/ }).click();
  await page.getByRole('button', { name: '选用候选 1' }).click(SLOW);
  await expect(steps.getByRole('link', { name: '分镜' })).toHaveText('分镜1 / 1');
  await expect(page.getByRole('button', { name: /^预算/ })).toHaveAccessibleName(
    '预算 模拟 2.50 / 10 元',
  );
  // 做完设定回来，还是同一集。
  await openStep(page, '设定');
  await page.getByRole('link', { name: '旧站台' }).click();
  await page.getByLabel('描述').fill('着火了');
  await save(page);
  await expect(steps.getByRole('link', { name: '设定' })).toHaveAccessibleName(
    '设定 还有 1 个没定稿',
  );
  await openStep(page, '分镜');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('镜头 1');

  await page.getByRole('link', { name: '作品', exact: true }).click();
  await expect(steps).toBeHidden();
  await createWork(page, '另一部');
  await expect(steps.getByRole('link', { name: '分镜' })).toHaveText('分镜');
  await expect(page.getByRole('button', { name: /^预算/ })).toContainText('还没设预算');
});

test('保存遇到冲突，或者不确定有没有成功时，提示就在看得见的地方', async ({ page, context }) => {
  await stayBehind(page);
  await openReadyShot(page, { name: '看得见提示' });
  // 两句台词，右边的表单就比屏幕长。
  for (const text of ['你来了。', '我来了。']) {
    await page.getByRole('button', { name: '加一句台词' }).click();
    await page.getByLabel('台词原文').last().fill(text);
  }
  await save(page);
  await expect(page.getByRole('status')).toHaveText('已保存');
  const other = await context.newPage();
  await other.goto(page.url());
  await other.getByLabel('动作').fill('另一页写的动作');
  await save(other);
  await expect(other.getByRole('status')).toHaveText('已保存');

  const action = page.getByLabel('动作');
  await action.fill('这一页写的动作');
  await save(page);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('你的修改还没有保存');
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('还没有保存，请先在上面选一种处理办法')).toBeInViewport();
  await page.getByRole('button', { name: '保留我的修改' }).click();
  await loseNextResponse(page, '**/api/shots/*', 'PATCH');
  await save(page);
  await expect(alert).toContainText('不确定有没有保存成功');
  await expect(alert).toBeInViewport({ ratio: 1 });
  await page.unroute('**/api/shots/*');

  // 不在固定的保存栏里的也一样，例如作品设置，屏幕很矮时。
  await page.getByRole('link', { name: '看得见提示', exact: true }).click();
  await answer(page, '有未保存的修改', '离开，不保存');
  await page.getByRole('link', { name: '作品设置' }).click();
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.getByLabel('名称').fill('');
  await page.getByLabel('预算上限').fill('不是数字');
  await page.getByLabel('名称').fill('改名');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('预算上限请填写金额');
  await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 });
});

test('确认框开着时按后退，问题就取消，不会删掉另一页的东西', async ({ page }) => {
  await openReadyShot(page, { name: '后退时' });
  await page.getByRole('button', { name: /换一集$/ }).click();
  await page.getByRole('menuitem', { name: '管理全部集' }).click();
  await page.getByLabel('标题（可以不填）').fill('第二夜');
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('banner')).toContainText('第二夜');
  await page.getByRole('button', { name: /换一集$/ }).click();
  await page.getByRole('menuitem', { name: '第 1 集 · 重逢' }).click();
  await expect(page.getByRole('region', { name: '画布', exact: true })).toBeVisible();
  await openStep(page, '分镜');
  await expect(listedShot(page, 1)).toBeVisible();
  let deleted = 0;
  page.on('request', (request) => {
    if (request.method() === 'DELETE') deleted += 1;
  });

  const dialog = page.getByRole('alertdialog');
  await fromShotMenu(page, 1, '删除');
  await expect(dialog).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('region', { name: '画布', exact: true })).toBeVisible();
  await expect(dialog).toBeHidden();

  // 还有没保存的内容时，只问要不要离开，不会两个框叠在一起。
  await page.goForward();
  await page.getByLabel('动作').fill('写到一半');
  await fromShotMenu(page, 1, '删除');
  await expect(dialog).toContainText('删除镜头 1？');
  await page.goBack();
  await answer(page, '有未保存的修改', '留在这里');
  await expect(dialog).toHaveCount(0);
  await expect(listedShot(page, 1)).toBeVisible();
  expect(deleted).toBe(0);
});

test('换到另一部作品，读得慢或者读不到时，顶栏也不会显示、链接到上一部', async ({ page }) => {
  await openReadyShot(page, { name: '乙作品' });
  const list = page.getByRole('navigation', { name: '这一集的镜头' });
  const episode = (await list.getByRole('link', { name: '1 个镜头' }).getAttribute('href')) ?? '';
  await openReadyShot(page, { name: '甲作品' });
  const topbar = page.getByRole('banner');
  await expect(topbar).toContainText('甲作品');
  await page.getByRole('link', { name: '作品', exact: true }).click();
  await openFromMenu(page, '乙作品', '作品设置');
  await expect(topbar).toContainText('乙作品');

  await page.route(`**/api${episode.replace('/shots', '')}`, (route) => route.abort());
  await openStep(page, '分镜');
  await expect(page.getByRole('main').getByRole('alert')).toContainText('读取失败');
  await expect(topbar).toContainText('乙作品');
  await expect(topbar).not.toContainText('甲作品');

  // 直接从别处打开这一集，还不知道属于哪部作品，就先空着。
  await page.getByRole('link', { name: '作品', exact: true }).click();
  await expect(page.getByRole('heading', { name: '作品', exact: true })).toBeVisible();
  await page.evaluate((path) => {
    history.pushState({}, '', `${path}/shots`);
    dispatchEvent(new PopStateEvent('popstate'));
  }, episode);
  await expect(page.getByRole('main').getByRole('alert')).toContainText('读取失败');
  await expect(topbar).not.toContainText('作品');
});

/** 在现在这个镜头所在的场里，再加一些镜头。 */
async function addShots(page: Page, count: number) {
  const shot = await (await page.request.get(`/api${new URL(page.url()).pathname}`)).json();
  const episode = await (await page.request.get(`/api/episodes/${shot.episode.id}`)).json();
  const headers = { origin: new URL(page.url()).origin };
  for (let index = 0; index < count; index += 1) {
    await page.request.post(`/api/scenes/${episode.scenes[0].id}/shots`, {
      headers,
      data: { requestId: crypto.randomUUID() },
    });
  }
}

test('镜头很多时，左边的列表跟着走，换镜头时不会跳回顶部', async ({ page }) => {
  await openReadyShot(page, { name: '很多镜头' });
  await addShots(page, 24);
  await page.reload();
  const list = page.getByRole('navigation', { name: '这一集的镜头' });
  const item = (number: number) => list.getByRole('link', { name: new RegExp(`^镜头 ${number} `) });
  const scrollTop = () => list.evaluate((element) => element.scrollTop);
  await item(20).click();
  await expect(page.getByRole('heading', { name: '镜头 20' })).toBeVisible();
  await expect(item(20)).toBeInViewport({ ratio: 1 });
  const before = await scrollTop();
  expect(before).toBeGreaterThan(0);
  // 换成旁边看得见的一个，列表不动。
  await item(21).click();
  await expect(page.getByRole('heading', { name: '镜头 21' })).toBeVisible();
  await expect(item(21)).toBeInViewport({ ratio: 1 });
  expect(Math.abs((await scrollTop()) - before)).toBeLessThan(120);
  // 直接打开靠后的一个，也看得到它在哪里。
  await page.reload();
  await expect(item(21)).toHaveAttribute('aria-current', 'page');
  await expect(item(21)).toBeInViewport({ ratio: 1 });
});

test('窗口窄、名字长时没读到最新进度：顶栏不变高，“现在再试”和预算都看得全', async ({ page }) => {
  await openReadyShot(page, { name: '一个名字特别特别长的作品，看看顶栏放不放得下它' });
  const topbar = page.getByRole('banner');
  const pill = topbar.getByRole('button', { name: /^预算/ });
  await expect(pill).toBeVisible();
  const before = await pill.boundingBox();
  await page.route('**/summary', (route) => route.abort());
  // 改一下内容，顶栏就会重新读取。
  await page.getByLabel('动作').fill('转身');
  await save(page);
  const again = topbar.getByRole('button', { name: '现在再试' });
  await expect(again).toBeVisible();
  for (const width of [1440, 1280, 1080]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(again).toBeInViewport({ ratio: 1 });
    expect((await pill.boundingBox())?.y).toBe(before?.y);
    const fits = await topbar.evaluate((one) => one.scrollHeight <= one.clientHeight);
    expect(fits, `${width}`).toBe(true);
  }
});

test('顶栏和列表没读到时说清楚，会自己再试；读取途中网络断一下，不会报错', async ({ page }) => {
  await openReadyShot(page, { name: '没读到' });
  const shot = page.url();
  const topbar = page.getByRole('banner');
  const list = page.getByRole('navigation', { name: '这一集的镜头' });
  await page.route('**/summary', (route) => route.abort());
  await page.route(/\/api\/episodes\/[^/]+$/, (route) => route.abort());
  await page.reload();
  await expect(topbar).toContainText('没读到作品信息');
  await page.unroute('**/summary');
  await topbar.getByRole('button', { name: '现在再试' }).click();
  await expect(topbar.getByRole('link', { name: '没读到' })).toBeVisible();
  await expect(list).toContainText('没读到列表');
  await page.unroute(/\/api\/episodes\/[^/]+$/);
  // 不用点，过几秒自己会好。
  await expect(list).toContainText('1 个镜头', { timeout: 15_000 });
  await expect(list).not.toContainText('没读到');

  // 换了网络时，浏览器会中断正在进行的请求。读取自动再试一次，页面上看不出来。
  const seen = new Set<string>();
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (seen.has(pathname)) return route.continue();
    seen.add(pathname);
    await route.abort('internetdisconnected');
  });
  await page.goto(shot);
  await expect(page.getByRole('heading', { name: '镜头 1' })).toBeVisible();
  await expect(topbar.getByRole('link', { name: '没读到' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('打开页面后，不用先点一下，按 PageDown 和空格就能滚动；点过导航之后也一样', async ({
  page,
}) => {
  await openReadyShot(page, { name: '滚动' });
  await openTab(page, '生成');
  await page.getByRole('button', { name: /^生成视频，/ }).click();
  await page.getByRole('button', { name: '选用候选 1' }).click(SLOW);
  await page.reload();
  await expect(page.getByRole('button', { name: '取消选用候选 1' })).toBeVisible();
  const main = page.locator('.workspace-main');
  const top = () => main.evaluate((element) => element.scrollTop);
  await page.keyboard.press('PageDown');
  await expect.poll(top).toBeGreaterThan(100);
  const middle = await top();
  await page.keyboard.press('PageUp');
  await expect.poll(top).toBeLessThan(middle);

  await openStep(page, '设定');
  await expect(page.getByRole('link', { name: '新建角色' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.keyboard.press('PageDown');
  const scroller = page.locator('.page-scroll');
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(50);
  // 空格在按钮上仍然是按下。
  await page.getByRole('button', { name: '换成浅色' }).focus();
  await page.keyboard.press('Space');
  expect(await theme(page)).toBe('light');
});

test('更新之后还开着的旧页面，去没下载过的一页时提示刷新，刷新后就是新版本', async ({ page }) => {
  // 更新后文件名变了，旧页面要的那个在服务器上已经没有。让服务器自己回答。打开之后空下来就会把别的页先下载好，
  // 所以要在打开之前拦住，不然机器慢的时候已经下载完了。
  const answers: number[] = [];
  await page.route('**/assets/NewWorkPage-*.js', async (route) => {
    const response = await route.fetch({ url: route.request().url().replace('.js', '-old.js') });
    answers.push(response.status());
    await route.fulfill({ response });
  });
  await signIn(page);
  await page.getByRole('link', { name: '新建空白作品' }).click();
  const alert = page.getByRole('main').getByRole('alert');
  await expect(alert).toContainText('刚刚更新过版本，刷新一般就好', { timeout: 10_000 });
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
  expect(new Set(answers)).toEqual(new Set([404]));
  // 正在处理的那一个也等它做完，不然会报错。
  await page.unrouteAll({ behavior: 'wait' });
  await alert.getByRole('button', { name: '刷新' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '新建作品' })).toBeVisible();
});

test('一页的脚本没下载下来时说明怎么办，不会整页空白；刷新就好', async ({ page }) => {
  await page.route('**/assets/NewWorkPage-*.js', (route) => route.abort());
  await signIn(page);
  await page.getByRole('link', { name: '新建空白作品' }).click();
  const alert = page.getByRole('main').getByRole('alert');
  await expect(alert).toContainText('这一页没有打开', { timeout: 10_000 });
  // 别的页不受影响。
  await page.getByRole('link', { name: '成员', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '成员' })).toBeVisible();
  await page.goBack();
  await expect(alert).toContainText('这一页没有打开', { timeout: 10_000 });
  // 正在处理的那一个也等它做完，不然会报错。
  await page.unrouteAll({ behavior: 'wait' });
  await alert.getByRole('button', { name: '刷新' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '新建作品' })).toBeVisible();
});

test('页面显示出错时写中文、能重试，导航还能用；连外壳也显示不出来时也一样', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/home?*', (route) => route.fulfill({ json: {} }));
  await page.reload();
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toHaveText('这一页显示不出来');
  await expect(page.getByText('已经保存的内容没有受影响')).toBeVisible();
  await page.getByRole('link', { name: '成员' }).click();
  await expect(title).toHaveText('成员');
  await page.getByRole('link', { name: '作品', exact: true }).click();
  await expect(title).toHaveText('这一页显示不出来');
  await page.unroute('**/api/home?*');
  await page.getByRole('button', { name: '重试' }).click();
  await expect(title).toHaveText('作品');

  await page.route('**/api/session', (route) => route.fulfill({ json: null }));
  await page.reload();
  await expect(title).toHaveText('这一页显示不出来');
  await page.unroute('**/api/session');
  await page.getByRole('button', { name: '重试' }).click();
  await expect(title).toHaveText('作品');
});

test('按钮点过之后变灰，焦点还在原处', async ({ page }) => {
  await signIn(page);
  await createWork(page, '焦点');
  await page.getByLabel('画风描述').fill('改一下');
  const button = page.getByRole('button', { name: '保存' });
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toHaveText('已保存');
  await expect(button).toBeDisabled();
  await expect(button).toBeFocused();
  // 变灰时再按没有反应。
  let saves = 0;
  page.on('request', (request) => {
    if (request.method() === 'PATCH') saves += 1;
  });
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByLabel('默认的视频模型')).toBeFocused();
  expect(saves).toBe(0);
});

/** 收集被内容安全策略拦下的样式和字体。脚本里 Zod 会试一次能不能动态生成代码，不行就换别的办法，不算。 */
function recordBlocked() {
  const blocked: string[] = [];
  (window as unknown as { blocked: string[] }).blocked = blocked;
  document.addEventListener('securitypolicyviolation', (event) => {
    if (event.blockedURI !== 'eval')
      blocked.push(`${event.effectiveDirective} ${event.blockedURI}`);
  });
}

test('字体由自己的服务器提供，只下载用到的分片；弹出层打开时，也没有东西被内容安全策略拦下', async ({
  page,
}) => {
  await page.addInitScript(recordBlocked);
  const fonts: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'font') fonts.push(request.url());
  });
  await openReadyShot(page, { name: '字体' });
  await page.getByLabel('运镜').click();
  await expect(page.getByRole('option', { name: '推近' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^预算/ }).click();
  await expect(page.getByRole('dialog', { name: '预算' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() =>
    [...document.fonts].filter((font) => font.status === 'loaded').map((font) => font.family),
  );
  expect(new Set(loaded.map((family) => family.replaceAll(/['"]/g, '')))).toEqual(
    new Set(['Inter Variable', 'Noto Sans SC Variable']),
  );
  const origin = new URL(page.url()).origin;
  expect(fonts.filter((url) => !url.startsWith(origin))).toEqual([]);
  // 全部分片有一百多个。
  expect(fonts.length).toBeLessThan(80);
  expect(await page.evaluate('window.blocked')).toEqual([]);
});

for (const color of THEMES) {
  const check = checkAccessibility(color);
  const label = color === 'dark' ? '深色' : '浅色';
  test.describe(`${label}下的无障碍检查`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value) => localStorage.setItem('theme', value), color);
    });

    test('登录、作品、新建、作品设置、成员，以及还没有内容的页面', async ({ page, browser }) => {
      test.slow();
      await signIn(page);
      await page.getByRole('button', { name: /^账号：/ }).click();
      await expect(page.getByRole('menuitem', { name: '退出' })).toBeVisible();
      await check(page, '账号菜单', { popup: true });
      await page.keyboard.press('Escape');
      await page.goto('/works/new');
      await expect(page.getByLabel('名称')).toBeVisible();
      await check(page, '新建作品');
      await page.goto('/works');
      await createWork(page, `检查${label}`);
      await check(page, '作品设置，没有预算');
      const work = page.url();
      for (const [path, text] of [
        ['settings', '还没有角色'],
        ['episodes', '还没有集'],
        ['jobs', '还没有生成过'],
      ] as const) {
        await page.goto(`${work}/${path}`);
        // 顶栏里“还不能做”的原因也有这几个字。
        await expect(page.getByRole('main').getByText(text)).toBeVisible();
        await check(page, text);
      }
      await page.goto('/members');
      await expect(page.getByRole('row', { name: /admin/ })).toBeVisible();
      await check(page, '成员');
      await page.getByRole('button', { name: /^账号：/ }).click();
      await page.getByRole('menuitem', { name: '关于' }).click();
      await expect(page.getByRole('link', { name: '网页里用到的程序' })).toBeVisible();
      await check(page, '关于');
      await page.goto('/no-such-page');
      await check(page, '没有这个页面');
      await page.route('**/api/home?*', (route) => route.fulfill({ json: {} }));
      await page.goto('/works');
      await expect(page.getByText('已经保存的内容没有受影响')).toBeVisible();
      await check(page, '页面显示出错');
      await page.unroute('**/api/home?*');
      await page.route('**/api/home?*', (route) => route.abort());
      await page.goto('/works');
      await expect(page.getByRole('alert')).toBeVisible();
      await check(page, '读取失败');

      const stranger = await (await browser.newContext({ locale: 'zh-CN' })).newPage();
      await stranger.context().clearCookies();
      await stranger.addInitScript((value) => localStorage.setItem('theme', value), color);
      await stranger.goto('/');
      await expect(stranger.getByRole('button', { name: '登录' })).toBeVisible();
      await check(stranger, '登录');
      await stranger.context().close();
    });

    test('角色、造型、地点', async ({ page }) => {
      test.slow();
      await signIn(page);
      await createLook(page, `检查设定${label}`);
      await check(page, '造型，还没有图');
      await page.getByRole('link', { name: '← 阿栀' }).click();
      await expect(page.getByRole('heading', { level: 1, name: '阿栀' })).toBeVisible();
      await check(page, '角色');
      await page.getByLabel('音色').click();
      await expect(page.getByRole('option').first()).toBeVisible();
      await check(page, '选音色', { popup: true });
      await page.keyboard.press('Escape');
      await openStep(page, '设定');
      await expect(page.getByRole('heading', { level: 1, name: '设定' })).toBeVisible();
      await check(page, '设定');
      await createItem(page, '新建地点', '旧站台', '雨后');
      await check(page, '地点');
      await page.getByRole('button', { name: '停用' }).click();
      await expect(page.getByRole('heading', { level: 1 })).toContainText('已停用');
      await check(page, '停用的地点');
      await page.getByRole('button', { name: '删除' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await check(page, '确认框', { popup: true });
      await answer(page, '删除地点', '删除地点');
      await expect(page.getByText('已删除地点“旧站台”')).toBeVisible();
      await check(page, '通知', { popup: true });
    });

    test('模型：还没有供应商、添加、测试通过和没通过、要重新填密钥', async ({ page }) => {
      test.slow();
      await signIn(page);
      await page.goto('/models/text/new');
      await expect(page.getByRole('link', { name: 'Amazon Bedrock' })).toBeVisible();
      await check(page, '选接口类型');
      await page.getByRole('link', { name: 'Amazon Bedrock' }).click();
      await expect(page.getByText('aws sts get-caller-identity')).toBeVisible();
      await check(page, '添加 Bedrock');
      await page.goto('/models/text/new/openai');
      await page.getByLabel('名称').fill(`检查模型${label}`);
      await page.getByLabel('接口地址').fill(baseUrlOf('openai'));
      await page.getByRole('textbox', { name: '密钥' }).fill('axe-key-0000-1111');
      await page.getByRole('button', { name: /^保存，/ }).click();
      const mine = page.getByRole('region', { name: `检查模型${label}`, exact: true });
      await expect(mine.getByText('还没有模型。')).toBeVisible();
      await check(page, '供应商，还没有模型');
      for (const model of ['slow-writer', 'missing-writer']) {
        await mine.getByRole('button', { name: '添加模型' }).click();
        await page.getByLabel('模型名').fill(model);
        await check(page, '添加模型');
        await page.getByRole('button', { name: '添加', exact: true }).click();
        await expect(mine.getByRole('row', { name: new RegExp(model) })).toBeVisible();
      }
      const result = mine.getByRole('region', { name: '测试结果' });
      await mine.getByRole('button', { name: '测试 slow-writer' }).click();
      await expect(result.getByRole('progressbar')).toBeVisible();
      await check(page, '正在测试');
      await expect(result).toContainText('连接正常');
      await check(page, '测试通过');
      await mine.getByRole('button', { name: '测试 missing-writer' }).click();
      await expect(result).toContainText('没有这个模型');
      await mine.getByRole('switch', { name: '启用 slow-writer' }).click();
      await expect(mine.getByRole('switch', { name: '启用 slow-writer' })).not.toBeChecked();
      await mine.getByRole('button', { name: '修改 missing-writer' }).click();
      await page.getByLabel('接口地址').fill('https://other.example');
      await expect(page.getByText('要重新填写密钥。')).toBeVisible();
      await check(page, '测试没通过，要重新填密钥，正在修改模型');
      await choose(page.getByLabel('鉴权方式'), '不需要密钥');
      await expect(page.getByText('会删除已经保存的密钥')).toBeVisible();
      await check(page, '改成不需要密钥');
      page.once('dialog', (dialog) => dialog.accept());
      await page.goto('/models/text');
      await mine.getByRole('button', { name: '添加模型' }).click();
      await mine.getByLabel('模型名').fill('claude-opus-5-6');
      await mine.getByLabel(/^输入单价/).fill('4');
      await expect(mine.getByText('单价可能填成了美元')).toBeVisible();
      await check(page, '单价可能填成了美元');
      await mine.getByText('美元', { exact: true }).click();
      await expect(mine.getByText('存成 32 元')).toBeVisible();
      await check(page, '按美元填单价');
      page.once('dialog', (dialog) => dialog.accept());
      await page.goto('/models/video');
      await expect(page.getByRole('region', { name: '视频候选' })).toBeVisible();
      await check(page, '视频');
      await page.goto('/models/video/new');
      await expect(page.getByRole('heading', { name: '添加视频供应商' })).toBeVisible();
      await check(page, '添加视频供应商');
      await page.route('**/api/model-settings', async (route) => {
        const settings = await (await route.fetch()).json();
        await route.fulfill({
          json: { ...settings, providers: [], canSaveKeys: false, keyProblem: '没有主密钥' },
        });
      });
      await page.goto('/models');
      await expect(page.getByRole('link', { name: '添加语言供应商' })).toBeVisible();
      await check(page, '第一次打开模型页');
      await page.getByRole('link', { name: '添加语言供应商' }).click();
      await page.getByRole('link', { name: 'OpenAI 兼容' }).click();
      await expect(page.getByText('openssl rand -hex 32')).toBeVisible();
      await check(page, '没有主密钥');
    });

    test('集、镜头、生成记录，包括可能过期和状态不明', async ({ page }) => {
      test.slow();
      await openReadyShot(page, { name: `检查镜头${label}` });
      const shot = page.url();
      await expect(page.getByText('内容齐了，还没有生成过')).toBeVisible();
      await check(page, '镜头，还没有候选');
      await page.getByRole('button', { name: '加一句台词' }).click();
      await page.getByLabel('台词原文').fill('你来了。');
      await check(page, '镜头，没保存');
      await save(page);
      const speech = page.getByRole('region', { name: '配音', exact: true });
      await expect(speech).toBeVisible();
      await check(page, '镜头，已保存');
      await speech.getByRole('button', { name: /^生成 1 句/ }).click();
      await expect(speech.getByText('自动用最新的')).toBeVisible(SLOW);
      const video = page.getByRole('region', { name: '生成视频' });
      await openTab(page, '生成');
      await check(page, '镜头，生成');
      await video.getByRole('button', { name: /^生成视频，/ }).click();
      await page.getByRole('button', { name: '选用候选 1' }).click(SLOW);
      await openTab(page, '画面和台词');
      await page.getByLabel('台词原文').fill('你终于来了。');
      await page.getByRole('tab', { name: '生成' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await check(page, '镜头，没保存就去看别的标签', { popup: true });
      await answer(page, '画面和台词还没有保存', '保存并继续');
      await expect(page.getByRole('region', { name: '下一步' })).toBeVisible();
      await choose(video.getByLabel('模拟哪种情况'), '提交超时，但其实已经收到');
      // 过期的配音确认能用之后，才能再生成。
      await openTab(page, '画面和台词');
      await check(page, '镜头，配音可能过期');
      await speech.getByRole('button', { name: '没影响，继续用' }).click();
      await openTab(page, '生成');
      await video.getByRole('button', { name: /^生成视频，/ }).click();
      await video.getByRole('button', { name: '去处理上一次生成' }).click(SLOW);
      await expect(page.getByRole('region', { name: '处理状态不明' })).toBeVisible(SLOW);
      await page.getByText('看改动前后').first().click();
      await check(page, '镜头，可能过期，状态不明');
      await page.getByRole('button', { name: /^预算/ }).click();
      await expect(page.getByRole('dialog', { name: '预算' })).toBeVisible();
      await check(page, '预算', { popup: true });

      await page.goto(shot);
      await page.getByRole('button', { name: /换一集$/ }).click();
      await page.getByRole('menuitem', { name: '管理全部集' }).click();
      await expect(page.getByRole('row', { name: /重逢/ })).toBeVisible();
      await check(page, '集的列表');
      await page.getByRole('link', { name: '生成记录' }).click();
      await expect(page.getByRole('region', { name: '等你处理' })).toBeVisible();
      await check(page, '生成记录');
    });
  });
}
