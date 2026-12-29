/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test';
import { makeRecording } from '../test/support/recordings.ts';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { setStep } from './sand-ai.ts';
import {
  answer,
  choose,
  dropNextRequest,
  loseNextResponse,
  openFromMenu,
  openReadyShot,
  openTab,
  save,
  signInWithPassword,
} from './support.ts';

/** 用按官方文档写的假供应商，走一遍真实模型的界面。批次停在哪一步，由各条测试自己定。 */
/** 没打开的标签里的也找得到，只看文字时不用先打开。要点的先用 openTab。 */
const region = (page: Page, name: string) =>
  page.getByRole('region', { name, exact: true, includeHidden: true });
const panel = (page: Page) => region(page, '生成视频');
const speech = (page: Page) => region(page, '配音');
const records = (page: Page) => region(page, '这个镜头的生成记录');
const pay = (page: Page) => panel(page).getByRole('button', { name: /^花 .* 生成视频/ });
const SLOW = { timeout: 30_000 };

async function pickMagi(page: Page) {
  await openTab(page, '生成');
  await choose(panel(page).getByLabel('视频模型'), 'MAGI-2');
  await answer(page, 'MAGI-2 会真的花钱，要用它吗？', '用 MAGI-2');
  await expect(panel(page).getByRole('radio', { name: /批量/ })).toBeChecked();
}
async function openWorkSettings(page: Page, name: string) {
  await page.goto('/works');
  await openFromMenu(page, name, '作品设置');
  await expect(page.getByLabel('默认的视频模型')).toBeVisible();
}
async function uploadRecording(page: Page, text: string, bytes?: Buffer) {
  await speech(page)
    .getByLabel(`给“${text}”上传录音`)
    .setInputFiles({
      name: '新录音 3.m4a',
      mimeType: 'audio/x-m4a',
      buffer: bytes ?? (await makeRecording({ format: 'm4a' })),
    });
}

test('上传录音，选 MAGI-2，用批量生成，看到真实花费，选用；改台词后录音和视频都可能过期', async ({
  page,
}) => {
  test.slow();
  const action = '抬起伞沿，走完整条流程';
  await setStep(action, 'pending');
  await openReadyShot(page, { name: '自己的录音', action, text: '你来了。' });
  await expect(speech(page)).toContainText('本人同意');
  await expect(panel(page)).toContainText('还没有配音');
  await uploadRecording(page, '你来了。');
  await expect(speech(page).getByText('自己上传', { exact: true })).toBeVisible(SLOW);
  await expect(speech(page)).toContainText('没有花费');
  await expect(speech(page)).toContainText('自动用录音');

  await pickMagi(page);
  await expect(panel(page)).toContainText('1080p · 一次 4–30 秒 · 最多 10 张参考图');
  const batch = panel(page).getByRole('radio', { name: /批量/ });
  await expect(batch).toHaveAccessibleName(/1\.50 元.*不保证什么时候好，过期不收费.*最晚 72 小时/);
  await expect(panel(page).getByRole('radio', { name: /实时/ })).toHaveAccessibleName(/2\.50 元/);
  await expect(panel(page)).toContainText('这是真实花费：生成好就从供应商账户扣 1.50 元');
  await expect(panel(page)).toContainText('提交之后不能取消');
  await expect(panel(page).getByLabel('模拟哪种情况')).toHaveCount(0);
  await pay(page).click();

  await expect(records(page)).toContainText(/已提交，闲时生成，最晚到 .*，过期不收费/, SLOW);
  await expect(records(page)).toContainText('提交之后不能取消');
  await expect(records(page).getByRole('button', { name: '取消' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '候选' })).toContainText('有 1 个批量任务在等');
  await setStep(action, 'finished');
  await page.getByRole('button', { name: '选用候选 1' }).click({ timeout: 45_000 });
  await expect(page.getByRole('article', { name: '候选 1', exact: true })).toContainText(
    /MAGI-2（批量）.*花费 1\.50 元/,
  );
  await expect(records(page)).toContainText('一共真实花费 1.50 元');
  await expect(page.getByRole('button', { name: /^预算/ })).toContainText('1.50 / 300 元');

  await openTab(page, '画面和台词');
  await page.getByLabel('台词原文').fill('你终于来了。');
  // 还没保存时，录的可能不是保存的那句。
  await expect(speech(page).getByLabel('给“你来了。”上传录音')).toBeDisabled();
  await save(page);
  await expect(speech(page).getByText('可能过期').first()).toBeVisible();
  await expect(region(page, '下一步')).toContainText('台词改了');
});

