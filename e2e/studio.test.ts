import { expect, type Page, test } from '@playwright/test';

const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

async function signIn(page: Page, username = 'admin', password = ADMIN_PASSWORD) {
  await page.goto('/');
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page.getByRole('heading', { name: '作品' })).toBeVisible();
}

/** 新建一部竖屏动漫作品，停在它的编辑页。 */
async function createWork(page: Page, name: string) {
  await page.getByRole('link', { name: '新建作品' }).click();
  await page.getByLabel('名称').fill(name);
  await page.getByLabel('竖屏 9:16').check();
  await page.getByLabel('动漫').check();
  await page.getByLabel('画风描述').fill('清爽的赛璐璐上色');
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

const save = (page: Page) => page.getByRole('button', { name: '保存' }).click();

test('登录，新建一部竖屏动漫作品，修改，刷新后仍在', async ({ page }) => {
  await signIn(page);
  await createWork(page, '青果 初稿');

  await page.getByLabel('名称').fill('青果 定名');
  await page.getByLabel('画风描述').fill('厚涂，暖色调');
  await page.getByLabel('预算上限').fill('375.50');
  await save(page);
  await expect(page.getByRole('status')).toHaveText('已保存');

  await page.reload();
  await expect(page.getByLabel('名称')).toHaveValue('青果 定名');
  await expect(page.getByLabel('画风描述')).toHaveValue('厚涂，暖色调');
  await expect(page.getByLabel('预算上限')).toHaveValue('375.50');
  await expect(page.getByLabel('动漫')).toBeChecked();
  await expect(page.getByText('画幅：竖屏 9:16')).toBeVisible();

  await page.getByRole('link', { name: '全部作品' }).click();
  const row = page.getByRole('row', { name: /青果 定名/ });
  await expect(row).toContainText('竖屏 9:16');
  await expect(row).toContainText('动漫');
  await expect(row).toContainText('375.50 元');
});

test('别人先保存时提示冲突，保留输入，继续编辑后两边的修改都在', async ({ page, browser }) => {
  await signIn(page);
  await createWork(page, '冲突的作品');
  const other = await (await browser.newContext()).newPage();
  await signIn(other);
  await other.goto(page.url());
  await other.getByLabel('画风描述').fill('别人写的画风');
  await save(other);
  await expect(other.getByRole('status')).toHaveText('已保存');

  await page.getByLabel('名称').fill('我改的名称');
  await save(page);
  const warning = page.getByRole('alert');
  await expect(warning).toContainText('你的修改还没有保存');
  await expect(warning).toContainText('画风描述：别人写的画风');
  await expect(page.getByLabel('名称')).toHaveValue('我改的名称');
  await expect(page.getByRole('button', { name: '保存' })).toBeDisabled();

  await page.getByRole('button', { name: '保留我的修改' }).click();
  await save(page);
  await expect(page.getByRole('status')).toHaveText('已保存');
  await page.reload();
  await expect(page.getByLabel('名称')).toHaveValue('我改的名称');
  await expect(page.getByLabel('画风描述')).toHaveValue('别人写的画风');
});

test('没有数据和读取失败的显示不同，读取失败时没有可以保存的表单', async ({ page }) => {
  await signIn(page);
  await createWork(page, '读取测试');
  const workUrl = page.url();

  await page.route('**/api/works', (route) => route.fulfill({ json: [] }));
  await page.goto('/works');
  await expect(page.getByText('还没有作品')).toBeVisible();

  await page.unroute('**/api/works');
  await page.route('**/api/works', (route) => route.abort());
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('读取失败');
  await expect(page.getByText('还没有作品')).toBeHidden();

  await page.route('**/api/works/*', (route) => route.abort());
  await page.goto(workUrl);
  await expect(page.getByRole('alert')).toContainText('读取失败');
  await expect(page.getByLabel('名称')).toBeHidden();
  await expect(page.getByRole('button', { name: '保存' })).toBeHidden();

  await page.unroute('**/api/works/*');
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByLabel('名称')).toHaveValue('读取测试');
});

