import { expect, type Page, test } from '@playwright/test';
import { makeImage } from '../test/support/images.ts';
import { createWork, loseNextResponse, save, signIn } from './support.ts';

/** 填好名称和描述并新建，停在新建好的那一页。 */
async function createItem(page: Page, link: string, name: string, description: string) {
  await page.getByRole('link', { name: link }).click();
  const label = { 新建角色: '固定称呼', 新建造型: '造型名称', 新建地点: '地点名称' }[link] ?? '';
  await page.getByLabel(label).fill(name);
  await page.getByLabel(/描述/).fill(description);
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
}

async function uploadImage(page: Page, button: string, color = '#3f7a28') {
  const buffer = await makeImage({ color });
  await page
    .getByLabel(button, { exact: true })
    .setInputFiles({ name: '随便什么名字.txt', mimeType: 'text/plain', buffer });
}

/** 从作品页进入角色和地点，建好一个角色和它的造型，停在造型页。 */
async function createLook(page: Page, work: string) {
  await createWork(page, work);
  await page.getByRole('link', { name: '角色和地点' }).click();
  await createItem(page, '新建角色', '阿栀', '黑色长发，左眼下有一颗痣');
  await createItem(page, '新建造型', '校服', '白衬衫，袖口挽起');
}

async function uploadLookImages(page: Page) {
  await uploadImage(page, '上传正面', '#3f7a28');
  await expect(page.getByRole('img', { name: '正面' })).toBeVisible();
  await uploadImage(page, '上传侧面', '#28507a');
  await expect(page.getByRole('img', { name: '侧面' })).toBeVisible();
  await uploadImage(page, '上传脸部特写', '#7a2850');
  await expect(page.getByRole('img', { name: '脸部特写' })).toBeVisible();
}

const approveButton = (page: Page) => page.getByRole('button', { name: '确认定稿' });

test('建角色和造型，上传三张图，定稿，再改描述后显示有改动', async ({ page }) => {
  await signIn(page);
  await createLook(page, '定稿流程');
  await expect(page.getByText('只能使用虚构人物')).toBeVisible();
  await expect(approveButton(page)).toBeDisabled();
  await expect(page.getByText('还缺正面、侧面、脸部特写图')).toBeVisible();

  await uploadLookImages(page);
  // 图片真的显示出来了，不只是有一个标签。
  await expect(page.getByRole('img', { name: '正面' })).toHaveJSProperty('naturalWidth', 600);

  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();
  await expect(approveButton(page)).toBeHidden();

  await page.getByLabel('外观描述').fill('米色毛衣');
  await save(page);
  await expect(page.getByText('有改动，还没有重新定稿。镜头用的仍然是第 1 版定稿')).toBeVisible();
  const version = page.getByRole('group').filter({ hasText: '第 1 版（当前定稿）' });
  await expect(version).toContainText('白衬衫，袖口挽起');
  await expect(version).not.toContainText('米色毛衣');

  await page.reload();
  await expect(page.getByLabel('外观描述')).toHaveValue('米色毛衣');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('有改动，还没有重新定稿');

  // 在作品的总览里也能看出来。
  await page.getByRole('link', { name: '← 阿栀' }).click();
  await page.getByRole('link', { name: '← 定稿流程' }).click();
  await expect(page.getByRole('row', { name: /阿栀/ })).toContainText('有改动，还没有重新定稿');
  await expect(page.getByText('还有 1 个没有定稿：阿栀 · 校服')).toBeVisible();
});

test('未保存的修改不能定稿；保存后定稿的就是看到的内容', async ({ page }) => {
  await signIn(page);
  await createLook(page, '未保存');
  await uploadLookImages(page);
  await page.getByLabel('外观描述').fill('还没保存的描述');
  await expect(approveButton(page)).toBeDisabled();
  await expect(page.getByText('有未保存的修改，保存后才能定稿')).toBeVisible();
  await save(page);
  await approveButton(page).click();
  await expect(page.getByRole('group')).toContainText('还没保存的描述');
});

