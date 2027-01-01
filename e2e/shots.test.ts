import { expect, type Page, test } from '@playwright/test';
import {
  answer,
  approveButton,
  choose,
  createItem,
  createLook,
  createWork,
  fromShotMenu,
  listedShot,
  loseNextResponse,
  newScene,
  newShot,
  openReadyShot,
  openStep,
  openTab,
  save,
  shotList,
  signIn,
  stayBehind,
  stepLink,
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
  await newScene(page, 1, '雨夜');
}
/** 还没有集的时候，分镜这一步就是新建集的地方。 */
const openEpisodes = (page: Page) => openStep(page, '分镜');

async function newEpisode(page: Page, title: string) {
  await page.getByLabel('标题（可以不填）').fill(title);
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByText('还没有场。在左边点“新建一场”')).toBeVisible();
}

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
  await newScene(page, 1, '雨夜');
  await newShot(page);
  await expect(page.getByRole('heading', { name: '镜头 1' })).toBeVisible();
  // 不常用的字段默认收起。
  await expect(page.getByLabel('焦距和景深')).toBeHidden();
  await openTab(page, '生成');
  await expect(
    page.getByRole('region', { name: '生成视频' }).getByText('地点“旧站台”还没有定稿'),
  ).toBeVisible();
  await openTab(page, '画面和台词');

  await page.getByRole('radio', { name: '近景', exact: true }).check();
  await choose(page.getByLabel('运镜'), '推近');
  await page.getByLabel('动作').fill('阿栀微抬伞沿');
  await choose(page.getByRole('button', { name: '添加出场角色' }), '阿栀 · 校服');
  await page.getByRole('button', { name: '加一句台词' }).click();
  await page.getByLabel('台词原文').fill('你说过会等我的。');
  await page.getByLabel('语气').fill('克制');
  await page.getByRole('combobox', { name: '说之前停' }).click();
  await page.getByRole('option', { name: '1.5 秒' }).click();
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
  // 发给模型的时间，从停过之后算起。
  await expect(prompt).toContainText('1.5 秒到 3.3 秒，人物1开口说');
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
  await expect(
    page.getByRole('region', { name: '生成视频' }).getByText('镜头 1 的台词要'),
  ).toBeVisible();
});

test('写好了却还不能生成：列表和打开的标签里都写明缺什么，能直接去处理', async ({ page }) => {
  const { change, create, characterId, shotId, addShot } = await openReadyShot(page, {
    name: '缺什么',
  });
  const look = await create(`/api/characters/${characterId}/looks`, {
    name: '雨衣',
    description: '黄色雨衣',
  });
  await change(`/api/shots/${shotId}`, 2, { cast: [{ characterId, lookId: look.id }] });
  await addShot({ durationMs: 3000 });
  await page.reload();
  const content = page.getByRole('tabpanel', { name: '画面和台词' });
  await expect(listedShot(page, 1)).toContainText('还不能生成：造型“阿栀·雨衣”还没有定稿');
  await expect(content).toContainText('还不能生成视频');
  await expect(content.getByRole('link', { name: '去看造型' })).toHaveAttribute(
    'href',
    `/looks/${look.id}`,
  );
  await listedShot(page, 2).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('镜头 2');
  await expect(listedShot(page, 2)).toContainText(
    '还不能生成：MiniMax H3 只能生成 4 到 15 的整数秒',
  );
  await expect(content).toContainText('还不能生成视频');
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
  await newScene(page, 1, '夜');
  await newShot(page);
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
  await expect(
    page.getByRole('region', { name: '生成视频' }).getByText('请把时长改成 5'),
  ).toBeVisible();
  const replaced = page.getByRole('region', { name: '角色名的替换' });
  await expect(replaced).toContainText('小雨 → 人物2，共 2 处');
  await expect(replaced).toContainText('镜头 1 的动作：夜里小雨撑伞走进小雨里');
  await expect(replaced.locator('mark')).toHaveText(['小雨', '小雨']);

  await newShot(page);
  await expect(page.getByRole('heading', { name: '镜头 2' })).toBeVisible();
  await listedShot(page, 1).click();
  await openTab(page, '画面和台词');
  await expect(page.getByLabel('动作')).toHaveValue('夜里小雨撑伞走进小雨里');
  await listedShot(page, 2).click();
  await expect(page.getByRole('heading', { name: '镜头 2' })).toBeVisible();
  await expect(page.getByLabel('动作')).toHaveValue('');
});

