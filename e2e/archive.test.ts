/// <reference lib="dom" />
import type { ArchivedWorks, Work } from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { FISH, openScript } from './script.ts';
import { openReadyShot, signIn, workCard } from './support.ts';

const SLOW = { timeout: 30_000 };
const headersOf = (page: Page) => ({ origin: new URL(page.url()).origin });
const post = async (page: Page, url: string, data: object) => {
  const response = await page.request.post(url, { headers: headersOf(page), data });
  expect([url, response.ok(), await response.text()]).toEqual([url, true, expect.anything()]);
};
async function newWork(page: Page, name: string): Promise<Work> {
  const response = await page.request.post('/api/works', {
    headers: headersOf(page),
    data: {
      ...{ requestId: crypto.randomUUID(), name, aspectRatio: '9:16' },
      ...{ styleType: 'anime', styleDescription: '' },
    },
  });
  return response.json();
}
const bar = (page: Page) => page.getByRole('region', { name: '已归档', exact: true });
const archivedRow = (page: Page, name: string) =>
  page
    .getByRole('list', { name: '已归档的作品' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name, exact: true }) });
const notice = (page: Page) => page.getByRole('region', { name: '刚归档的' });
/** 换一种颜色，页面重新打开。 */
async function inTheme(page: Page, theme: string) {
  await page.evaluate((value) => localStorage.setItem('theme', value), theme);
  await page.reload();
}

test('首页：点一下就归档，不再问，马上能撤销；选几部一起归档；在“已归档”里取回来', async ({
  page,
}) => {
  await signIn(page);
  const names = ['归档甲', '归档乙', '归档丙'];
  for (const name of names) await newWork(page, name);
  await expect(workCard(page, '归档丙')).toBeVisible();

  await page.getByRole('button', { name: '归档甲：更多' }).click();
  await page.getByRole('menuitem', { name: '归档' }).click();
  await expect(notice(page)).toContainText('已归档“归档甲”。');
  await expect(workCard(page, '归档甲')).toHaveCount(0);
  await notice(page).getByRole('button', { name: '撤销' }).click();
  await expect(workCard(page, '归档甲')).toBeVisible();
  await expect(notice(page)).toHaveCount(0);

  await page.getByRole('button', { name: '选几部归档' }).click();
  const tools = page.getByRole('toolbar', { name: '归档选中的作品' });
  await expect(tools.getByRole('button', { name: '归档', exact: true })).toBeDisabled();
  // 正在选的时候，点卡片是勾选，不会打开作品。
  await page.getByRole('checkbox', { name: '归档甲' }).check();
  await page.getByRole('checkbox', { name: '归档乙' }).check();
  await expect(tools.getByRole('status')).toHaveText('已选 2 部');
  await tools.getByRole('button', { name: '归档 2 部' }).click();
  await expect(notice(page)).toContainText(/已归档“归档[甲乙]”和“归档[甲乙]”/);
  await expect(workCard(page, '归档甲')).toHaveCount(0);
  await expect(workCard(page, '归档丙')).toBeVisible();

  await page.getByRole('link', { name: /^已归档 \d+$/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: '已归档' })).toBeVisible();
  await expect(archivedRow(page, '归档乙')).toContainText('刚刚归档');
  await page.getByRole('button', { name: '取回来：归档甲' }).click();
  await expect(archivedRow(page, '归档甲')).toHaveCount(0);
  await page.getByRole('link', { name: '全部作品' }).click();
  await expect(workCard(page, '归档甲')).toBeVisible();
  await expect(workCard(page, '归档乙')).toHaveCount(0);
});

test('作品很多时，归档下面的一部：提示和“撤销”看得见，焦点在“撤销”上；选几部时那一条也看得见', async ({
  page,
}) => {
  await signIn(page);
  await newWork(page, '排在下面的');
  for (let count = 0; count < 16; count += 1) await newWork(page, `排在上面 ${count}`);
  const target = workCard(page, '排在下面的');
  // 列表马上会跟着变，等最后建的也在里面了再滚，不然后来插进来的会把位置顶乱。
  await expect(workCard(page, '排在上面 15')).toHaveCount(1);
  await expect(target).toHaveCount(1);
  await target.scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: '选几部归档' }).click();
  await page.getByRole('checkbox', { name: '排在下面的' }).check();
  const tools = page.getByRole('toolbar', { name: '归档选中的作品' });
  await expect(tools.getByRole('button', { name: '归档 1 部' })).toBeInViewport({ ratio: 1 });
  await tools.getByRole('button', { name: '取消' }).click();

  await target.scrollIntoViewIfNeeded();
  await expect(page.getByRole('heading', { name: '全部作品' })).not.toBeInViewport();
  await page.getByRole('button', { name: '排在下面的：更多' }).click();
  await page.getByRole('menuitem', { name: '归档' }).click();
  const undo = notice(page).getByRole('button', { name: '撤销' });
  await expect(undo).toBeInViewport({ ratio: 1 });
  await expect(undo).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(target).toHaveCount(1);
});

