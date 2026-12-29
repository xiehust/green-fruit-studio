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
import { answer, signIn, workCard } from './support.ts';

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
