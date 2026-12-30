/// <reference lib="dom" />
import { type Dialog, expect, type Page, test } from '@playwright/test';
import {
  createItem,
  createWork,
  loseNextResponse,
  openFromMenu,
  openStep,
  save,
  signIn,
} from './support.ts';

/** 页面里每出现一个确认框，就报告一次。同一个框只报一次。 */
function reportDialogs() {
  let open: Element | null = null;
  const report = (window as unknown as { dialogOpened: () => void }).dialogOpened;
  new MutationObserver(() => {
    const dialog = document.querySelector('[role=alertdialog][data-open]');
    if (dialog && dialog !== open) report();
    open = dialog;
  }).observe(document, { subtree: true, childList: true, attributes: true });
}

/** 记下每次确认的内容，并按 answer 回答：页面里的确认框，以及关闭和刷新时浏览器自己的询问。 */
async function answerDialogs(page: Page) {
  const asked: string[] = [];
  const control = { asked, answer: false };
  await page.exposeFunction('dialogOpened', async () => {
    const dialog = page.getByRole('alertdialog');
    asked.push(await dialog.innerText());
    // 第一个是取消，第二个是确定。
    await dialog
      .getByRole('button')
      .nth(control.answer ? 1 : 0)
      .click();
  });
  await page.addInitScript(reportDialogs);
  await page.evaluate(reportDialogs);
  page.on('dialog', async (dialog: Dialog) => {
    expect(dialog.type()).toBe('beforeunload');
    asked.push('浏览器询问');
    await (control.answer ? dialog.accept() : dialog.dismiss());
  });
  return control;
}

/** 记下的时候还没有点“留在这里”。这时刷新，点的那一下会被浏览器自己的询问吞掉，框就一直开着，所以先等它关上。 */
const answered = (page: Page) => expect(page.getByRole('alertdialog')).toHaveCount(0);

/** 建好作品、角色、造型和地点，返回各自的地址，以及页面里最容易误点的链接。 */
async function createEverything(page: Page) {
  await createWork(page, '离开前确认');
  const work = page.url();
  await openStep(page, '设定');
  await createItem(page, '新建地点', '旧站台', '雨后');
  const location = page.url();
  await page.getByRole('link', { name: '← 离开前确认' }).click();
  await createItem(page, '新建角色', '阿栀', '长发');
  const character = page.url();
  await createItem(page, '新建造型', '校服', '白衬衫');
  return [
    { url: work, field: '画风描述', link: '设定' },
    { url: location, field: '描述', link: '← 离开前确认' },
    { url: character, field: '关键外貌描述', link: '新建造型' },
    { url: page.url(), field: '外观描述', link: '去角色页修改' },
  ];
}

test('作品、角色、造型和地点页有未保存的内容时，点链接先确认，取消后输入还在', async ({ page }) => {
  await signIn(page);
  const dialogs = await answerDialogs(page);
  for (const { url, field, link } of await createEverything(page)) {
    await page.goto(url);
    const input = page.getByLabel(field);
    await input.fill('写到一半');
    dialogs.answer = false;
    await page.getByRole('link', { name: link }).click();
    await expect.poll(() => dialogs.asked).toEqual([expect.stringContaining('有未保存的修改')]);
    await expect(page).toHaveURL(url);
    await expect(input).toHaveValue('写到一半');

    // 顶部的导航也一样。确认后才离开。
    dialogs.answer = true;
    await page.getByRole('link', { name: '作品', exact: true }).click();
    await expect(page.getByRole('heading', { name: '作品', exact: true })).toBeVisible();
    expect(dialogs.asked).toHaveLength(2);
    dialogs.asked.length = 0;
  }
});

test('后退、退出登录、刷新和关闭页面时也先确认', async ({ page }) => {
  await signIn(page);
  await createWork(page, '其他离开方式');
  const url = page.url();
  const dialogs = await answerDialogs(page);
  const input = page.getByLabel('画风描述');
  await input.click();
  await input.fill('写到一半');

  await page.evaluate('history.back()');
  await expect.poll(() => dialogs.asked).toHaveLength(1);
  await page.getByRole('button', { name: /^账号：/ }).click();
  await page.getByRole('menuitem', { name: '退出' }).click();
  await expect.poll(() => dialogs.asked).toHaveLength(2);
  await answered(page);
  await page.evaluate('location.reload()').catch(() => {});
  await expect.poll(() => dialogs.asked).toHaveLength(3);
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => dialogs.asked).toHaveLength(4);
  expect(dialogs.asked.slice(2)).toEqual(['浏览器询问', '浏览器询问']);
  await expect(page).toHaveURL(url);
  await expect(input).toHaveValue('写到一半');

  dialogs.answer = true;
  await page.evaluate('history.back()');
  await expect(page).not.toHaveURL(url);
});

test('没有改动、改回原样或已经保存时，离开不询问', async ({ page }) => {
  await signIn(page);
  await createWork(page, '不用确认');
  const url = page.url();
  const dialogs = await answerDialogs(page);
  const input = page.getByLabel('画风描述');
  const leave = async () => {
    await openStep(page, '设定');
    await expect(page.getByRole('heading', { name: '地点' })).toBeVisible();
    await page.goto(url);
  };
  await leave();
  await input.fill('改一下');
  await input.fill('清爽的赛璐璐上色');
  await leave();
  await input.fill('保存的内容');
  await save(page);
  await expect(page.getByRole('status')).toHaveText('已保存');
  await leave();
  await expect(input).toHaveValue('保存的内容');
  expect(dialogs.asked).toEqual([]);
});

