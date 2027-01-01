/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test';
import {
  answer,
  approveButton,
  choose,
  clickPaid,
  createItem,
  createLook,
  dropNextRequest,
  fillBudget,
  fromShotMenu,
  loseNextResponse,
  newScene,
  newShot,
  openFromMenu,
  openReadyShot,
  openStep,
  openTab,
  save,
  shotList,
  signIn,
  stayBehind,
  uploadImage,
  uploadLookImages,
} from './support.ts';

/** 没打开的标签里的也找得到，只看文字时不用先打开。要点的先用 openTab。 */
const region = (page: Page, name: string) =>
  page.getByRole('region', { name, exact: true, includeHidden: true });
const videoCard = (page: Page) => region(page, '生成视频');
const speechCard = (page: Page) => region(page, '配音');
const records = (page: Page) => region(page, '这个镜头的生成记录');
const generate = (page: Page) => videoCard(page).getByRole('button', { name: /^生成视频/ });
const submit = async (page: Page) => {
  await openTab(page, '生成');
  await generate(page).click();
  await openTab(page, '记录');
};
const scenario = async (page: Page, label: string) => {
  await openTab(page, '生成');
  await choose(videoCard(page).getByLabel('模拟哪种情况'), label);
};
/** 等模拟供应商排队、生成和下载。 */
const SLOW = { timeout: 30_000 };

/** 真的能播放：读到画面尺寸和时长，播放后时间会前进。 */
async function expectPlays(page: Page, region = '候选') {
  const video = page.getByRole('region', { name: region }).locator('video');
  await expect(video).toHaveJSProperty('videoWidth', 768);
  await video.evaluate(async (element: HTMLVideoElement) => {
    element.muted = true;
    await element.play();
  });
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeGreaterThan(0.2);
}

test('从建镜头到播放视频：定稿、写台词、配音、看报价、提交、看进度、播放', async ({ page }) => {
  test.slow();
  await signIn(page);
  await createLook(page, '完整流程');
  await uploadLookImages(page);
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();
  await page.getByRole('link', { name: '← 阿栀' }).click();
  await page.getByRole('link', { name: '← 完整流程' }).click();
  await createItem(page, '新建地点', '旧站台', '雨后积水');
  await uploadImage(page, '上传全景');
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();
  await page.getByRole('link', { name: '← 完整流程' }).click();
  await openStep(page, '分镜');
  await page.getByLabel('标题（可以不填）').fill('重逢');
  await page.getByRole('button', { name: '新建' }).click();
  await newScene(page, 1);
  await newShot(page);

  await page.getByLabel('动作').fill('阿栀抬起伞沿');
  await choose(page.getByRole('button', { name: '添加出场角色' }), '阿栀 · 校服');
  await page.getByRole('button', { name: '加一句台词' }).click();
  await page.getByLabel('台词原文').fill('你说过会等我的。');
  await save(page);
  // 缺什么，一样一样说清楚。
  await expect(speechCard(page)).toContainText('阿栀还没有选音色');
  await openTab(page, '生成');
  await expect(videoCard(page)).toContainText('还没有设置预算上限，不能生成');
  await expect(generate(page)).toBeDisabled();
  await expect(speechCard(page)).toContainText('还没有设置预算上限，不能生成');
  const shotPage = page.url();

  // 当场填好，三处的提醒一起收起，人还在原来的地方。
  await fillBudget(videoCard(page), '10');
  await expect(videoCard(page)).toContainText('上限 10.00 元');
  await expect(page.getByText('还没有设置预算上限')).toHaveCount(0);
  await expect(page).toHaveURL(shotPage);
  await openStep(page, '设定');
  await page.getByRole('link', { name: '阿栀', exact: true }).click();
  await choose(page.getByLabel('音色'), 1);
  await save(page);
  await expect(page.getByRole('status')).toHaveText('已保存');

  await page.goto(shotPage);
  await speechCard(page)
    .getByRole('button', { name: '生成 1 句配音，预计 0.01 元（模拟，没有花钱）' })
    .click();
  const audio = speechCard(page).locator('audio');
  await expect(audio).toHaveCount(1, SLOW);
  await expect(audio).toHaveJSProperty('readyState', 4);

  await openTab(page, '生成');
  await expect(videoCard(page)).toContainText('内容齐全，提示词检查通过');
  await expect(generate(page)).toHaveText('生成视频，预计 2.50 元（模拟，没有花钱）');
  await submit(page);
  const job = records(page).getByRole('article', { name: '视频' });
  await expect(job).toContainText('占用预算 2.50 元（模拟，没有花钱）');
  await expect(videoCard(page)).toContainText('占用 2.50 元，上限 10.00 元，还能用 7.49 元');
  await expect(job).toContainText('供应商处理中');
  await expect(job).toContainText('花费 2.50 元（模拟，没有花钱）', SLOW);
  await expect(job.locator('.badge')).toHaveText('完成', SLOW);
  await expectPlays(page);
  await expect(records(page)).toContainText('一共花费 2.51 元（模拟，没有花钱）');

  await expect(shotList(page)).toContainText('花费 2.51 元（模拟');
});

