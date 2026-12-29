import { writeBreakdownRequest } from '@green-fruit/models';
import { createSimulatedTextModel } from '@green-fruit/models/simulated-text';
import {
  type ModelSettings,
  type Provider,
  readSource,
  SAMPLE_SCRIPT,
  splitEpisodes,
  type TextModelSettings,
} from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { startTextProvider, type TextProvider } from '../test/support/text-provider.ts';
import { card, heading, SLOW, saved } from './script.ts';
import { inStudio, SPLITTING, SPLITTING_PROVIDER_PORT } from './studios.ts';
import { answer, comeBack, signIn, stayBehind, workCard } from './support.ts';

/** 用主人设置的文字模型拆：写明价格，没有拆成时说清有没有花钱，再试一次。连的是本机的假供应商。 */

// 选好的模型是整个 studio 共用的，几条不能同时跑。
test.describe.configure({ mode: 'serial' });
let provider: TextProvider;
test.beforeAll(async () => {
  provider = await startTextProvider('openai', SPLITTING_PROVIDER_PORT);
});
test.afterAll(() => provider.stop());
test.use(inStudio(SPLITTING));

/** 一份合格的回答。 */
async function goodAnswer(): Promise<string> {
  const [episode] = splitEpisodes(SAMPLE_SCRIPT.text);
  const request = writeBreakdownRequest({
    source: readSource(episode?.paragraphs ?? []),
    known: { characters: [], locations: [] },
  });
  const { value } = await createSimulatedTextModel({ delayMs: 0 }).generateJson(request);
  return JSON.stringify(value);
}

/** 登录并选好拆剧本用的模型。priced 为 false 时不填单价。 */
async function chooseModel(page: Page, priced: boolean) {
  await signIn(page);
  const send = async <T>(method: 'get' | 'post' | 'patch', url: string, data?: object) => {
    const response = await page.request[method](url, {
      headers: { origin: SPLITTING.url },
      ...(data ? { data } : {}),
    });
    expect([url, response.ok()]).toEqual([url, true]);
    return (await response.json()) as T;
  };
  const added = await send<Provider>('post', '/api/providers', {
    requestId: crypto.randomUUID(),
    // 名称不能重复，几条测试在同一套里。
    name: `假供应商 ${crypto.randomUUID().slice(0, 8)}`,
    protocol: 'openai',
    auth: 'none',
    baseUrl: provider.baseUrl,
  });
  const price = priced ? 1_000_000 : null;
  const model = await send<TextModelSettings>('post', `/api/providers/${added.id}/models`, {
    requestId: crypto.randomUUID(),
    name: 'fake-model',
    inputPerMillionCents: price,
    outputPerMillionCents: price,
  });
  const { purposes } = await send<ModelSettings>('get', '/api/model-settings');
  await send('patch', '/api/purposes/split_script', {
    version: purposes[0]?.version,
    saveId: crypto.randomUUID(),
    modelId: model.id,
  });
  /** 在别处改单价。 */
  let { version } = model;
  return async (perMillionCents: number) => {
    const changed = await send<TextModelSettings>('patch', `/api/text-models/${model.id}`, {
      version,
      saveId: crypto.randomUUID(),
      inputPerMillionCents: perMillionCents,
      outputPerMillionCents: perMillionCents,
    });
    version = changed.version;
  };
}

/** 从作品列表导入示例剧本，停在“导入好了”。 */
async function importSample(page: Page, name: string) {
  await page.goto('/works');
  await page.getByRole('button', { name: '导入剧本' }).click();
  const dialog = page.getByRole('dialog', { name: '导入剧本' });
  await dialog.getByRole('button', { name: '用示例剧本试试' }).click();
  await dialog.getByLabel('作品名称').fill(name);
  await dialog.getByRole('button', { name: '新建作品并导入' }).click();
  await expect(dialog).toContainText('导入好了');
  return dialog;
}

