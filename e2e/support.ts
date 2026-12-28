import { expect, type Page } from '@playwright/test';

const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

/**
 * 打开作品列表。默认是管理员，用 sign-in.setup.ts 里登录好的会话，不再填一次密码：
 * 登录限速在核对密码之前就计数，很多用例同时用同一个账号登录会被拒绝。
 */
export async function signIn(page: Page, username?: string, password = '') {
  if (username) return signInWithPassword(page, username, password);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '作品' })).toBeVisible();
}

/** 在登录页填用户名和密码。先去掉已有的会话。 */
export async function signInWithPassword(
  page: Page,
  username = 'admin',
  password = ADMIN_PASSWORD,
) {
  await page.context().clearCookies();
  await page.goto('/');
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page.getByRole('heading', { name: '作品' })).toBeVisible();
}

/** 新建一部竖屏动漫作品，停在它的编辑页。 */
export async function createWork(page: Page, name: string) {
  await page.getByRole('link', { name: '新建作品' }).click();
  await page.getByLabel('名称').fill(name);
  await page.getByLabel('竖屏 9:16').check();
  await page.getByLabel('动漫').check();
  await page.getByLabel('画风描述').fill('清爽的赛璐璐上色');
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

/** 填好名称和描述并新建，停在新建好的那一页。 */
export async function createItem(page: Page, link: string, name: string, description: string) {
  await page.getByRole('link', { name: link }).click();
  const label = { 新建角色: '固定称呼', 新建造型: '造型名称', 新建地点: '地点名称' }[link] ?? '';
  await page.getByLabel(label).fill(name);
  await page.getByLabel(/描述/).fill(description);
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
}

export const save = (page: Page) => page.getByRole('button', { name: '保存' }).click();

/** 服务器收到并处理了请求，但浏览器没有收到回答。只影响下一次写请求。 */
export async function loseNextResponse(page: Page, url: string, method: 'POST' | 'PATCH') {
  let lost = false;
  await page.route(url, async (route) => {
    if (lost || route.request().method() !== method) return route.continue();
    lost = true;
    await route.fetch();
    await route.abort();
  });
}