test('保存失败时输入还在，可以再次保存', async ({ page }) => {
  await signIn(page);
  await createWork(page, '断网测试');
  await page.route('**/api/works/*', (route) => route.abort());
  await page.getByLabel('画风描述').fill('断网时写的');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('你的输入还在');
  await expect(page.getByLabel('画风描述')).toHaveValue('断网时写的');

  await page.unroute('**/api/works/*');
  await save(page);
  await expect(page.getByRole('status')).toHaveText('已保存');
});

test('管理员新增成员；成员不能改预算；停用后成员回到登录页', async ({ page, browser }) => {
  await signIn(page);
  await createWork(page, '成员测试');
  const workUrl = page.url();
  await page.getByRole('link', { name: '成员', exact: true }).click();
  await page.getByLabel('用户名').fill('painter');
  await page.getByLabel('初始密码').fill('painter pass phrase');
  await page.getByRole('button', { name: '新增' }).click();
  const row = page.getByRole('row', { name: /painter/ });
  await expect(row).toContainText('使用中');

  const member = await (await browser.newContext()).newPage();
  await signIn(member, 'painter', 'painter pass phrase');
  await expect(member.getByRole('link', { name: '成员', exact: true })).toBeHidden();
  await member.goto(workUrl);
  await expect(member.getByText('预算上限：未设置。只有管理员可以修改。')).toBeVisible();
  await member.getByLabel('画风描述').fill('成员改的画风');
  await save(member);
  await expect(member.getByRole('status')).toHaveText('已保存');

  page.on('dialog', (dialog) => dialog.accept());
  await row.getByRole('button', { name: '停用' }).click();
  await expect(row).toContainText('已停用');
  await member.reload();
  await expect(member.getByRole('button', { name: '登录' })).toBeVisible();
});

/** 服务器收到并处理了请求，但浏览器没有收到回答。只影响下一次写请求。 */
async function loseNextResponse(page: Page, url: string, method: 'POST' | 'PATCH') {
  let lost = false;
  await page.route(url, async (route) => {
    if (lost || route.request().method() !== method) return route.continue();
    lost = true;
    await route.fetch();
    await route.abort();
  });
}

test('保存途中继续输入，新输入不会丢，可以再次保存', async ({ page }) => {
  await signIn(page);
  await createWork(page, '慢速保存');
  const release = Promise.withResolvers<void>();
  const sent = page.waitForRequest((request) => request.method() === 'PATCH');
  await page.route('**/api/works/*', async (route) => {
    await release.promise;
    await route.continue();
  });

  await page.getByLabel('画风描述').fill('第一段');
  await save(page);
  await sent;
  await expect(page.getByText('正在保存…')).toBeVisible();
  await page.getByLabel('画风描述').pressSequentially('，保存途中写的第二段');
  await page.getByLabel('名称').fill('保存途中改的名称');
  release.resolve();

  await expect(page.getByRole('status')).toHaveText('已保存');
  await expect(page.getByLabel('画风描述')).toHaveValue('第一段，保存途中写的第二段');
  await expect(page.getByLabel('名称')).toHaveValue('保存途中改的名称');
  await expect(page.getByText('有未保存的修改')).toBeVisible();

  await save(page);
  await expect(page.getByText('有未保存的修改')).toBeHidden();
  await expect(page.getByRole('status')).toHaveText('已保存');
  await page.reload();
  await expect(page.getByLabel('画风描述')).toHaveValue('第一段，保存途中写的第二段');
  await expect(page.getByLabel('名称')).toHaveValue('保存途中改的名称');
});

test('新建成功但没收到回答，再点一次不会建出两部', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: '新建作品' }).click();
  await page.getByLabel('名称').fill('只此一部');
  await loseNextResponse(page, '**/api/works', 'POST');
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('alert')).toContainText('不确定有没有建好');

  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('heading', { name: '只此一部' })).toBeVisible();
  await page.goto('/works');
  await expect(page.getByRole('link', { name: '只此一部' })).toHaveCount(1);
});