test('价格写大约和最多；没有拆成时说清花了多少，不自动重试；再试一次拆好，用量和花费查得到', async ({
  page,
}) => {
  await chooseModel(page, true);
  const dialog = await importSample(page, '失败再试');
  await expect(dialog).toContainText(/fake-model，大约 [\d.]+ 元，最多 [\d.]+ 元/);
  await expect(dialog).not.toContainText('模拟');

  // 供应商正忙：确定没有执行，没有花钱。
  provider.respondWith({ status: 429 });
  await dialog.getByRole('button', { name: '开始拆' }).click();
  await expect(page.getByRole('heading', { name: '这一集没有拆成' })).toBeVisible(SLOW);
  const reason = page.locator('.script-start .notice').first();
  await expect(reason).toContainText('没有花钱');
  await expect(reason).toContainText('不会自动重试');

  // 回答写到一半断开：可能已经扣费。
  provider.respondWith({ text: '{"scenes": [', after: 'break' });
  const sent = provider.requests.length;
  await page.getByRole('button', { name: '再试一次' }).click();
  await expect(reason).toContainText(/花费 [\d.]+ 元/, SLOW);
  await expect(reason).toContainText('可能');
  await page.reload();
  await expect(reason).toContainText(/花费 [\d.]+ 元/);
  expect(provider.requests.length).toBe(sent + 1);

  provider.respondWith({ text: await goodAnswer() });
  await page.getByRole('button', { name: '再试一次' }).click();
  await expect(heading(page)).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'AI 拆的' }).click();
  const facts = page.getByRole('dialog', { name: '这一份是怎么拆的' });
  await expect(facts).toContainText('fake-model');
  // 假供应商每次报告 120 个输入、34 个输出，每个一分钱。
  await expect(facts).toContainText('输入 120，输出 34 token');
  await expect(facts).toContainText('花费 1.54 元');
  await page.keyboard.press('Escape');

  // 重新拆没有成功时，现在这份不受影响。
  provider.respondWith({ status: 429 });
  await page.getByRole('button', { name: '重新拆' }).click();
  // 会真的花钱，是付费的样子。
  await expect(page.getByRole('alertdialog').getByRole('button', { name: '重新拆' })).toHaveClass(
    /paid/,
  );
  const question = await answer(page, '重新拆这一集？', '重新拆');
  expect(question).toMatch(/大约 [\d.]+ 元，最多 [\d.]+ 元/);
  const notice = page.getByText(/^重新拆没有成功/);
  await expect(notice).toContainText('没有花钱。现在这份没有变', SLOW);
  await page.getByRole('button', { name: '知道了' }).click();
  await expect(notice).toHaveCount(0);
  await expect(heading(page)).toBeVisible();
});

test('首页收起拆分稿之后，重新拆没有成功、又改了它，都重新提醒，点过去就看得到', async ({
  page,
}) => {
  test.slow();
  await chooseModel(page, true);
  provider.respondWith({ text: await goodAnswer() });
  const dialog = await importSample(page, '收起再拆');
  await dialog.getByRole('button', { name: '开始拆' }).click();
  await expect(heading(page)).toBeVisible(SLOW);
  const script = page.url();

  const openHome = () => page.goto('/works');
  const todo = page
    .getByRole('region', { name: '要你处理', exact: true })
    .getByRole('listitem')
    .filter({ hasText: '收起再拆' });
  const putAway = async () => {
    await todo.getByRole('button', { name: /^收起/ }).click();
    await expect(todo).toHaveCount(0);
  };
  await openHome();
  await expect(todo).toContainText('的拆分稿等你确认');
  await putAway();
  await expect(page.getByText('已收起，其他成员也不再看到')).toBeVisible();

  provider.respondWith({ status: 429 });
  await page.goto(script);
  await page.getByRole('button', { name: '重新拆' }).click();
  await answer(page, '重新拆这一集？', '重新拆');
  const notice = page.getByText(/^重新拆没有成功/);
  await expect(notice).toBeVisible(SLOW);
  await openHome();
  await expect(todo).toContainText('没有拆成');
  await expect(workCard(page, '收起再拆')).toContainText('剧本没有拆成');
  await todo.getByRole('link', { name: /^重试：收起再拆/ }).click();
  await expect(page).toHaveURL(script);
  await expect(notice).toBeInViewport();
  await openHome();
  await putAway();

  await page.goto(script);
  await card(page, 1).click();
  await page.getByRole('button', { name: '改写' }).click();
  await page
    .getByRole('form', { name: /^改写镜头/ })
    .getByLabel('动作')
    .fill('抬起伞沿');
  await page.getByRole('button', { name: '改好了' }).click();
  await saved(page);
  await openHome();
  await expect(todo).toContainText('的拆分稿等你确认');
  await expect(workCard(page, '收起再拆')).toContainText('拆分稿等你确认');
  await putAway();
});