test('打开着的窗口：别处归档了，马上写明只能看，表单改不了；取回来又能改，写了一半的还在', async ({
  page,
}) => {
  await signIn(page);
  const work = await newWork(page, '两个窗口');
  await page.goto(`/works/${work.id}`);
  const style = page.getByLabel('画风描述');
  await style.fill('写到一半');
  await expect(bar(page)).toHaveCount(0);
  await post(page, '/api/works/archive', { workIds: [work.id] });
  await expect(bar(page)).toContainText('只能看，不能改，也不能生成');
  await expect(style).not.toBeEditable();
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await bar(page).getByRole('button', { name: '取回来' }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(style).toHaveValue('写到一半');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存')).toBeVisible();
  // 在作品设置里归档。
  await page.getByRole('button', { name: '归档这部作品' }).click();
  await expect(bar(page)).toBeVisible();
});

/** 只算给人看，不写的。 */
const READS =
  /\/(batches\/quote|sounds\/quote|regroup\/preview|rescript\/preview|partial-quote|viewing)$/;

test('归档的作品：每一页上能点的都点一遍，没有一次要改东西；画面照样能播', async ({ page }) => {
  test.setTimeout(240_000);
  const { addShot, addCandidates, sceneId } = await openReadyShot(page, { name: '只能看' });
  await addShot({ action: '转身', text: '嗯。' });
  await addCandidates(2);
  const read = async <T>(url: string) => (await (await page.request.get(url)).json()) as T;
  const shot = await read<{
    work: { id: string };
    episode: { id: string };
    cast: { characterId: string; lookId: string }[];
    scene: { locationId?: string };
  }>(`/api/shots/${page.url().split('/').at(-1)}`);
  const { work, episode, cast } = shot;
  await post(page, `/api/works/${work.id}/scripts`, {
    ...{ requestId: crypto.randomUUID(), name: '', text: FISH },
  });
  await post(page, '/api/works/archive', { workIds: [work.id] });

  const writes: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && !READS.test(path)) writes.push(`${request.method()} ${path}`);
  });
  const shotUrl = new URL(page.url()).pathname;
  const pages = [
    shotUrl,
    `/episodes/${episode.id}`,
    `/episodes/${episode.id}?shot=${shotUrl.split('/').at(-1)}`,
    `/episodes/${episode.id}/final`,
    `/scenes/${sceneId}/stage`,
    `/works/${work.id}`,
    `/works/${work.id}/settings`,
    `/works/${work.id}/episodes`,
    `/works/${work.id}/jobs`,
    `/works/${work.id}/script`,
    `/characters/${cast[0]?.characterId}`,
    `/looks/${cast[0]?.lookId}`,
  ];
  const buttons = page
    .getByRole('main')
    .locator(
      'button:enabled:visible:not([aria-disabled=true]), summary:visible, [role=tab]:visible',
    );
  let clicked = 0;
  for (const url of pages) {
    await page.goto(url);
    await expect(bar(page)).toBeVisible();
    await page.waitForLoadState('networkidle').catch(() => {});
    const total = await buttons.count();
    for (let index = 0; index < total; index += 1) {
      const button = buttons.nth(index);
      if (!(await button.isVisible().catch(() => false))) continue;
      const isClicked = await button.click({ timeout: 1500 }).then(
        () => true,
        () => false,
      );
      if (isClicked) clicked += 1;
      // 弹出来的菜单里，能点的只有看的，也点一下。
      const item = page.locator('[role=menuitem]:visible:not([data-disabled])').first();
      if (await item.isVisible().catch(() => false))
        await item.click({ timeout: 1500 }).catch(() => {});
      await page.keyboard.press('Escape');
      if (new URL(page.url()).pathname + new URL(page.url()).search !== url) {
        await page.goto(url);
        await expect(bar(page)).toBeVisible();
      }
    }
    // 快捷键也一样。
    await page.keyboard.press('1');
    await page.keyboard.press('2');
  }
  expect(clicked).toBeGreaterThan(60);
  expect(writes).toEqual([]);

  await page.goto(shotUrl);
  await page.getByRole('button', { name: '同步播放' }).click();
  await expect(page.getByRole('button', { name: '暂停' })).toBeVisible();
});