test('录音不能用时说明原因；没收到回答时再试一次，不会多一个候选', async ({ page }) => {
  await openReadyShot(page, { name: '录音出错', text: '你来了。' });
  await uploadRecording(page, '你来了。', Buffer.from('不是录音'));
  await expect(speech(page).getByRole('alert')).toContainText('请上传 WAV、MP3 或 M4A');
  await expect(speech(page).getByRole('alert')).toBeInViewport();
  await loseNextResponse(page, '**/api/lines/*/recordings?*', 'POST');
  await uploadRecording(page, '你来了。');
  await expect(speech(page).getByRole('alert')).toContainText('不确定有没有上传成功', SLOW);
  await speech(page).getByRole('button', { name: '再试一次' }).click();
  await expect(speech(page).getByRole('alert')).toHaveCount(0, SLOW);
  await expect(speech(page).getByRole('article')).toHaveCount(1);
});

test('配音只是提示音、还有一个没出结果时，花钱之前再问一次', async ({ page }) => {
  test.slow();
  const action = '抬起伞沿，问两次';
  await setStep(action, 'running');
  await openReadyShot(page, { name: '再问一次', action, text: '你来了。' });
  await speech(page)
    .getByRole('button', { name: /^生成 1 句/ })
    .click();
  await expect(speech(page).getByText('自动用最新的')).toBeVisible(SLOW);
  await pickMagi(page);
  await expect(panel(page)).toContainText('这一段的配音是模拟的提示音');
  await pay(page).click();
  await answer(page, '对白和口型都不能用', '取消');
  await expect(records(page)).not.toContainText('MAGI-2');

  await uploadRecording(page, '你来了。');
  await expect(panel(page)).not.toContainText('模拟的提示音', SLOW);
  await pay(page).click();
  await expect(panel(page)).toContainText('这一段还有 1 个任务（批量）没有结果', SLOW);
  await panel(page).getByRole('radio', { name: /实时/ }).check();
  await pay(page).click();
  await answer(page, '两份都可能扣费', '仍然花 2.50 元 生成');
  await expect(records(page)).toContainText('MAGI-2（实时）', SLOW);
  await setStep(action, 'finished');
  await expect(page.getByRole('region', { name: '候选' })).toContainText('2 个候选', {
    timeout: 45_000,
  });
});

const UNCLEAR = '弄清上次的提交';
const videosUrl = '**/api/segments/*/videos';

test('没收到回答、其实已经提交成功，换了方式再点：先说明上次是哪一份、多少钱，再问要不要另外花', async ({
  page,
}) => {
  const action = '抬起伞沿，没有收到回答';
  await setStep(action, 'running');
  await openReadyShot(page, { name: '没收到回答', action });
  await pickMagi(page);
  await panel(page).getByRole('radio', { name: /实时/ }).check();
  await loseNextResponse(page, videosUrl, 'POST');
  await pay(page).click();
  const landed = panel(page).getByText('上次已经提交成功：MAGI-2（实时），2.50 元');
  await expect(landed).toBeVisible();
  await expect(landed).toBeInViewport();
  await expect(records(page).locator('article')).toHaveCount(1);

  await panel(page).getByRole('radio', { name: /批量/ }).check();
  await expect(landed).toBeVisible();
  await expect(pay(page)).toHaveText('花 1.50 元 生成视频（批量）');
  await pay(page).click();
  await answer(page, '还要再花 1.50 元', '仍然花 1.50 元 生成');
  // 这次真的另外提交了一份批量的，和按钮上写的一样。
  await expect(records(page).locator('article')).toHaveCount(2, SLOW);
  await expect(records(page).getByText(/^MAGI-2（批量）/)).toContainText('1.50 元');
  await expect(records(page).getByText(/^MAGI-2（实时）/)).toContainText('2.50 元');
  await expect(landed).toHaveCount(0);
});

