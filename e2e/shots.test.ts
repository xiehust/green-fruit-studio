import { expect, type Page, test } from '@playwright/test';
import {
  answer,
  approveButton,
  choose,
  createItem,
  createLook,
  createWork,
  loseNextResponse,
  openReadyShot,
  openStep,
  openTab,
  save,
  signIn,
  uploadImage,
  uploadLookImages,
  workCard,
} from './support.ts';

/** 作品里有一个地点，建好一集和一场，停在这一集的页面。 */
async function createScene(page: Page, work: string) {
  await createWork(page, work);
  await openStep(page, '设定');
  await createItem(page, '新建地点', '旧站台', '雨后积水');
  await page.getByRole('link', { name: `← ${work}` }).click();
  await openEpisodes(page);
  await newEpisode(page, '重逢');
  await newScene(page, '雨夜');
}
/** 还没有集的时候，分镜这一步就是新建集的地方。 */
const openEpisodes = (page: Page) => openStep(page, '分镜');

async function newEpisode(page: Page, title: string) {
  await page.getByLabel('标题（可以不填）').fill(title);
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(title);
}

async function newScene(page: Page, time: string) {
  const form = page.locator('form').filter({ hasText: '新建一场' });
  await choose(form.getByLabel('地点'), 1);
  await form.getByLabel('时间和光线').fill(time);
  await form.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('region', { name: time })).toBeVisible();
}

const addShot = (page: Page) => page.getByRole('button', { name: '新建镜头' }).click();
const status = (page: Page) => page.getByRole('status');

test('从定稿到镜头：写画面和台词，说明还缺配音，看到拼好的提示词', async ({ page }) => {
  await signIn(page);
  await createLook(page, '镜头流程');
  await uploadLookImages(page);
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();
  await page.getByRole('link', { name: '← 阿栀' }).click();
  await page.getByRole('link', { name: '← 镜头流程' }).click();
  await createItem(page, '新建地点', '旧站台', '雨后积水');
  await page.getByRole('link', { name: '← 镜头流程' }).click();

  await openEpisodes(page);
  await newEpisode(page, '重逢');
  await newScene(page, '雨夜');
  await addShot(page);
  await expect(page.getByRole('heading', { name: '镜头 1' })).toBeVisible();
  // 不常用的字段默认收起。
  await expect(page.getByLabel('焦距和景深')).toBeHidden();
  await openTab(page, '生成');
  await expect(page.getByText('地点“旧站台”还没有定稿')).toBeVisible();
  await openTab(page, '画面和台词');

  await choose(page.getByLabel('景别'), '近景');
  await choose(page.getByLabel('运镜'), '推近');
  await page.getByLabel('动作').fill('阿栀微抬伞沿');
  await choose(page.getByRole('button', { name: '添加出场角色' }), '阿栀 · 校服');
  await page.getByRole('button', { name: '加一句台词' }).click();
  await page.getByLabel('台词原文').fill('你说过会等我的。');
  await page.getByLabel('语气').fill('克制');
  await page.getByText('更多画面设置').click();
  await page.getByLabel('焦距和景深').fill('85mm，浅景深');
  await save(page);
  await expect(status(page)).toHaveText('已保存');

  const shotPage = page.url();
  await page.goto(shotPage.replace(/shots.*/, 'works'));
  await workCard(page, '镜头流程').getByRole('link').click();
  await openStep(page, '设定');
  await page.getByRole('link', { name: '旧站台' }).click();
  await uploadImage(page, '上传全景');
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();

  await page.goto(shotPage);
  await expect(page.getByLabel('台词原文')).toHaveValue('你说过会等我的。');
  await openTab(page, '生成');
  await expect(page.getByText('镜头 1 有 1 句台词还没有配音')).toBeVisible();
  await page.getByText('查看将要发给 模拟 MiniMax H3 的内容').click();
  const prompt = page.locator('.prompt');
  await expect(prompt).toContainText('人物1开口说：“你说过会等我的。”语气：克制。');
  await expect(prompt).toContainText('近景。焦距和景深：85mm，浅景深。');
  await expect(prompt).not.toContainText('阿栀');
  await expect(page.getByRole('definition').first()).toHaveText('阿栀·校服 正面');

  // 台词加长到说不完时，保存后马上提示。
  await openTab(page, '画面和台词');
  await page
    .getByLabel('台词原文')
    .fill('你说过会等我的，可是我等了整整三年，你一次也没有回来过。');
  await save(page);
  await openTab(page, '生成');
  await expect(page.getByText('镜头 1 的台词要')).toBeVisible();
});