test('刷新进度时，正在填写的内容还在；没保存的改动不能生成', async ({ page }) => {
  await stayBehind(page);
  await openReadyShot(page, { name: '进度刷新' });
  await scenario(page, '排队很久');
  await submit(page);
  const job = records(page).getByRole('article', { name: '视频' });
  await expect(job).toContainText('供应商已收到，正在排队');
  await openTab(page, '画面和台词');
  const action = page.getByLabel('动作');
  await action.fill('写到一半的动作');
  const refreshed = () => page.waitForResponse((response) => response.url().endsWith('/jobs'));
  await refreshed();
  await refreshed();
  await expect(action).toHaveValue('写到一半的动作');
  await expect(action).toBeFocused();
  await page.getByRole('tab', { name: /^生成/ }).click();
  await answer(page, '画面和台词还没有保存', '先不保存');
  await expect(page.getByText('请先保存')).toBeVisible();
  await expect(generate(page)).toBeDisabled();
  await expect(videoCard(page).getByLabel('模拟哪种情况')).toHaveText('排队很久');

  await openTab(page, '记录');
  await job.getByRole('button', { name: '取消' }).click();
  await expect(job.locator('.badge')).toHaveText('已取消', SLOW);
  await expect(job).toContainText('没有花费，预算已释放');
  await openTab(page, '画面和台词');
  await expect(action).toHaveValue('写到一半的动作');
});

test('状态不明：说明情况，找到供应商编号接着查，最后播放', async ({ page }) => {
  test.slow();
  // 时长和别的用例不同，供应商的任务列表里就只有这一个对得上。
  await openReadyShot(page, { name: '状态不明', durationMs: 7000 });
  await scenario(page, '提交超时，但其实已经收到');
  await submit(page);
  const job = records(page).getByRole('article', { name: '视频' });
  await expect(job.locator('.badge')).toHaveText('状态不明', SLOW);
  await expect(job).toContainText('系统不会自动重交，请你决定怎么处理');
  await expect(job).toContainText('会一直占用预算 3.50 元');
  // 生成按钮旁边提醒可能付两次钱，先带去处理上一次。
  await openTab(page, '生成');
  await expect(videoCard(page)).toContainText('可能会付两次钱');
  await expect(generate(page)).not.toHaveClass(/primary/);
  await videoCard(page).getByRole('button', { name: '去处理上一次生成' }).click();
  await expect(job).toBeFocused();

  // 在作品的总表里也能看到，提醒要处理。
  const shotPage = page.url();
  await page.goto('/works');
  await openFromMenu(page, '状态不明', '生成记录');
  await expect(page.getByRole('region', { name: '等你处理' })).toContainText('镜头 1');
  await page.goto(shotPage);

  await openTab(page, '记录');
  await job.getByRole('button', { name: '填入这个编号' }).click();
  await expect(job.getByLabel('供应商编号')).toHaveValue(/^sim-/);
  // 别的用例也在提交，还没有拿到编号时，系统不让填，提示过一会儿再点。
  await expect(async () => {
    await job.getByRole('button', { name: '按编号接着查' }).click({ timeout: 1000 });
    await expect(job.locator('.badge')).not.toHaveText('状态不明', { timeout: 2000 });
  }).toPass(SLOW);
  await expect(job.locator('.badge')).toHaveText('完成', SLOW);
  await expect(videoCard(page)).not.toContainText('付两次钱');
  await expectPlays(page);
  await job.getByText('经过的步骤').click();
  await expect(job).toContainText(/填写供应商编号 sim-.*接着查询（admin）/);
});