test('没收到回答、其实没有送到：弄清之前换了方式也不能提交；再试的还是原来那一份', async ({
  page,
}) => {
  const action = '抬起伞沿，没有送到';
  await setStep(action, 'running');
  await openReadyShot(page, { name: '没有送到', action });
  await pickMagi(page);
  await panel(page).getByRole('radio', { name: /实时/ }).check();
  await dropNextRequest(page, videosUrl);
  await pay(page).click();
  const unclear = panel(page).getByRole('region', { name: UNCLEAR });
  await expect(unclear).toContainText('不确定上次有没有提交成功：MAGI-2（实时），2.50 元');
  await expect(unclear).toBeInViewport();
  await panel(page).getByRole('radio', { name: /批量/ }).check();
  await expect(pay(page)).toHaveText('花 1.50 元 生成视频（批量）');
  await expect(pay(page)).toBeDisabled();
  await checkAccessibility('dark')(page, '不确定上次有没有提交成功');
  await unclear.getByRole('button', { name: '再试上次那一份（MAGI-2（实时），2.50 元）' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(records(page)).toContainText('MAGI-2（实时）', SLOW);
  await expect(records(page).locator('article')).toHaveCount(1);
  await expect(unclear).toHaveCount(0);
});

test('没收到回答时可以不要那一份：没有送到的就能改交别的；其实已经提交成功的会说明', async ({
  page,
}) => {
  const action = '抬起伞沿，不要那一份';
  await setStep(action, 'running');
  await openReadyShot(page, { name: '不要那一份', action });
  await pickMagi(page);
  await panel(page).getByRole('radio', { name: /实时/ }).check();
  await dropNextRequest(page, videosUrl);
  await pay(page).click();
  const unclear = panel(page).getByRole('region', { name: UNCLEAR });
  await unclear.getByRole('button', { name: '不要那一份了' }).click();
  await expect(unclear).toHaveCount(0);
  await expect(panel(page)).toContainText('如果它晚一点才到，仍然可能提交');
  await panel(page).getByRole('radio', { name: /批量/ }).check();

  // 服务器收下了，但是提交的回答和之后的读取都断了。
  let offline = false;
  await page.route('**/api/shots/*/jobs', (route) => (offline ? route.abort() : route.fallback()));
  await page.route(videosUrl, async (route) => {
    offline = true;
    await route.fetch();
    await route.abort();
  });
  await pay(page).click();
  await expect(unclear).toContainText('MAGI-2（批量），1.50 元');
  // 没有查到，就不能当成没有提交。
  await unclear.getByRole('button', { name: '不要那一份了' }).click();
  await expect(unclear).toContainText('还是连不上，没有查到上次的结果');
  await expect(pay(page)).toBeDisabled();
  offline = false;
  await unclear.getByRole('button', { name: '不要那一份了' }).click();
  await expect(panel(page)).toContainText('上次已经提交成功：MAGI-2（批量），1.50 元');
  await expect(records(page).locator('article')).toHaveCount(1);
});

test('断网时点“不要那一份了”：提示还在；上次那一份做完、网好了之后会说明，不会再花一次', async ({
  page,
  context,
}) => {
  test.slow();
  const action = '抬起伞沿，断网';
  await setStep(action, 'finished');
  await openReadyShot(page, { name: '断网', action });
  await pickMagi(page);
  let received = '';
  await page.route(videosUrl, async (route) => {
    received = (await (await route.fetch()).json()).id;
    await context.setOffline(true);
    await route.abort();
  });
  await pay(page).click();
  const unclear = panel(page).getByRole('region', { name: UNCLEAR });
  await expect(unclear).toContainText('不确定上次有没有提交成功：MAGI-2（批量），1.50 元');
  await unclear.getByRole('button', { name: '不要那一份了' }).click();
  await expect(unclear).toContainText('还是连不上，没有查到上次的结果，请稍后再试');
  await expect(unclear).toBeInViewport();
  await expect(pay(page)).toBeDisabled();

  // 上次那一份在这期间做完了。不经过页面，直接问服务器。
  const statusOf = async () =>
    (await (await page.request.get(`/api/jobs/${received}`)).json()).status;
  await expect.poll(statusOf, { timeout: 45_000 }).toBe('succeeded');
  await expect(unclear).toBeVisible();
  // 网一恢复就自己去查，不用刷新。
  await context.setOffline(false);
  await expect(panel(page)).toContainText('上次已经提交成功：MAGI-2（批量），1.50 元', SLOW);
  await expect(page.getByRole('button', { name: '选用候选 1' })).toBeVisible();
  await expect(records(page).locator('article')).toHaveCount(1);
  await expect(records(page)).toContainText('一共真实花费 1.50 元');
  await expect(pay(page)).toBeEnabled();
});

test('提交成功、但之后没有读到最新的任务：不能再点，重新读到之后才能', async ({ page }) => {
  const action = '抬起伞沿，读不到';
  await setStep(action, 'running');
  await openReadyShot(page, { name: '读不到', action });
  await pickMagi(page);
  let offline = false;
  for (const url of ['**/api/shots/*/jobs', '**/api/segments/*/preview']) {
    await page.route(url, (route) => (offline ? route.abort() : route.fallback()));
  }
  await page.route(videosUrl, async (route) => {
    offline = true;
    await route.continue();
  });
  await pay(page).click();
  await expect(panel(page)).toContainText('没有读到最新的任务和报价，先不能提交');
  await expect(pay(page)).toBeDisabled();
  offline = false;
  await panel(page).getByRole('button', { name: '重新读取' }).click();
  await expect(panel(page)).toContainText('这一段还有 1 个任务（批量）没有结果', SLOW);
  await pay(page).click();
  await answer(page, '两份都可能扣费', '取消');
  await expect(records(page).locator('article')).toHaveCount(1);
});

test('没有送到之后换成别的模型，再试原来那一份：写明没有提交的是哪一份', async ({ page }) => {
  await openReadyShot(page, { name: '换了模型再试' });
  await pickMagi(page);
  await dropNextRequest(page, videosUrl);
  await pay(page).click();
  const unclear = panel(page).getByRole('region', { name: UNCLEAR });
  await expect(unclear).toBeVisible();
  await choose(panel(page).getByLabel('视频模型'), '模拟 MiniMax H3');
  await unclear.getByRole('button', { name: /^再试上次那一份/ }).click();
  await expect(panel(page).getByRole('alert')).toContainText(
    '上次那一份（MAGI-2（批量），1.50 元）没有提交：',
  );
  await expect(records(page).locator('article')).toHaveCount(0);
});

test('用键盘上传录音之后，焦点还在上传的地方', async ({ page }) => {
  await openReadyShot(page, { name: '键盘上传', text: '你来了。' });
  const input = speech(page).getByLabel('给“你来了。”上传录音');
  await input.focus();
  await uploadRecording(page, '你来了。');
  await expect(speech(page).getByText('自己上传', { exact: true })).toBeVisible(SLOW);
  await expect(input).toBeFocused();
});

test('默认的模型被别人换成会花钱的：提交之前要问；换了账户、上限变高都再问一次', async ({
  page,
}) => {
  test.slow();
  const action = '抬起伞沿，别人换了模型';
  await setStep(action, 'running');
  const { workId } = await openReadyShot(page, { name: '默认被换掉', action, budgetYuan: '5' });
  const shot = page.url();
  // 在作品设置里同意了，却没有保存，不算问过。
  await openWorkSettings(page, '默认被换掉');
  await choose(page.getByLabel('默认的视频模型'), 'MAGI-2');
  await answer(page, '预算上限是 5.00 元', '用 MAGI-2');
  await page.getByRole('link', { name: '生成记录' }).click();
  await answer(page, '有未保存的修改', '离开，不保存');

  const change = async (changes: object) => {
    const url = `/api/works/${workId}`;
    const { version } = await (await page.request.get(url)).json();
    const response = await page.request.patch(url, {
      headers: { origin: new URL(shot).origin },
      data: { version, saveId: crypto.randomUUID(), ...changes },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await change({ videoModel: 'magi-2' });
  await page.goto(shot);
  await openTab(page, '生成');
  await pay(page).click();
  await answer(page, '预算上限是 5.00 元，从现在起也是真实花费的上限', '取消');
  await expect(records(page).locator('article')).toHaveCount(0);
  await pay(page).click();
  await answer(page, 'MAGI-2 会真的花钱，要用它吗？', '花 1.50 元 生成');
  await expect(records(page).locator('article')).toHaveCount(1, SLOW);
  // 问过了，再交一份只问要不要再花一次。
  await pay(page).click();
  await answer(page, '还要再花 1.50 元', '取消');

  await change({ budgetLimitCents: 500_000 });
  await page.reload();
  await openTab(page, '生成');
  await pay(page).click();
  // 只弹一个框，把两件事一起问完：连着弹两个，双击就会都点过去。
  const question = await answer(page, '预算上限是 5000.00 元', '取消');
  expect(question).toContain('两份都可能扣费');
  await pay(page).click();
  await answer(page, '预算上限是 5000.00 元', '仍然花 1.50 元 生成');
  await expect(records(page).locator('article')).toHaveCount(2, SLOW);
  await pay(page).click();
  await answer(page, '还要再花 1.50 元', '取消');

  const username = `m${crypto.randomUUID().slice(0, 8)}`;
  const password = 'correct horse battery staple';
  const created = await page.request.post('/api/members', {
    headers: { origin: new URL(shot).origin },
    data: { username, password },
  });
  expect(created.ok()).toBe(true);
  await signInWithPassword(page, username, password);
  await page.goto(shot);
  await openTab(page, '生成');
  await pay(page).click();
  await answer(page, 'MAGI-2 会真的花钱，要用它吗？', '取消');
  await expect(records(page).locator('article')).toHaveCount(2);
});

test('录音几乎没有声音：在录音旁边和花钱之前都提醒先听一遍，但不拦', async ({ page }) => {
  await openReadyShot(page, { name: '没录上声音', text: '你来了。' });
  await uploadRecording(
    page,
    '你来了。',
    await makeRecording({ format: 'm4a', options: ['-af', 'volume=0'] }),
  );
  await expect(speech(page)).toContainText('几乎听不到声音，可能没有录上', SLOW);
  await pickMagi(page);
  await expect(panel(page)).toContainText('花钱之前请先听一遍');
  await expect(pay(page)).toBeEnabled();
  await uploadRecording(page, '你来了。');
  await expect(panel(page)).not.toContainText('花钱之前请先听一遍', SLOW);
});

test('很长的、没有空格的错误信息不会撑出任务卡片', async ({ page }) => {
  await openReadyShot(page, { name: '很长的错误' });
  await openTab(page, '生成');
  await page.route('**/api/shots/*/jobs', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const job of body.jobs) Object.assign(job, { status: 'failed', problem: 'x'.repeat(600) });
    await route.fulfill({ response, json: body });
  });
  await panel(page)
    .getByRole('button', { name: /^生成视频/ })
    .click();
  await openTab(page, '记录');
  const card = records(page).locator('article');
  await expect(card).toContainText('xxxx');
  expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test('余额不足时暂停，告诉主人去充值，充值后自动继续；到期没做完不收费', async ({ page }) => {
  test.slow();
  const action = '抬起伞沿，余额不足';
  await setStep(action, 'paused');
  await openReadyShot(page, { name: '余额不足', action });
  await pickMagi(page);
  await pay(page).click();
  await openTab(page, '记录');
  await expect(records(page)).toContainText('充值之后会自动继续', SLOW);
  await expect(records(page).getByText('已暂停')).toBeVisible();
  await expect(records(page).getByRole('link', { name: '打开供应商的控制台' })).toBeVisible();
  await expect(page.getByText('有生成任务等你处理。')).toBeVisible();
  await setStep(action, 'running');
  await expect(records(page)).toContainText('供应商正在生成，最晚到', SLOW);
  await expect(page.getByText('有生成任务等你处理。')).toHaveCount(0);

  await setStep(action, 'expired');
  await expect(records(page)).toContainText('急用时可以改用实时', { timeout: 45_000 });
  await expect(records(page)).toContainText('没有花费，预算已释放');
});

test('一直查不到结果：先按扣费记账，不再等；之后接着查，把结果接回来', async ({ page }) => {
  test.slow();
  const action = '抬起伞沿，密钥失效';
  await setStep(action, 'broken');
  await openReadyShot(page, { name: '不再等', action });
  await pickMagi(page);
  await pay(page).click();
  await openTab(page, '记录');
  const stuck = page.getByRole('region', { name: '处理一直没有的结果' });
  await expect(stuck).toBeVisible({ timeout: 60_000 });
  await expect(records(page)).toContainText('密钥无效');
  // 供应商可能还在做，这时不能说没有扣费。
  await expect(stuck).toContainText('现在没有扣费，不等于以后不会扣');
  await expect(stuck.getByRole('button', { name: /没有扣费/ })).toHaveCount(0);
  await stuck.getByRole('button', { name: '按扣费记账，不再等' }).click();
  await answer(page, '可以回来点“接着查”', '记账，不再等');
  await expect(records(page)).toContainText('花费 1.50 元');
  await expect(stuck).toHaveCount(0);
  await expect(panel(page)).toContainText('这一段还有 1 个任务（批量）没有结果');

  await setStep(action, 'finished');
  await records(page).getByRole('button', { name: '接着查' }).click();
  await expect(page.getByRole('button', { name: '选用候选 1' })).toBeVisible(SLOW);
  await expect(records(page)).toContainText('一共真实花费 1.50 元');
});

test('没有密钥的模型不能选，写明去哪里填', async ({ page }) => {
  await page.route('**/api/video-models', async (route) => {
    const response = await route.fetch();
    const models = await response.json();
    const problem = '还不能用 MAGI-2：没有密钥。请管理员在“模型”页添加供应商并填写密钥';
    await route.fulfill({
      response,
      json: models.map((model: { id: string }) =>
        model.id === 'magi-2' ? { ...model, available: false, problem } : model,
      ),
    });
  });
  await openReadyShot(page, { name: '没有密钥' });
  await openTab(page, '生成');
  await expect(panel(page)).toContainText('没有密钥。请管理员在“模型”页添加供应商并填写密钥');
  await expect(panel(page).getByRole('link', { name: '去“模型”页' })).toBeVisible();
  await panel(page).getByLabel('视频模型').click();
  await expect(
    page.getByRole('option', { name: 'MAGI-2（现在不能选）', exact: true }),
  ).toHaveAttribute('aria-disabled', 'true');
});

test('作品设置里选默认的模型和方式，镜头跟着用；镜头里另选的不受影响', async ({ page }) => {
  await openReadyShot(page, { name: '作品的默认' });
  const shot = page.url();
  await openTab(page, '生成');
  await expect(panel(page).getByLabel('视频模型')).toContainText('跟作品的默认：模拟 MiniMax H3');
  await expect(panel(page).getByRole('radio')).toHaveCount(0);
  await openWorkSettings(page, '作品的默认');
  // 第一次用会花钱的模型，要明确同意，写明真实的上限。
  await choose(page.getByLabel('默认的视频模型'), 'MAGI-2');
  await answer(page, '预算上限是 300.00 元，从现在起也是真实花费的上限', '取消');
  await expect(page.getByLabel('默认的视频模型')).toContainText('模拟 MiniMax H3');
  await choose(page.getByLabel('默认的视频模型'), 'MAGI-2');
  await answer(page, '会真的花钱', '用 MAGI-2');
  await expect(page.getByRole('radio', { name: '批量' })).toBeChecked();
  await page.getByRole('radio', { name: '实时' }).check();
  await save(page);
  await expect(page.getByRole('status')).toHaveText('已保存');
  await page.goto(shot);
  await openTab(page, '生成');
  await expect(panel(page).getByLabel('视频模型')).toContainText('跟作品的默认：MAGI-2');
  await expect(panel(page).getByRole('radio', { name: /实时/ })).toBeChecked();
  await choose(panel(page).getByLabel('视频模型'), '模拟 MiniMax H3');
  await expect(panel(page).getByRole('button', { name: /模拟，没有花钱/ })).toBeEnabled();
  // 同意过一次，之后不再问。
  await choose(panel(page).getByLabel('视频模型'), 'MAGI-2');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(pay(page)).toBeEnabled();
});

test('只用键盘选模型、换方式、确认并提交', async ({ page }) => {
  test.slow();
  const action = '抬起伞沿，只用键盘';
  await setStep(action, 'running');
  await openReadyShot(page, { name: '键盘', action });
  // 标签用方向键移动，回车打开。
  await page.getByRole('tab', { name: '画面和台词' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: '生成' })).toHaveAttribute('aria-selected', 'true');
  await panel(page).getByLabel('视频模型').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option', { name: 'MAGI-2', exact: true })).toBeVisible();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(panel(page).getByRole('radio', { name: /批量/ })).toBeChecked();
  await expect(panel(page).getByLabel('视频模型')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(panel(page).getByRole('radio', { name: /批量/ })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(panel(page).getByRole('radio', { name: /实时/ })).toBeChecked();
  await page.keyboard.press('ArrowLeft');
  await expect(pay(page)).toHaveText(/花 1\.50 元 生成视频（批量）/);
  for (let presses = 0; presses < 12; presses += 1) {
    if (await pay(page).evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(pay(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(records(page)).toContainText('MAGI-2（批量）', SLOW);
});

test('模型页：视频供应商停用之后，说明已经提交的照常完成，可以恢复', async ({ page }) => {
  // 供应商是全部用例共用的，所以停用只在页面上看，不真的停用。
  await openReadyShot(page, { name: '供应商停用' });
  await page.getByRole('link', { name: '模型', exact: true }).click();
  await page.getByRole('link', { name: /^Sand\.ai/ }).click();
  await expect(page.getByRole('link', { name: /^Sand\.ai/ })).toContainText('视频，MAGI-2');
  await page.route('**/api/model-settings', async (route) => {
    const response = await route.fetch();
    const settings = await response.json();
    for (const provider of settings.providers) {
      if (provider.protocol === 'sand_ai') provider.disabledAt = new Date().toISOString();
    }
    await route.fulfill({ response, json: settings });
  });
  // 停用之前先问，写明还在排队的会结束。
  await page.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: '停用供应商' }).click();
  await answer(page, '还在排队、没有发给供应商的会马上结束', '取消');
  await page.reload();
  await expect(page.getByText('停用之后不能再提交新的任务')).toBeVisible();
  await page.getByRole('button', { name: '更多操作' }).click();
  await expect(page.getByRole('menuitem', { name: '恢复使用' })).toBeVisible();
});

for (const color of THEMES) {
  const check = checkAccessibility(color);
  test(`无障碍检查（${color === 'dark' ? '深色' : '浅色'}）：真实模型的面板、录音、暂停、一直查不到、作品设置`, async ({
    page,
  }) => {
    test.slow();
    await page.addInitScript((value) => localStorage.setItem('theme', value), color);
    const action = `抬起伞沿，检查${color}`;
    await setStep(action, 'paused');
    await openReadyShot(page, { name: `检查真实花费 ${color}`, action, text: '你来了。' });
    await speech(page)
      .getByRole('button', { name: /^生成 1 句/ })
      .click();
    await expect(speech(page).getByText('自动用最新的')).toBeVisible(SLOW);
    await pickMagi(page);
    await check(page, '真实模型，配音是模拟的');
    await panel(page).getByLabel('视频模型').click();
    await expect(page.getByRole('option').first()).toBeVisible();
    await check(page, '选模型', { popup: true });
    await page.keyboard.press('Escape');
    await openTab(page, '画面和台词');
    await uploadRecording(page, '你来了。');
    await expect(speech(page).getByText('自己上传', { exact: true })).toBeVisible(SLOW);
    await check(page, '自己上传的录音');
    await openTab(page, '生成');
    await expect(panel(page)).not.toContainText('模拟的提示音');
    await pay(page).click();
    await openTab(page, '记录');
    await expect(records(page).getByText('已暂停')).toBeVisible(SLOW);
    await check(page, '暂停');
    await openTab(page, '生成');
    await pay(page).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await check(page, '再花一次钱', { popup: true });
    await answer(page, '两份都可能扣费', '取消');
    await setStep(action, 'broken');
    await openTab(page, '记录');
    await expect(page.getByRole('region', { name: '处理一直没有的结果' })).toBeVisible({
      timeout: 60_000,
    });
    await check(page, '一直查不到');
    await page.getByRole('button', { name: '按扣费记账，不再等' }).click();
    await answer(page, '可以回来点“接着查”', '记账，不再等');
    await records(page).getByText('换一个供应商编号接着查').click();
    await expect(records(page).getByLabel('供应商编号')).toBeVisible();
    await check(page, '不再等之后');
    await openWorkSettings(page, `检查真实花费 ${color}`);
    await choose(page.getByLabel('默认的视频模型'), 'MAGI-2');
    await check(page, '作品设置');
    await page.goto('/models');
    await page.getByRole('link', { name: /^Sand\.ai/ }).click();
    await page.getByRole('button', { name: '测试连接' }).click();
    await expect(page.getByText('密钥可以用')).toBeVisible();
    await check(page, '模型页的 Sand.ai');
    await page.getByRole('link', { name: '添加供应商' }).click();
    await expect(page.getByRole('heading', { name: '文字模型', exact: true })).toBeVisible();
    await check(page, '添加供应商');
  });
}

test('付费按钮的价格不会自己变：别处改了时长，要看过才能按；自己换模型、自己改内容不用再问', async ({
  page,
}) => {
  test.slow();
  const action = '抬起伞沿，价格不会自己变';
  await setStep(action, 'pending');
  const { shotId, change } = await openReadyShot(page, { name: '价格不自己变', action });
  await pickMagi(page);
  await expect(pay(page)).toHaveText('花 1.50 元 生成视频（批量）');
  await expect(pay(page)).toBeEnabled();
  let submitted = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/videos')) submitted += 1;
  });

  const shot = await (await page.request.get(`/api/shots/${shotId}`)).json();
  await change(`/api/shots/${shotId}`, shot.version, { durationMs: 10_000 });
  const place = await pay(page).boundingBox();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(pay(page)).toHaveText('花 3.00 元 生成视频（批量）');
  await expect(pay(page)).toBeDisabled();
  await expect(panel(page)).toContainText(
    '原来是MAGI-2（批量），1.50 元；现在是MAGI-2（批量），3.00 元',
  );
  // 人正要点的地方，现在点下去什么都不会发生。
  if (!place) throw new Error('没有显示');
  await page.mouse.click(place.x + place.width / 2, place.y + place.height / 2);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(submitted).toBe(0);
  await panel(page).getByRole('button', { name: '知道了，按现在的' }).click();
  await expect(pay(page)).toBeEnabled();

  const changed = panel(page).getByText('刚才变了，先看一下再生成');
  await panel(page).getByRole('radio', { name: /实时/ }).check();
  await expect(pay(page)).toHaveText('花 5.00 元 生成视频（实时）');
  await expect(pay(page)).toBeEnabled();
  await page.reload();
  await openTab(page, '画面和台词');
  await page.getByLabel('时长（秒）').fill('6');
  await page.getByRole('tab', { name: /^生成/ }).click();
  await answer(page, '画面和台词还没有保存', '保存并继续');
  await expect(pay(page)).toHaveText('花 1.80 元 生成视频（批量）');
  await expect(pay(page)).toBeEnabled();
  await expect(changed).toHaveCount(0);
});