test('两个窗口开着同一集：在一个里拆完，另一个没有刷新也不会再花一次', async ({
  page,
  context,
}) => {
  test.slow();
  await stayBehind(page);
  await chooseModel(page, true);
  const dialog = await importSample(page, '两个窗口');
  await dialog.getByRole('button', { name: '先看原文' }).click();
  const start = page.getByRole('button', { name: '开始拆' });
  await expect(start).toBeEnabled();
  const other = await context.newPage();
  await other.goto(page.url());
  const otherStart = other.getByRole('button', { name: '开始拆' });
  await expect(otherStart).toBeEnabled();

  provider.respondWith({ text: await goodAnswer() });
  const sent = provider.requests.length;
  await start.click();
  await expect(heading(page)).toBeVisible(SLOW);
  expect(provider.requests.length).toBe(sent + 1);
  const refused = other.waitForResponse('**/api/works/*/breakdowns');
  await otherStart.click();
  expect((await refused).status()).toBe(409);
  // 没有再拆，直接换成拆好的那一份。
  await expect(heading(other)).toBeVisible();

  // 重新拆也一样：先说明，看过最新的再点才会拆。
  await page.getByRole('button', { name: '重新拆' }).click();
  await answer(page, '重新拆这一集？', '重新拆');
  await expect(page.getByText('有更新的一份拆分稿')).toBeVisible(SLOW);
  expect(provider.requests.length).toBe(sent + 2);
  await other.getByRole('button', { name: '重新拆' }).click();
  await answer(other, '重新拆这一集？', '重新拆');
  await expect(other.getByText('这一集刚刚在别处又拆过一次，没有提交')).toBeInViewport();
  await expect(other.getByText('有更新的一份拆分稿')).toBeVisible();
  expect(provider.requests.length).toBe(sent + 2);
  await other.getByRole('button', { name: '重新拆' }).click();
  await answer(other, '重新拆这一集？', '重新拆');
  await expect(other.getByRole('button', { name: /，共 3 份$/ })).toBeVisible(SLOW);
  expect(provider.requests.length).toBe(sent + 3);
});

test('导入的对话框还开着时，在别处拆完了：不会再花一次，写明在别处拆过', async ({
  page,
  context,
}) => {
  await stayBehind(page);
  test.slow();
  await chooseModel(page, true);
  const dialog = await importSample(page, '对话框还开着');
  const start = dialog.getByRole('button', { name: '开始拆' });
  await expect(start).toBeEnabled();
  provider.respondWith({ text: await goodAnswer() });
  const sent = provider.requests.length;
  const other = await context.newPage();
  await other.goto('/works');
  await other.getByRole('link', { name: '对话框还开着', exact: true }).click();
  await other.getByRole('button', { name: '开始拆' }).click();
  await expect(heading(other)).toBeVisible(SLOW);

  await start.click();
  await expect(dialog).toContainText('这一集刚刚在别处又拆过一次，没有提交');
  await expect(dialog.getByRole('listitem').first()).toContainText('在别处拆过');
  expect(provider.requests.length).toBe(sent + 1);
  await dialog.getByRole('button', { name: '先看原文' }).click();
  await expect(heading(page)).toBeVisible();
});

test('在别处改了单价：开始拆先停住，看过现在的价格、在另一个位置点过才能拆', async ({ page }) => {
  const setPrice = await chooseModel(page, true);
  provider.respondWith({ text: await goodAnswer() });
  const sent = provider.requests.length;
  const dialog = await importSample(page, '单价变了');
  const accept = page.getByRole('button', { name: '按现在的价格' });
  const start = page.getByRole('button', { name: '开始拆' });
  await expect(start).toBeEnabled();

  // 导入的对话框不会自己刷新，点了才知道单价变了。双击的第二下不能按新的价格拆。
  await setPrice(2_000_000);
  await start.dblclick();
  await expect(dialog).toContainText(/刚才是 .*fake-model，大约 .*；现在是 .*fake-model，大约/);
  await expect(start).toBeDisabled();
  await accept.dblclick();
  await expect(start).toBeEnabled();
  await dialog.getByRole('button', { name: '先看原文' }).click();

  await expect(page.locator('.script-start')).toBeVisible();
  await expect(start).toBeEnabled();
  await setPrice(3_000_000);
  await comeBack(page);
  await expect(page.locator('.price-hold')).toContainText('价格或要做的内容刚刚变了');
  await expect(accept).toBeInViewport();
  await expect(start).toBeDisabled();
  await accept.dblclick();
  await expect(start).toBeEnabled();
  expect(provider.requests.length).toBe(sent);
  await start.click();
  await expect(heading(page)).toBeVisible(SLOW);
  expect(provider.requests.length).toBe(sent + 1);
});