test('状态不明：确认没有提交，释放预算；先问清楚，不同意就不处理', async ({ page }) => {
  await openReadyShot(page, { name: '释放预算', budgetYuan: '2.5' });
  await scenario(page, '提交超时，但其实已经收到');
  await submit(page);
  const job = records(page).getByRole('article', { name: '视频' });
  await expect(job.locator('.badge')).toHaveText('状态不明', SLOW);
  // 预算被占住，不能再提交。
  await openTab(page, '生成');
  await generate(page).click();
  await expect(videoCard(page).getByRole('alert')).toContainText('超过预算，没有提交');
  await openTab(page, '记录');

  const release = job.getByRole('button', { name: '确认没有提交，释放预算' });
  await release.click();
  await answer(page, '确认供应商没有收到这次提交？会释放预算 2.50 元', '取消');
  await expect(job.locator('.badge')).toHaveText('状态不明');
  await release.click();
  await answer(page, '确认供应商没有收到这次提交？', '没有收到，释放预算');
  await expect(job.locator('.badge')).toHaveText('已取消');
  await expect(videoCard(page)).toContainText('还能用 2.50 元');
  // 那句里写的数已经不对了，不再留着。
  await expect(videoCard(page).getByText('超过预算')).toHaveCount(0);
});

test('失败和下载失败：说明原因和花费，下载失败可以手动重试', async ({ page }) => {
  test.slow();
  await openReadyShot(page, { name: '失败处理' });
  await scenario(page, '审核不通过');
  await submit(page);
  const first = records(page).getByRole('article', { name: '视频' }).last();
  await expect(first.locator('.badge')).toHaveText('失败', SLOW);
  await expect(first).toContainText(
    '内容审核不通过：输出涉敏（1027）。没有花钱，可以原样或修改后再提交',
  );

  await scenario(page, '第一次下载不下来，要手动重试');
  await submit(page);
  const second = records(page).getByRole('article', { name: '视频' }).first();
  await expect(second.locator('.badge')).toHaveText('下载失败', SLOW);
  await expect(second).toContainText('重新下载不会再花钱');
  await second.getByRole('button', { name: '重新下载' }).click();
  await expect(second.locator('.badge')).toHaveText('完成', SLOW);
  await expect(records(page)).toContainText('一共花费 2.50 元');
});

test('提交后没收到回答：其实已经收到的，查到之后马上说明，不会提交两个', async ({ page }) => {
  await openReadyShot(page, { name: '提交重试' });
  await loseNextResponse(page, '**/api/segments/*/videos', 'POST');
  await submit(page);
  await expect(videoCard(page)).toContainText('上次已经提交成功：模拟 MiniMax H3（实时），2.50 元');
  await expect(records(page).getByRole('article')).toHaveCount(1);
  // 得到回答后再点，就是新的一个。
  await submit(page);
  await expect(records(page).getByRole('article')).toHaveCount(2);
});