test('双人对白：台词轮换说话人，站位自动展开，列出换掉的名字，能去下一个镜头', async ({ page }) => {
  await signIn(page);
  await createLook(page, '双人对白');
  await uploadLookImages(page);
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();
  await page.getByRole('link', { name: '← 阿栀' }).click();
  await page.getByRole('link', { name: '← 双人对白' }).click();
  await createItem(page, '新建角色', '小雨', '');
  await createItem(page, '新建造型', '雨衣', '');
  await uploadLookImages(page);
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();
  await page.getByRole('link', { name: '← 小雨' }).click();
  await page.getByRole('link', { name: '← 双人对白' }).click();
  await createItem(page, '新建地点', '旧站台', '');
  await uploadImage(page, '上传全景');
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();
  await page.getByRole('link', { name: '← 双人对白' }).click();
  await openEpisodes(page);
  await newEpisode(page, '重逢');
  await newScene(page, '夜');
  await addShot(page);
  await openTab(page, '生成');
  await expect(page.getByText('镜头 1 的动作和台词都是空的')).toBeVisible();
  await openTab(page, '画面和台词');
  const blocking = page.getByLabel('开场站位', { exact: true });
  await expect(blocking).toBeHidden();

  await choose(page.getByRole('button', { name: '添加出场角色' }), '阿栀 · 校服');
  await choose(page.getByRole('button', { name: '添加出场角色' }), '小雨 · 雨衣');
  await expect(blocking).toBeVisible();
  await page.getByLabel('动作').fill('夜里小雨撑伞走进小雨里');
  for (const text of ['你来了。', '我来了。', '走吧。']) {
    await page.getByRole('button', { name: '加一句台词' }).click();
    await page.getByLabel('台词原文').last().fill(text);
  }
  const speakers = page.getByLabel('说话的角色');
  for (const [index, name] of ['阿栀', '小雨', '阿栀'].entries()) {
    await expect(speakers.nth(index)).toHaveText(name);
  }
  // 没保存就去看别的标签，先问；先不保存的话，说明检查的不是现在写的，写的还在。
  const generate = page.getByRole('tab', { name: /^生成/ });
  const unsaved = page.getByText('这里检查和生成的都是上次保存的内容');
  await generate.click();
  await answer(page, '画面和台词还没有保存', '留在这里');
  await expect(page.getByLabel('动作')).toHaveValue('夜里小雨撑伞走进小雨里');
  await generate.click();
  await answer(page, '画面和台词还没有保存', '先不保存');
  await expect(unsaved).toBeVisible();
  await page.getByRole('button', { name: '回去保存' }).click();
  await page.getByLabel('时长（秒）').fill('4.5');
  await generate.click();
  await answer(page, '画面和台词还没有保存', '保存并继续');
  await expect(unsaved).toBeHidden();
  await expect(page.getByText('请把时长改成 5')).toBeVisible();
  const replaced = page.getByRole('region', { name: '角色名的替换' });
  await expect(replaced).toContainText('小雨 → 人物2，共 2 处');
  await expect(replaced).toContainText('镜头 1 的动作：夜里小雨撑伞走进小雨里');
  await expect(replaced.locator('mark')).toHaveText(['小雨', '小雨']);

  await page.getByRole('link', { name: '← 第 1 集 · 重逢' }).click();
  await addShot(page);
  await expect(page.getByRole('heading', { name: '镜头 2' })).toBeVisible();
  await page.getByRole('link', { name: '上一个：镜头 1' }).click();
  await openTab(page, '画面和台词');
  await expect(page.getByLabel('动作')).toHaveValue('夜里小雨撑伞走进小雨里');
  await page.getByRole('link', { name: '下一个：镜头 2' }).click();
  await expect(page.getByRole('heading', { name: '镜头 2' })).toBeVisible();
  await expect(page.getByLabel('动作')).toHaveValue('');
});

test('调整镜头顺序和删除后，编号不变；没写完的内容还在', async ({ page }) => {
  await signIn(page);
  await createScene(page, '镜头顺序');
  for (const number of [1, 2, 3]) {
    await addShot(page);
    await expect(page.getByRole('heading', { name: `镜头 ${number}` })).toBeVisible();
    await page.getByRole('link', { name: '← 第 1 集 · 重逢' }).click();
  }
  const numbers = () => page.getByRole('link', { name: /^镜头 \d$/ }).allTextContents();
  const draft = page.locator('form').filter({ hasText: '新建一场' }).getByLabel('时间和光线');
  await draft.fill('写到一半');

  await page.getByRole('button', { name: '上移镜头 3' }).click();
  await expect.poll(numbers).toEqual(['镜头 1', '镜头 3', '镜头 2']);
  await page.getByRole('button', { name: '下移镜头 1' }).click();
  await expect.poll(numbers).toEqual(['镜头 3', '镜头 1', '镜头 2']);
  await page.getByRole('button', { name: '删除镜头 1' }).click();
  await answer(page, '删除镜头 1？它的台词也会一起删除', '删除');
  await expect.poll(numbers).toEqual(['镜头 3', '镜头 2']);
  await expect(draft).toHaveValue('写到一半');

  await page.getByRole('button', { name: '删除第 1 场' }).click();
  await answer(page, '删除第 1 场？', '删除');
  await expect(page.getByRole('alert')).toContainText('这一场里还有镜头，请先删除它们');
  await addShot(page);
  await answer(page, '有未保存的修改', '离开，不保存');
  await expect(page.getByRole('heading', { name: '镜头 4' })).toBeVisible();
});