test('新建没收到回答后又改了内容，会说明已经建好，不丢掉新填的', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: '新建作品' }).click();
  await page.getByLabel('名称').fill('先填的名称');
  await loseNextResponse(page, '**/api/works', 'POST');
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('alert')).toContainText('不确定有没有建好');

  await page.getByLabel('名称').fill('后改的名称');
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('alert')).toContainText('之前那次其实已经建好了');
  await expect(page.getByRole('link', { name: '打开“先填的名称”' })).toBeVisible();
  await expect(page.getByLabel('名称')).toHaveValue('后改的名称');
});

test('保存成功但没收到回答，再保存不会误报别人改过，后来的输入也能保存', async ({ page }) => {
  await signIn(page);
  await createWork(page, '丢失的回答');
  await loseNextResponse(page, '**/api/works/*', 'PATCH');
  await page.getByLabel('画风描述').fill('自己写的');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('不确定有没有保存成功');
  await save(page);
  await expect(page.getByRole('status')).toHaveText('已保存');
  await expect(page.getByRole('alert')).toBeHidden();

  await page.unroute('**/api/works/*');
  await loseNextResponse(page, '**/api/works/*', 'PATCH');
  await page.getByLabel('画风描述').fill('自己又改了');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('不确定有没有保存成功');
  await page.getByLabel('画风描述').fill('没收到回答后接着写的');
  await save(page);
  await expect(page.getByRole('status')).toHaveText('已保存');
  await page.reload();
  await expect(page.getByLabel('画风描述')).toHaveValue('没收到回答后接着写的');
});

test('保存没收到回答后，别人又改了同一处，仍提示冲突', async ({ page, browser }) => {
  await signIn(page);
  await createWork(page, '真的冲突');
  await loseNextResponse(page, '**/api/works/*', 'PATCH');
  await page.getByLabel('画风描述').fill('自己写的');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('不确定有没有保存成功');

  const other = await (await browser.newContext()).newPage();
  await signIn(other);
  await other.goto(page.url());
  await other.getByLabel('画风描述').fill('别人写的');
  await save(other);
  await expect(other.getByRole('status')).toHaveText('已保存');

  await save(page);
  await expect(page.getByRole('alert')).toContainText('画风描述：别人写的');
  await expect(page.getByLabel('画风描述')).toHaveValue('自己写的');
});

test('保存没收到回答后，别人和自己都改了另一处，不会覆盖别人的', async ({ page, browser }) => {
  await signIn(page);
  await createWork(page, '原来的名称');
  await loseNextResponse(page, '**/api/works/*', 'PATCH');
  await page.getByLabel('画风描述').fill('自己写的');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('不确定有没有保存成功');

  const other = await (await browser.newContext()).newPage();
  await signIn(other);
  await other.goto(page.url());
  await other.getByLabel('名称').fill('别人改的名称');
  await save(other);
  await expect(other.getByRole('status')).toHaveText('已保存');

  await page.getByLabel('名称').fill('自己改的名称');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('名称：别人改的名称');
  await expect(page.getByLabel('名称')).toHaveValue('自己改的名称');
});

test('保存没收到回答后，别人改了另一处，再保存时两边的内容都在', async ({ page, browser }) => {
  await signIn(page);
  await createWork(page, '各改各的');
  await loseNextResponse(page, '**/api/works/*', 'PATCH');
  await page.getByLabel('画风描述').fill('自己写的');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('不确定有没有保存成功');

  const other = await (await browser.newContext()).newPage();
  await signIn(other);
  await other.goto(page.url());
  await other.getByLabel('名称').fill('别人改的名称');
  await save(other);
  await expect(other.getByRole('status')).toHaveText('已保存');

  // 自己的修改已经在服务器上，没有需要用户决定的冲突。
  await save(page);
  await expect(page.getByRole('status')).toHaveText('已保存');
  await expect(page.getByLabel('名称')).toHaveValue('别人改的名称');
  await expect(page.getByLabel('画风描述')).toHaveValue('自己写的');
});