test('调整镜头顺序和删除别的镜头，编号不变，正在写的内容还在；新建之前先问', async ({ page }) => {
  await signIn(page);
  await createScene(page, '镜头顺序');
  for (const number of [1, 2, 3]) {
    await newShot(page);
    await expect(page.getByRole('heading', { name: `镜头 ${number}` })).toBeVisible();
  }
  const numbers = () => shotList(page).locator('[data-shot] .side-name').allTextContents();
  const draft = page.getByLabel('动作');
  await draft.fill('写到一半');

  await fromShotMenu(page, 3, '上移');
  await expect.poll(numbers).toEqual(['镜头 1', '镜头 3', '镜头 2']);
  await fromShotMenu(page, 1, '下移');
  await expect.poll(numbers).toEqual(['镜头 3', '镜头 1', '镜头 2']);
  await fromShotMenu(page, 1, '删除');
  await answer(page, '删除镜头 1？它的台词也会一起删除', '删除');
  await expect.poll(numbers).toEqual(['镜头 3', '镜头 2']);
  await expect(draft).toHaveValue('写到一半');

  const shot = page.url();
  await newShot(page);
  await answer(page, '有未保存的修改', '留在这里');
  await expect(page).toHaveURL(shot);
  await expect(draft).toHaveValue('写到一半');
  await expect.poll(numbers).toEqual(['镜头 3', '镜头 2']);
  await newShot(page);
  await answer(page, '有未保存的修改', '离开，不保存');
  // 只问一次，之后直接到新镜头。
  await expect(page.getByRole('heading', { name: '镜头 4' })).toBeVisible();
});

test('新建一集写到一半时，离开前先确认；建好以后离开，不用再确认', async ({ page }) => {
  await signIn(page);
  await createScene(page, '离开确认');
  await page.getByRole('button', { name: /换一集$/ }).click();
  await page.getByRole('menuitem', { name: '管理全部集' }).click();
  await page.getByLabel('标题（可以不填）').fill('写到一半');
  await stepLink(page, '设定').click();
  await answer(page, '有未保存的修改', '留在这里');
  await expect(page.getByLabel('标题（可以不填）')).toHaveValue('写到一半');
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('banner')).toContainText('第 2 集 · 写到一半');
  await expect(page.getByText('还没有场。在左边点“新建一场”')).toBeVisible();
});

test('新建镜头没收到回答，再点一次不会多建', async ({ page }) => {
  await signIn(page);
  await createScene(page, '镜头重试');
  await loseNextResponse(page, '**/api/scenes/*/shots', 'POST');
  await newShot(page);
  await expect(page.getByRole('alert')).toContainText('不确定有没有建好');
  await expect(page.getByRole('alert')).toBeInViewport();
  await newShot(page);
  await expect(page.getByRole('heading', { name: '镜头 1' })).toBeVisible();
  await expect(shotList(page).locator('[data-shot]')).toHaveCount(1);
});

test('两个页面改同一个镜头，提示冲突，不会互相覆盖；站位分开保存', async ({ page, context }) => {
  await stayBehind(page);
  await signIn(page);
  await createScene(page, '镜头冲突');
  await newShot(page);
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

  await page.getByRole('button', { name: '保存', exact: true }).first().click();
  await expect(page.getByRole('alert')).toContainText('动作：另一页写的动作');
  await expect(page.getByLabel('动作')).toHaveValue('这一页写的动作');
});