test('新建一集或一场写到一半时，离开前先确认，不同意就不离开也不新建', async ({ page }) => {
  await signIn(page);
  await createScene(page, '离开确认');
  const episode = page.url();
  const draft = page.locator('form').filter({ hasText: '新建一场' }).getByLabel('时间和光线');
  await draft.fill('写到一半');
  await addShot(page);
  await answer(page, '有未保存的修改', '留在这里');
  await expect(page).toHaveURL(episode);
  await expect(draft).toHaveValue('写到一半');
  await expect(page.getByText('还没有镜头')).toBeVisible();

  await addShot(page);
  await answer(page, '有未保存的修改', '离开，不保存');
  // 只问一次，之后直接到新镜头。
  await expect(page.getByRole('heading', { name: '镜头 1' })).toBeVisible();

  await page.goto(episode);
  await page.getByRole('link', { name: '← 离开确认：集和镜头' }).click();
  await page.getByLabel('标题（可以不填）').fill('写到一半');
  await openStep(page, '设定');
  await answer(page, '有未保存的修改', '留在这里');
  await expect(page.getByLabel('标题（可以不填）')).toHaveValue('写到一半');
  // 建好以后离开，不用再确认。
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('写到一半');
});

test('新建镜头没收到回答，再点一次不会多建', async ({ page }) => {
  await signIn(page);
  await createScene(page, '镜头重试');
  await loseNextResponse(page, '**/api/scenes/*/shots', 'POST');
  await addShot(page);
  await expect(page.getByRole('alert')).toContainText('不确定有没有建好');
  await addShot(page);
  await expect(page.getByRole('heading', { name: '镜头 1' })).toBeVisible();
  await page.getByRole('link', { name: '← 第 1 集 · 重逢' }).click();
  await expect(page.getByRole('link', { name: /^镜头 \d$/ })).toHaveCount(1);
});

test('两个页面改同一个镜头，提示冲突，不会互相覆盖；站位分开保存', async ({ page, context }) => {
  await signIn(page);
  await createScene(page, '镜头冲突');
  await addShot(page);
  await expect(page.getByRole('heading', { name: '镜头 1' })).toBeVisible();
  const other = await context.newPage();
  await other.goto(page.url());
  await other.getByLabel('动作').fill('另一页写的动作');
  await save(other);
  await expect(status(other)).toHaveText('已保存');

  await page.getByLabel('动作').fill('这一页写的动作');
  await page.getByText('开场站位（可以留空').click();
  await page.getByLabel('开场站位', { exact: true }).fill('阿栀在左');
  const blocking = page.locator('form').filter({ has: page.getByLabel('开场站位') });
  await blocking.getByRole('button', { name: '保存' }).click();
  await expect(blocking.getByRole('status')).toHaveText('已保存');
  // 保存站位不影响还没保存的镜头内容，也不会让它冲突。
  await expect(page.getByLabel('动作')).toHaveValue('这一页写的动作');

  await page.getByRole('button', { name: '保存' }).first().click();
  await expect(page.getByRole('alert')).toContainText('动作：另一页写的动作');
  await expect(page.getByLabel('动作')).toHaveValue('这一页写的动作');
});

test('打开一集时，进展和镜头表一起出现，按钮不会挪走；没有读到进展时照样能编辑', async ({
  page,
}) => {
  await openReadyShot(page, { name: '不挪走' });
  await page.getByRole('link', { name: '← 第 1 集 · 重逢' }).click();
  await expect(page.getByRole('region', { name: '这一集的进展' })).toBeVisible();
  const release = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  await page.route('**/api/episodes/*/progress', async (route) => {
    asked.resolve();
    await release.promise;
    await route.fallback();
  });
  await page.reload();
  const remove = page.getByRole('button', { name: '删除镜头 1' });
  // 开始读进展时，场和镜头都已经读到了，留一点时间显示出来。
  await asked.promise;
  await page.waitForTimeout(500);
  await expect(page.getByText('正在读取…').first()).toBeVisible();
  await expect(remove).toHaveCount(0);
  release.resolve();
  await expect(remove).toBeVisible();
  // 第一次看到按钮时，上面的进展已经在了。
  expect(await page.getByRole('region', { name: '这一集的进展' }).isVisible()).toBe(true);

  await page.route('**/api/episodes/*/progress', (route) => route.abort());
  await page.reload();
  await expect(page.getByRole('alert').first()).toContainText('没有读到最新内容');
  await remove.click();
  await answer(page, '删除镜头 1？', '取消');
});