test('删除：先归档；写清会删掉什么，名称打对了才能删；删了就没有了，花过的钱还在', async ({
  page,
}) => {
  const { addCandidates } = await openReadyShot(page, { name: '不要了的' });
  await addCandidates(1);
  const { work } = (await (
    await page.request.get(`/api/shots/${page.url().split('/').at(-1)}`)
  ).json()) as { work: { id: string } };
  await post(page, '/api/works/archive', { workIds: [work.id] });
  await page.goto('/works/archived');
  await page.getByRole('button', { name: '删除：不要了的' }).click();
  const dialog = page.getByRole('dialog', { name: '删除“不要了的”', exact: true });
  await expect(dialog).toContainText(
    /1 集，1 个镜头，1 个角色，1 个地点，1 个视频，.*个文件，\d+ MB/,
  );
  await expect(dialog).toContainText('删了找不回来');
  await expect(dialog).toContainText('以前做的备份里还有它');
  const remove = dialog.getByRole('button', { name: '永久删除' });
  const name = dialog.getByLabel(/把作品的名称/);
  await expect(name).toBeFocused();
  await expect(remove).toBeDisabled();
  await name.fill('不要了');
  await expect(remove).toBeDisabled();
  await expect(dialog).toContainText('和作品的名称还不一样');
  await name.fill('不要了的');
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await checkAccessibility(theme)(page, '删除作品', { popup: true });
  }
  await remove.click();
  await expect(dialog).toHaveCount(0);
  await expect(archivedRow(page, '不要了的')).toHaveCount(0);
  const deleted = page.getByRole('region', { name: '已删除的作品' });
  await expect(deleted.getByRole('row').filter({ hasText: '不要了的' })).toContainText(
    /模拟，没有花钱/,
  );
  const { deleted: list } = (await (
    await page.request.get('/api/works/archived')
  ).json()) as ArchivedWorks;
  expect(list.map((one) => one.id)).toContain(work.id);
  await page.goto(`/works/${work.id}`);
  await expect(page.getByText('没有这部作品')).toBeVisible();
});

test('钱没有结清时不能删，写明为什么，和去哪里处理', async ({ page }) => {
  await signIn(page);
  const work = await newWork(page, '还没结清');
  await post(page, '/api/works/archive', { workIds: [work.id] });
  await page.route('**/contents', async (route) => {
    const response = await route.fetch();
    const blocked = ['有 1 个生成不确定有没有扣费，先在“生成记录”里处理'];
    await route.fulfill({ response, json: { ...(await response.json()), blocked } });
  });
  await page.goto('/works/archived');
  await page.getByRole('button', { name: '删除：还没结清' }).click();
  const dialog = page.getByRole('dialog', { name: '删除“还没结清”' });
  await expect(dialog.getByRole('region', { name: '现在不能删' })).toContainText(
    '不确定有没有扣费',
  );
  await expect(dialog.getByRole('button', { name: '永久删除' })).toHaveCount(0);
  await dialog.getByRole('link', { name: '去生成记录' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '还没结清' })).toBeVisible();
  await expect(bar(page)).toBeVisible();
});

test('归档的几处，深浅两色都看得清', async ({ page }) => {
  await openScript(page, '看得清', FISH);
  const work = new URL(page.url()).pathname.split('/')[2];
  await post(page, '/api/works/archive', { workIds: [work] });
  await expect(bar(page)).toBeVisible(SLOW);
  for (const theme of THEMES) {
    const check = checkAccessibility(theme);
    await inTheme(page, theme);
    await expect(bar(page)).toBeVisible();
    await check(page, '归档的作品');
  }
  await page.goto('/works/archived');
  for (const theme of THEMES) {
    await inTheme(page, theme);
    await expect(archivedRow(page, '看得清')).toBeVisible();
    await checkAccessibility(theme)(page, '已归档');
  }
  await page.goto('/works');
  await newWork(page, '还在做');
  for (const theme of THEMES) {
    await inTheme(page, theme);
    await page.getByRole('button', { name: '选几部归档' }).click();
    await page.getByRole('checkbox', { name: '还在做' }).first().check();
    await checkAccessibility(theme)(page, '正在选');
  }
});