test('没有读到进度时，列表照样能用，写明没有读到，可以重试', async ({ page }) => {
  const { addShot } = await openReadyShot(page, { name: '进度没读到' });
  await addShot();
  await page.route('**/api/episodes/*/progress', (route) => route.abort());
  await page.reload();
  await expect(page.getByRole('banner')).toContainText('没读到最新进度');
  await listedShot(page, 2).click();
  await expect(page.getByRole('heading', { name: '镜头 2' })).toBeVisible();
  await fromShotMenu(page, 1, '删除');
  await answer(page, '删除镜头 1？', '取消');
  await page.unroute('**/api/episodes/*/progress');
  await page.getByRole('banner').getByRole('button', { name: '现在再试' }).click();
  await expect(listedShot(page, 1)).toContainText('没生成');
});

/** 让几个接口读不到，返回一个恢复的函数。 */
async function breakReads(page: Page, ...urls: string[]) {
  for (const url of urls) await page.route(url, (route) => route.abort());
  return async () => {
    for (const url of urls) await page.unroute(url);
  };
}
for (const [what, url] of [
  ['任务', '**/api/shots/*/jobs'],
  ['报价', '**/api/segments/*/preview*'],
  ['模型列表', '**/api/video-models'],
] as const) {
  test(`${what}没有读到时，画面和台词照样能改、能存；重试之后都能用，写到一半的还在`, async ({
    page,
  }) => {
    await openReadyShot(page, { name: `读不到${what}` });
    const restore = await breakReads(page, url);
    await page.reload();
    const action = page.getByLabel('动作');
    await action.fill('收起伞');
    await save(page);
    await expect(status(page).filter({ hasText: '已保存' })).toBeVisible();
    await openTab(page, '生成');
    const failed = page.getByRole('tabpanel', { name: /^生成/ }).getByText('读取失败');
    await expect(failed).toBeInViewport();
    await openTab(page, '记录');
    if (what === '任务') await expect(page.getByRole('tabpanel')).toContainText('读取失败');
    else await expect(page.getByRole('tabpanel')).toContainText('还没有生成过');

    await openTab(page, '画面和台词');
    await action.fill('写到一半');
    await page.getByRole('tab', { name: /^生成/ }).click();
    await answer(page, '画面和台词还没有保存', '先不保存');
    await restore();
    // 网好了之后页面也会自己再读，读到了就不用点“重试”。
    const retry = page.getByRole('tabpanel').getByRole('button', { name: '重试' });
    await expect(async () => {
      if (await retry.isVisible()) await retry.click({ timeout: 1000 });
      const generate = page.getByRole('button', { name: /^生成视频，预计/ });
      await expect(generate).toBeVisible({ timeout: 1000 });
    }).toPass();
    await openTab(page, '画面和台词');
    await expect(action).toHaveValue('写到一半');
    await expect(page.getByRole('region', { name: '候选', exact: true })).toBeVisible();
  });
}

test('后来没有读到最新的任务时，提示一直看得到，不挡住保存；重新读到就收起', async ({ page }) => {
  await openReadyShot(page, { name: '后来没读到', text: '你来了。' });
  const restore = await breakReads(page, '**/api/shots/*/jobs');
  const action = page.getByLabel('动作');
  await action.fill('收起伞');
  await save(page);
  const problem = page.getByRole('alert').filter({ hasText: '没有读到最新内容' });
  await expect(problem).toBeInViewport({ ratio: 1 });
  // 拉到最下面也还在。
  await page.getByLabel('开场站位').first().scrollIntoViewIfNeeded();
  await expect(problem).toBeInViewport({ ratio: 1 });
  await action.fill('撑开伞');
  await save(page);
  await expect(status(page).filter({ hasText: '已保存' })).toBeInViewport({ ratio: 1 });
  await restore();
  // 网好了之后页面也会自己再读，读到了就不用点。
  const retry = problem.getByRole('button', { name: '重新读取' });
  await expect(async () => {
    if (await retry.isVisible()) await retry.click({ timeout: 1000 });
    await expect(problem).toBeHidden({ timeout: 1000 });
  }).toPass();
});
