import { type Dialog, expect, type Page, test } from '@playwright/test';
import { createItem, createWork, save, signIn } from './support.ts';

/** 记下每次确认的内容，并按 answer 回答。 */
function answerDialogs(page: Page) {
  const asked: string[] = [];
  const control = { asked, answer: false };
  page.on('dialog', async (dialog: Dialog) => {
    asked.push(dialog.type() === 'beforeunload' ? '浏览器询问' : dialog.message());
    await (control.answer ? dialog.accept() : dialog.dismiss());
  });
  return control;
}

/** 建好作品、角色、造型和地点，返回各自的地址，以及页面里最容易误点的链接。 */
async function createEverything(page: Page) {
  await createWork(page, '离开前确认');
  const work = page.url();
  await page.getByRole('link', { name: '角色和地点' }).click();
  await createItem(page, '新建地点', '旧站台', '雨后');
  const location = page.url();
  await page.getByRole('link', { name: '← 离开前确认' }).click();
  await createItem(page, '新建角色', '阿栀', '长发');
  const character = page.url();
  await createItem(page, '新建造型', '校服', '白衬衫');
  return [
    { url: work, field: '画风描述', link: '角色和地点' },
    { url: location, field: '描述', link: '← 离开前确认' },
    { url: character, field: '关键外貌描述', link: '新建造型' },
    { url: page.url(), field: '外观描述', link: '去角色页修改' },
  ];
}

test('作品、角色、造型和地点页有未保存的内容时，点链接先确认，取消后输入还在', async ({ page }) => {
  await signIn(page);
  const dialogs = answerDialogs(page);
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
  const dialogs = answerDialogs(page);
  const input = page.getByLabel('画风描述');
  await input.click();
  await input.fill('写到一半');

  await page.evaluate('history.back()');
  await expect.poll(() => dialogs.asked).toHaveLength(1);
  await page.getByRole('button', { name: '退出' }).click();
  await expect.poll(() => dialogs.asked).toHaveLength(2);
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
  const dialogs = answerDialogs(page);
  const input = page.getByLabel('画风描述');
  const leave = async () => {
    await page.getByRole('link', { name: '角色和地点' }).click();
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
  await page.getByRole('link', { name: '角色和地点' }).click();
  await createItem(page, '新建地点', '旧站台', '雨后');
  const dialogs = answerDialogs(page);
  dialogs.answer = true;
  await page.getByLabel('描述').fill('写到一半');
  await page.getByRole('button', { name: '删除' }).click();
  await expect(page.getByText('还没有地点')).toBeVisible();
  expect(dialogs.asked).toEqual([expect.stringContaining('删除地点“旧站台”')]);
});