test('视频下载不下来，决定不要了，之后又想要：还能重新下载，不再花钱', async ({ page }) => {
  await openReadyShot(page, { name: '结束后又想要' });
  await scenario(page, '第一次下载不下来，要手动重试');
  await submit(page);
  const job = records(page).getByRole('article', { name: '视频' });
  await expect(job.locator('.badge')).toHaveText('下载失败', SLOW);
  await job.getByRole('button', { name: '不等了，结束这个任务' }).click();
  await answer(page, '可以回来重新下载，不会再花钱', '不要，结束任务');
  await expect(job.locator('.badge')).toHaveText('失败');
  await expect(job).toContainText('想要的话可以重新下载，不会再花钱');
  await job.getByRole('button', { name: '重新下载' }).click();
  await expect(job.locator('.badge')).toHaveText('完成', SLOW);
  await expect(records(page)).toContainText('一共花费 2.50 元');
});

test('配音没收到回答，而且没有送到：弄清之前不能提交别的，再试的还是原来那几句', async ({
  page,
}) => {
  await openReadyShot(page, { name: '配音重试', text: '你来了。' });
  const speech = page.getByRole('region', { name: '配音', exact: true });
  await dropNextRequest(page, '**/api/shots/*/speech');
  await speech.getByRole('button', { name: /^生成 1 句/ }).click();
  await expect(speech.getByRole('alert')).toContainText('不确定上次有没有提交成功：1 句配音');
  await expect(speech.getByRole('button', { name: /^生成 1 句/ })).toBeDisabled();
  await clickPaid(speech.getByRole('button', { name: /^再试上次那一份/ }));
  await expect(speech.getByText('自动用最新的')).toBeVisible(SLOW);
  await expect(speech.getByRole('alert')).toHaveCount(0);
});

test('删除有生成记录的镜头后，记录和花费仍在作品的生成记录里', async ({ page }) => {
  await openReadyShot(page, { name: '删除镜头' });
  await submit(page);
  await expect(records(page).locator('.badge')).toHaveText('完成', SLOW);
  await fromShotMenu(page, 1, '删除');
  await answer(page, '删除镜头 1？', '删除');
  await expect(page.getByText('还没有镜头。在左边')).toBeVisible();
  await shotList(page).getByRole('link', { name: '看生成记录' }).click();
  await expect(page.getByRole('article')).toContainText('镜头 1（已删除）');
  await expect(page.getByRole('article').locator('video')).toHaveJSProperty('videoWidth', 768);
  await expect(page.getByText('已花 2.50 元')).toBeVisible();
});

test('删掉唯一的镜头，左边的列表晚到时，也不会又打开刚删的那个', async ({ page }) => {
  await openReadyShot(page, { name: '列表晚到' });
  let [isDeleted, isHeld] = [false, false];
  page.on('request', (request) => {
    if (request.method() === 'DELETE') isDeleted = true;
  });
  await page.route(/\/api\/episodes\/[0-9a-f-]+$/, async (route) => {
    // 删掉之后头一次读这一集的，是左边的列表。
    if (isDeleted && !isHeld) {
      isHeld = true;
      await new Promise((done) => setTimeout(done, 1500));
    }
    await route.continue();
  });
  await fromShotMenu(page, 1, '删除');
  await answer(page, '删除镜头 1？', '删除');
  await expect(page.getByText('还没有镜头。在左边')).toBeVisible();
  expect(isHeld).toBe(true);
});