test('删除正在编辑的内容，只确认一次删除', async ({ page }) => {
  await signIn(page);
  await createWork(page, '删除时');
  await openStep(page, '设定');
  await createItem(page, '新建地点', '旧站台', '雨后');
  const dialogs = await answerDialogs(page);
  dialogs.answer = true;
  await page.getByLabel('描述').fill('写到一半');
  await page.getByRole('button', { name: '删除' }).click();
  await expect(page.getByText('还没有地点')).toBeVisible();
  expect(dialogs.asked).toEqual([expect.stringContaining('删除地点“旧站台”')]);
});

/** 四个新建页，以及各自要填的一项。 */
async function newPages(page: Page, work: string) {
  await createWork(page, work);
  const workUrl = page.url();
  await openStep(page, '设定');
  await createItem(page, '新建角色', '阿栀', '长发');
  return [
    { url: '/works/new', field: '画风描述' },
    { url: `${workUrl}/characters/new`, field: '关键外貌描述' },
    { url: `${workUrl}/locations/new`, field: '描述' },
    { url: `${page.url()}/looks/new`, field: '外观描述' },
  ];
}

test('新建作品、角色、造型和地点，写到一半离开先确认，取消后输入还在', async ({ page }) => {
  await signIn(page);
  const dialogs = await answerDialogs(page);
  for (const { url, field } of await newPages(page, '新建时离开')) {
    await page.goto(url);
    const input = page.getByLabel(field);
    const works = page.getByRole('link', { name: '作品', exact: true });
    // 什么都没填，或者填了又清空，不用问。
    await input.fill('写错了');
    await input.fill('');
    await works.click();
    await expect(page.getByRole('heading', { name: '作品', exact: true })).toBeVisible();
    await page.goBack();
    expect(dialogs.asked).toEqual([]);

    await input.fill('写到一半');
    dialogs.answer = false;
    await works.click();
    await expect.poll(() => dialogs.asked).toEqual([expect.stringContaining('有未保存的修改')]);
    await answered(page);
    await page.evaluate('location.reload()').catch(() => {});
    await expect.poll(() => dialogs.asked).toHaveLength(2);
    await page.evaluate('history.back()');
    await expect.poll(() => dialogs.asked).toHaveLength(3);
    await expect(input).toHaveValue('写到一半');

    dialogs.answer = true;
    await works.click();
    await expect(page.getByRole('heading', { name: '作品', exact: true })).toBeVisible();
    expect(dialogs.asked).toHaveLength(4);
    dialogs.asked.length = 0;
  }
});

test('新建作品时只改了画幅，离开也先确认', async ({ page }) => {
  await signIn(page);
  const dialogs = await answerDialogs(page);
  await page.getByRole('link', { name: '新建空白作品' }).click();
  await page.getByLabel('横屏 16:9').check();
  await page.getByRole('link', { name: '取消' }).click();
  await expect.poll(() => dialogs.asked).toHaveLength(1);
  await expect(page.getByLabel('横屏 16:9')).toBeChecked();
});

test('新建成功后跳转不询问；没收到回答时离开要问，重试成功后不问', async ({ page }) => {
  await signIn(page);
  const dialogs = await answerDialogs(page);
  await createWork(page, '新建后跳转');
  await openStep(page, '设定');
  await createItem(page, '新建地点', '旧站台', '雨后');
  await page.getByRole('link', { name: '← 新建后跳转' }).click();
  await createItem(page, '新建角色', '阿栀', '长发');
  await createItem(page, '新建造型', '校服', '白衬衫');
  expect(dialogs.asked).toEqual([]);

  await page.getByRole('link', { name: '← 阿栀' }).click();
  await page.getByRole('link', { name: '新建造型' }).click();
  await loseNextResponse(page, '**/looks', 'POST');
  await page.getByLabel('造型名称').fill('雨衣');
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('alert')).toContainText('不确定有没有建好');
  await page.getByRole('link', { name: '取消' }).click();
  await expect.poll(() => dialogs.asked).toHaveLength(1);
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('雨衣');
  expect(dialogs.asked).toHaveLength(1);
});

test('等待新建时确认离开，建好后不会被带走，也不打断正在写的内容', async ({ page }) => {
  await signIn(page);
  await createWork(page, '已有的作品');
  await page.getByRole('link', { name: '作品', exact: true }).click();
  const dialogs = await answerDialogs(page);
  dialogs.answer = true;
  const release = Promise.withResolvers<void>();
  await page.route('**/api/works', async (route) => {
    if (route.request().method() === 'POST') await release.promise;
    await route.continue();
  });

  await page.getByRole('link', { name: '新建空白作品' }).click();
  await expect(page.getByRole('heading', { name: '新建作品' })).toBeVisible();
  await page.getByLabel('名称').fill('慢慢建的作品');
  const sent = page.waitForRequest((request) => request.method() === 'POST');
  await page.getByRole('button', { name: '新建' }).click();
  await sent;
  await page.getByRole('link', { name: '作品', exact: true }).click();
  await openFromMenu(page, '已有的作品', '作品设置');
  await page.getByLabel('画风描述').fill('正在写');
  const url = page.url();
  expect(dialogs.asked).toHaveLength(1);

  const created = page.waitForResponse((response) => response.request().method() === 'POST');
  release.resolve();
  await (await created).finished();
  // 等界面处理完回答。
  await page.evaluate('new Promise((resolve) => setTimeout(resolve, 200))');
  await expect(page).toHaveURL(url);
  await expect(page.getByLabel('画风描述')).toHaveValue('正在写');
  expect(dialogs.asked).toHaveLength(1);
});