test('别人刚换过图时不能定稿，换成最新内容核对后可以', async ({ page, browser }) => {
  await signIn(page);
  await createLook(page, '核对版本');
  await uploadLookImages(page);

  const other = await (await browser.newContext()).newPage();
  await signIn(other);
  await other.goto(page.url());
  const before = await page.getByRole('img', { name: '正面' }).getAttribute('src');
  await uploadImage(other, '更换正面', '#c08000');
  await expect(other.getByRole('img', { name: '正面' })).not.toHaveAttribute('src', before ?? '');
  await other.getByLabel('外观描述').fill('别人改的描述');
  await save(other);
  await expect(other.getByText('已保存')).toBeVisible();

  await approveButton(page).click();
  await expect(page.getByRole('alert')).toContainText('刚被改过，没有定稿');
  await expect(page.getByRole('img', { name: '正面' })).not.toHaveAttribute('src', before ?? '');
  await expect(page.getByLabel('外观描述')).toHaveValue('别人改的描述');
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();
});

test('上传图片时，没保存的文字还在；伪装的图片被拒并说明原因', async ({ page }) => {
  await signIn(page);
  await createLook(page, '上传提示');
  await page.getByLabel('外观描述').fill('写到一半的描述');
  await uploadImage(page, '上传正面');
  await expect(page.getByRole('img', { name: '正面' })).toBeVisible();
  await expect(page.getByLabel('外观描述')).toHaveValue('写到一半的描述');

  await page.getByLabel('上传侧面').setInputFiles({
    name: '侧面.png',
    mimeType: 'image/png',
    buffer: Buffer.from('<!doctype html><script>alert(1)</script>'),
  });
  await expect(page.getByRole('alert')).toContainText('这不是能识别的图片');
  await page.getByLabel('上传侧面').setInputFiles({
    name: '侧面.png',
    mimeType: 'image/png',
    buffer: await makeImage({ width: 100, height: 100 }),
  });
  await expect(page.getByRole('alert')).toContainText('100×100 像素，太小');
});

test('上传成功但没收到回答，再试一次不会误报，也不会多传', async ({ page }) => {
  await signIn(page);
  await createWork(page, '上传重试');
  await page.getByRole('link', { name: '角色和地点' }).click();
  await createItem(page, '新建地点', '旧站台', '雨后');
  await loseNextResponse(page, '**/images?*', 'POST');
  await uploadImage(page, '上传其他角度');
  await expect(page.getByRole('alert')).toContainText('不确定有没有上传成功');
  await page.getByRole('button', { name: '再试一次' }).click();
  await expect(page.getByRole('img', { name: '其他角度' })).toHaveCount(1);
  await expect(page.getByRole('alert')).toBeHidden();
});

test('选音色；没定稿的地点可以删除，有定稿的只能停用', async ({ page }) => {
  await signIn(page);
  await createWork(page, '音色和停用');
  await page.getByRole('link', { name: '角色和地点' }).click();
  await createItem(page, '新建角色', '陆沉', '');
  await page.getByLabel('音色').selectOption({ index: 1 });
  await expect(page.getByLabel('音色')).toContainText('［模拟］');
  await save(page);
  await expect(page.getByRole('status')).toHaveText('已保存');
  await page.getByRole('link', { name: '← 音色和停用' }).click();
  await expect(page.getByRole('row', { name: /陆沉/ })).toContainText('已选');

  page.on('dialog', (dialog) => dialog.accept());
  await createItem(page, '新建地点', '临时地点', '');
  await page.getByRole('button', { name: '删除' }).click();
  await expect(page.getByText('还没有地点')).toBeVisible();

  await createItem(page, '新建地点', '旧站台', '雨后');
  await uploadImage(page, '上传全景');
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();
  await expect(page.getByRole('button', { name: '删除' })).toBeHidden();
  await expect(page.getByText('不能删除，只能停用')).toBeVisible();
  await page.getByRole('button', { name: '停用' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('已停用');
  await page.getByRole('button', { name: '恢复使用' }).click();
  await expect(page.getByRole('heading', { level: 1 })).not.toContainText('已停用');
});