test('视频通不过检查：看过后确认能用，照常完成；先问清楚，不同意就不处理', async ({ page }) => {
  test.slow();
  await openReadyShot(page, { name: '确认能用' });
  await scenario(page, '内容完整，但通不过检查');
  await submit(page);
  const job = records(page).getByRole('article', { name: '视频' });
  await expect(job.locator('.badge')).toHaveText('下载失败', SLOW);
  await expect(job).toContainText('供应商说有');
  await expect(job).toContainText('请从头到尾看一遍');
  await expectPlays(page, '处理没有保存好的结果');

  const usable = job.getByRole('button', { name: '确认能用，照常完成' });
  await usable.click();
  const question = await answer(page, '确认看过，内容是好的？', '取消');
  expect(question).toContain('花费 2.50 元（模拟，没有花钱）照记');
  await expect(job.locator('.badge')).toHaveText('下载失败');
  await usable.click();
  await answer(page, '确认看过，内容是好的？', '能用，照常完成');
  await expect(job.locator('.badge')).toHaveText('完成');
  await expectPlays(page);
  await expect(job).toContainText('花费 2.50 元');
  await job.getByText('经过的步骤').click();
  await expect(job).toContainText(/由人播放后确认能用，照常完成（admin）/);
});

test('配音通不过检查：听过后结束，花费照记，这句台词可以重新生成', async ({ page }) => {
  await openReadyShot(page, { name: '结束配音' });
  await page.getByRole('button', { name: '加一句台词' }).click();
  await page.getByLabel('台词原文').fill('你来了。');
  await save(page);
  await choose(speechCard(page).getByLabel('模拟哪种情况'), '内容完整，但通不过检查');
  const speak = speechCard(page).getByRole('button', { name: /^生成 1 句配音/ });
  await speak.click();
  await openTab(page, '记录');
  const first = records(page).getByRole('article', { name: '配音“你来了。”' }).last();
  await expect(first.locator('.badge')).toHaveText('保存失败', SLOW);
  await expect(first.locator('audio')).toHaveJSProperty('readyState', 4);
  await expect(speechCard(page)).not.toContainText('生成 1 句配音');

  await first.getByRole('button', { name: '不能用，结束这个任务' }).click();
  await answer(page, '确认不要这次的结果？', '不要，结束任务');
  await expect(first.locator('.badge')).toHaveText('失败');
  await expect(first).toContainText('结果不能用，已经结束，花费照记');
  await openTab(page, '画面和台词');
  await choose(speechCard(page).getByLabel('模拟哪种情况'), '成功');
  await speak.click();
  await expect(speechCard(page).locator('audio')).toHaveCount(1, SLOW);
  await expect(records(page)).toContainText('一共花费 0.02 元');
});

test('记录很多时，去处理某一个：不管从哪里来，都看得到它的标题，不会滚过头', async ({ page }) => {
  test.slow();
  const { addCandidates, shotId } = await openReadyShot(page, { name: '直接到那一条' });
  await addCandidates(3);
  await scenario(page, '提交超时，但其实已经收到');
  await submit(page);
  const job = records(page).getByRole('article').filter({ hasText: '状态不明' });
  await expect(job).toBeVisible(SLOW);
  await addCandidates(6);
  const id = await job.getAttribute('id');
  const isShown = async () => {
    await expect(job).toBeFocused();
    await expect(page.getByRole('tab', { name: /^记录/ })).toHaveAttribute('aria-selected', 'true');
    // 滚动停下来之后再看，标题要在标签条下面。
    const tabs = await page.getByRole('tablist').boundingBox();
    const gap = async () => {
      const header = await job.locator('.job-header').boundingBox();
      return (header?.y ?? 0) - (tabs ? tabs.y + tabs.height : 0);
    };
    await expect
      .poll(async () => {
        const before = await gap();
        await page.waitForTimeout(150);
        return before === (await gap()) && before >= 0 && before < 300;
      })
      .toBe(true);
  };
  await page.goto('/works');
  await page.goto(`/shots/${shotId}#${id}`);
  await isShown();
  await openTab(page, '画面和台词');
  await page.getByRole('button', { name: '去处理', exact: true }).click();
  await isShown();
  await openTab(page, '生成');
  await videoCard(page).getByRole('button', { name: '去处理上一次生成' }).click();
  await isShown();
});