test('正在拆的时候别处改了单价：没有拆成之后，“再试一次”先停住', async ({ page }) => {
  await stayBehind(page);
  test.slow();
  const setPrice = await chooseModel(page, true);
  const dialog = await importSample(page, '途中改了单价');
  provider.respondWith(async () => {
    await new Promise((done) => setTimeout(done, 3000));
    return { status: 429 };
  });
  await dialog.getByRole('button', { name: '开始拆' }).click();
  await expect(page.getByRole('heading', { name: '正在拆这一集' })).toBeVisible();
  await setPrice(3_000_000);
  await expect(page.getByRole('heading', { name: '这一集没有拆成' })).toBeVisible(SLOW);
  const again = page.getByRole('button', { name: '再试一次' });
  await expect(page.locator('.price-hold')).toContainText(
    /价格或要做的内容刚刚变了：刚才是 .*fake-model，大约 .*；现在是/,
  );
  await expect(again).toBeDisabled();
  await page.getByRole('button', { name: '按现在的价格' }).click();
  await expect(again).toBeEnabled();
});

test('往已有作品导入，双击“导入”：第二下不会点中刚出现的“开始拆”', async ({ page }) => {
  test.slow();
  await chooseModel(page, true);
  provider.respondWith({ text: await goodAnswer() });
  const sent = provider.requests.length;
  const start = page.getByRole('button', { name: /^开始拆/ });
  let hits = 0;
  // 集数不同，对话框高矮不同，按钮正好在鼠标下面的只是其中几种。
  for (const [height, count, gap] of [
    [900, 5, 150],
    [900, 6, 150],
    [1000, 6, 350],
    [1200, 6, 150],
    [900, 7, 150],
  ] as const) {
    await page.setViewportSize({ width: 1440, height });
    const name = `双击导入 ${height} ${count} ${gap}`;
    const work = await page.request.post('/api/works', {
      headers: { origin: SPLITTING.url },
      data: {
        requestId: crypto.randomUUID(),
        name,
        aspectRatio: '9:16',
        styleType: 'anime',
        styleDescription: '',
      },
    });
    expect(work.ok()).toBe(true);
    await page.goto('/works');
    await page.getByRole('button', { name: `${name}：更多` }).click();
    await page.getByRole('menuitem', { name: /导入/ }).click();
    const dialog = page.getByRole('dialog', { name: /导入/ });
    const text = Array.from(
      { length: count },
      (_, index) =>
        `第${index + 1}集 甲\n${index + 1}-1 菜市场 日 外\n阿梅：鱼怎么卖？\n老周低头刮鳞。`,
    ).join('\n');
    await dialog
      .locator('input[type=file]')
      .setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from(text) });
    const go = dialog.getByRole('button', { name: /^导入/ }).last();
    await expect(go).toBeEnabled();
    await go.hover();
    const box = await go.boundingBox();
    if (!box) throw new Error('看不见“导入”');
    const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
    await page.mouse.click(...at);
    await page.waitForTimeout(gap);
    await page.mouse.click(...at);
    await expect(start).toBeEnabled();
    const isUnder = await start.evaluate(
      (button, [x, y]) => button.contains(document.elementFromPoint(x, y)),
      at,
    );
    if (isUnder) hits++;
  }
  // 不是碰巧没有点中。
  expect(hits).toBeGreaterThan(0);
  expect(provider.requests.length).toBe(sent);
});

test('没有填单价时写明只记用量', async ({ page }) => {
  await chooseModel(page, false);
  provider.respondWith({ text: await goodAnswer() });
  const dialog = await importSample(page, '没有单价');
  await expect(dialog).toContainText('还没有填单价，只记用量');
  await dialog.getByRole('button', { name: '开始拆' }).click();
  await expect(heading(page)).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'AI 拆的' }).click();
  await expect(page.getByRole('dialog', { name: '这一份是怎么拆的' })).toContainText(
    '没有填单价，只记了用量',
  );
});
