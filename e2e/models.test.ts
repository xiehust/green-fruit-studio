import type {
  ImageModelOption,
  ModelSettings,
  Provider,
  Purpose,
  PurposeSettings,
  VideoModelOption,
} from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { SAND_AI_KEY } from './sand-ai.ts';
import { inStudio, MODELS } from './studios.ts';
import {
  answer,
  choose,
  clickPaid,
  createWork,
  loseNextResponse,
  openReadyShot,
  openTab,
  save,
  signIn,
  signInWithPassword,
  stayBehind,
} from './support.ts';
import { baseUrlOf, WRONG_KEY } from './text-providers.ts';

// 这里会换“拆剧本”的默认模型，不能影响别的测试。
test.use(inStudio(MODELS));

const KEY = 'e2e-secret-Qw42-9c1d';
let counter = 0;
/** 名称不能重复，几个测试同时在用同一个数据库。 */
const unique = (name: string) => `${name} ${crypto.randomUUID().slice(0, 6)}-${++counter}`;

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
/** 正在添加的供应商，或者正在选接口类型。 */
const adding = (page: Page) => page.getByRole('heading', { level: 2, name: /^添加/ });
/** 列表里的一家。几个测试共用一个数据库，所以列表里还有别人的。 */
const provider = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
/** 正在看怎么连接的那一家，同时只有一家。外面的区域排在前面，最里面的才是它。 */
const opened = (page: Page) =>
  page
    .getByRole('region')
    .filter({ has: page.getByRole('form', { name: '连接方式' }) })
    .last();
const result = (page: Page) => opened(page).getByRole('region', { name: /测试结果$/ });
const testButton = (page: Page) =>
  opened(page).getByRole('button', { name: '测试连接', exact: true });
const splitting = (page: Page) => page.getByRole('region', { name: '拆剧本', exact: true });
const purpose = (page: Page) => splitting(page).getByRole('combobox');
const keyInput = (page: Page) => page.getByRole('textbox', { name: '密钥' });
const row = (page: Page, model: string) =>
  opened(page).getByRole('row', { name: new RegExp(model) });

const KINDS = { text: '语言', image: '图片', video: '视频', speech: '配音' };
const tab = (page: Page, kind: keyof typeof KINDS) =>
  page
    .getByRole('navigation', { name: '模型类别' })
    .getByRole('link', { name: new RegExp(`^${KINDS[kind]}`) });

async function openNew(page: Page, type: string) {
  await page.getByRole('link', { name: '模型', exact: true }).click();
  await page.getByRole('link', { name: '添加供应商' }).click();
  await page.getByRole('link', { name: type }).click();
  await expect(adding(page)).toHaveText(`添加供应商：${type}`);
}

/** 建好一个 OpenAI 兼容的供应商，停在它的连接方式。 */
async function createProvider(page: Page, { key = KEY, name = unique('供应商') } = {}) {
  await openNew(page, 'OpenAI 兼容');
  await page.getByLabel('名称').fill(name);
  await page.getByLabel('接口地址').fill(baseUrlOf('openai'));
  await keyInput(page).fill(key);
  await page.getByRole('button', { name: /^保存，/ }).click();
  await expect(opened(page)).toHaveAccessibleName(name);
  return name;
}
async function openConnection(page: Page, name: string) {
  await provider(page, name).getByRole('link', { name: '修改连接' }).click();
  // 原来展开的是另一家，要等换过来，不然会点到它的按钮。
  await expect(opened(page)).toHaveAccessibleName(name);
}

async function addModel(page: Page, name: string, prices?: [string, string]) {
  await opened(page).getByRole('button', { name: '添加模型' }).click();
  const form = page.getByRole('form', { name: '添加模型' });
  await form.getByLabel('模型名').fill(name);
  if (prices) {
    await form.getByLabel(/^输入单价/).fill(prices[0]);
    await form.getByLabel(/^输出单价/).fill(prices[1]);
  }
  await form.getByRole('button', { name: '添加', exact: true }).click();
  await expect(row(page, name)).toBeVisible();
}

/** 记下浏览器收到的全部接口回答。 */
function recordResponses(page: Page) {
  const bodies: Promise<string>[] = [];
  page.on('response', (response) => {
    // 一直开着的那个连接没有结束的时候，里面也只有哪里变了。
    const isEndless = response.headers()['content-type']?.startsWith('text/event-stream');
    if (response.url().includes('/api/') && !isEndless)
      bodies.push(response.text().catch(() => ''));
  });
  return async () => (await Promise.all(bodies)).join('\n');
}

/** 页面上、输入框里和浏览器的存储里都没有密钥。 */
async function expectNoKey(page: Page, key = KEY) {
  const found = await page.evaluate(() => {
    const values = [...document.querySelectorAll('input, textarea')].map(
      (input) => (input as HTMLInputElement).value,
    );
    return [
      document.documentElement.outerHTML,
      ...values,
      JSON.stringify(localStorage),
      JSON.stringify(sessionStorage),
      JSON.stringify(history.state),
      location.href,
    ].join('\n');
  });
  expect(found).not.toContain(key);
}

// 下面几条都会改“拆剧本”的默认模型，它只有一份，所以一条一条来。
test.describe('从添加到用起来', () => {
  test.describe.configure({ mode: 'serial' });

  test('OpenAI 兼容：从剧本过来，添加、测试、设为默认，再回到剧本；密钥不出现在页面和回答里', async ({
    page,
  }) => {
    const responses = recordResponses(page);
    await signIn(page);
    await page.goto('/models/text?from=/works/e2e/script');
    await page.getByRole('link', { name: '添加供应商' }).click();
    await page.getByRole('link', { name: 'OpenAI 兼容' }).click();
    const name = unique('DeepSeek');
    await page.getByLabel('名称').fill(name);
    await page.getByLabel('接口地址').fill(`${baseUrlOf('openai')}/chat/completions`);
    // 不让浏览器当成密码记住，但看不到内容。
    await expect(keyInput(page)).not.toHaveAttribute('type', 'password');
    await expect(keyInput(page)).toHaveAttribute('autocomplete', 'off');
    await expect(keyInput(page)).toHaveCSS('-webkit-text-security', 'disc');
    await keyInput(page).fill(KEY);
    await page.getByRole('button', { name: /^保存，/ }).click();

    await expect(opened(page)).toHaveAccessibleName(name);
    await expect(page.locator('.saved-key')).toContainText('尾号 9c1d');
    await expect(page.getByLabel('接口地址')).toHaveValue(baseUrlOf('openai'));
    const progress = page.getByRole('list', { name: '设置进度' });
    await expect(progress.locator('[aria-current]')).toContainText('加一个模型');
    await expect(testButton(page)).toBeDisabled();
    await expectNoKey(page);

    await addModel(page, 'writer-1', ['1', '4.5']);
    await expect(row(page, 'writer-1')).toContainText('4.50 元');
    await expect(progress.locator('[aria-current]')).toContainText('测试连接');
    await testButton(page).click();
    await expect(result(page)).toContainText('连接正常');
    await expect(result(page).getByRole('listitem')).toHaveText([
      '连上供应商正常',
      '身份和权限正常',
      '模型名正常',
      '按格式回答正常',
    ]);
    await expect(result(page)).toContainText('按给定格式输出');
    await expect(result(page)).toContainText('输入 120、输出 34 token');
    await expect(opened(page)).toContainText('已连接');

    await expect(progress.locator('[aria-current]')).toContainText('让“拆剧本”用它');
    await choose(purpose(page), `${name} · writer-1`);
    await expect(page.getByText('设置好了，拆剧本会用 writer-1')).toBeVisible();
    await expect(splitting(page)).toContainText('可以用');
    await expect(splitting(page)).toContainText('每百万 token：输入 1 元，输出 4.50 元');
    const back = page
      .getByRole('region', { name: '下一步' })
      .getByRole('link', { name: '回到剧本' });
    await expect(back).toHaveAttribute('href', '/works/e2e/script');

    await page.reload();
    await expect(page.getByText('设置好了，拆剧本会用 writer-1')).toBeVisible();
    await expectNoKey(page);
    expect(await responses()).toContain('9c1d');
    expect(await responses()).not.toContain(KEY);
    await back.click();
    await expect(page).toHaveURL(/\/works\/e2e\/script$/);
  });

  test('Anthropic Messages：只支持提示词要求的模型也能用；没填单价时说明只记用量', async ({
    page,
  }) => {
    await signIn(page);
    await openNew(page, 'Anthropic Messages');
    const name = unique('Claude');
    await page.getByLabel('名称').fill(name);
    await expect(page.getByLabel('接口地址')).toHaveValue('https://api.anthropic.com');
    await page.getByLabel('接口地址').fill(baseUrlOf('anthropic'));
    await expect(page.getByLabel('鉴权方式')).toHaveText('x-api-key');
    await keyInput(page).fill(KEY);
    await page.getByRole('button', { name: /^保存，/ }).click();
    await expect(opened(page)).toHaveAccessibleName(name);
    await addModel(page, 'claude-prompt-only');
    await testButton(page).click();
    await expect(result(page)).toContainText('它不支持格式约束，只能在提示词里要求');
    await choose(purpose(page), `${name} · claude-prompt-only`);
    await expect(splitting(page)).toContainText('没有填齐单价，只记用量');
    await expect(row(page, 'claude-prompt-only')).toContainText('拆剧本');
  });

  test('Amazon Bedrock：只用键盘走完；默认用服务器的身份，没有权限时说明缺什么', async ({
    page,
  }) => {
    test.slow();
    await signIn(page);
    const focused = page.locator(':focus');
    const tabTo = async (name: string | RegExp, role: Parameters<Page['getByRole']>[0]) => {
      // 供应商和模型的按钮，每一家都有，要的是正在看的那一家的。
      const inside = opened(page).getByRole(role, { name });
      const target = ((await inside.count()) > 0 ? inside : page.getByRole(role, { name })).first();
      // 别的测试也在添加供应商，前面可能有很多家。
      for (let step = 0; step < 600; step += 1) {
        await page.keyboard.press('Tab');
        // 走到页面末尾会绕回开头，中间有一下不在页面里。
        if ((await focused.count()) === 0) continue;
        const visible = await focused.evaluate((element) =>
          [element, element.closest('.protocol')].some(
            (one) => one && getComputedStyle(one).outlineStyle === 'solid',
          ),
        );
        expect(visible).toBe(true);
        if (await target.evaluate((element) => element === document.activeElement)) return;
      }
      throw new Error(`按 Tab 走不到“${name}”`);
    };
    await tabTo('模型', 'link');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('link', { name: '添加供应商' })).toBeVisible();
    await tabTo('添加供应商', 'link');
    await page.keyboard.press('Enter');
    await expect(adding(page)).toHaveText('添加语言供应商');
    await tabTo('Amazon Bedrock', 'link');
    await page.keyboard.press('Enter');
    await expect(page.getByText('aws sts get-caller-identity')).toBeVisible();
    await expect(page.getByText('bedrock:InvokeModelWithResponseStream')).toBeVisible();
    await expect(page.getByRole('textbox', { name: '密钥' })).toBeHidden();
    const name = unique('AWS');
    await tabTo('名称', 'textbox');
    await page.keyboard.type(name);
    await tabTo('区域', 'textbox');
    await page.keyboard.type('us-east-1');
    await page.keyboard.press('Enter');
    await expect(opened(page)).toHaveAccessibleName(name);

    for (const model of ['claude-denied', 'global.anthropic.claude-test']) {
      await tabTo('添加模型', 'button');
      await page.keyboard.press('Enter');
      await expect(page.getByLabel('模型名')).toBeFocused();
      await page.keyboard.type(model);
      await page.keyboard.press('Enter');
      await expect(row(page, model)).toBeVisible();
    }
    // 收起表单后，焦点还在原来的地方，不用从头走。
    await expect(opened(page).getByRole('button', { name: '添加模型' })).toBeFocused();
    await tabTo('测试 claude-denied', 'button');
    await page.keyboard.press('Enter');
    await expect(result(page)).toContainText('没有权限用这个模型');
    await expect(result(page)).toBeInViewport();
    await expect(result(page)).toContainText('bedrock:InvokeModelWithResponseStream');
    await expect(result(page).getByRole('listitem').nth(1)).toHaveText('身份和权限有问题');
    await expect(result(page).getByRole('listitem').nth(2)).toHaveText('模型名没测到');

    await expect(page.getByRole('button', { name: '测试 claude-denied' })).toBeFocused();
    await tabTo('测试 global.anthropic.claude-test', 'button');
    await page.keyboard.press('Enter');
    await expect(result(page)).toContainText('连接正常');
    await page.goto(page.url());
    await tabTo(/用哪个模型/, 'combobox');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('listbox')).toBeVisible();
    const option = page.getByRole('option', { name: `${name} · global.anthropic.claude-test` });
    for (let step = 0; step < 60; step += 1) {
      if ((await option.getAttribute('data-highlighted')) !== null) break;
      await page.keyboard.press('ArrowDown');
    }
    await page.keyboard.press('Enter');
    await expect(row(page, 'claude-test')).toContainText('拆剧本');

    // 正在用作默认的，停用前先问，删除时说明要先换一个。
    await page.getByRole('switch', { name: '启用 global.anthropic.claude-test' }).click();
    await answer(page, '会影响：拆剧本', '取消');
    await page.getByRole('button', { name: '删除 global.anthropic.claude-test' }).click();
    await expect(page.getByRole('alert')).toContainText('正在用它的：拆剧本。请先在上面换一个');
    await page.getByRole('button', { name: `删除 ${name}` }).click();
    await expect(page.getByRole('alert')).toContainText(`没有删除供应商“${name}”`);
    await page.getByRole('switch', { name: `启用 ${name}` }).click();
    await answer(page, '会影响：拆剧本', '取消');
    await page.getByRole('link', { name: '模型', exact: true }).click();
    await openConnection(page, name);
    await page.getByLabel('区域').fill('us-west-2');
    await expect(opened(page)).toContainText('会影响：拆剧本');
    await page.getByLabel('区域').fill('us-east-1');

    await choose(purpose(page), '模拟模型（不联网，不花钱）');
    await expect(splitting(page)).toContainText('现在是模拟的，不会真的拆');
    await expect(tab(page, 'text')).toContainText('有模拟的');
    await page.getByRole('button', { name: '删除 global.anthropic.claude-test' }).click();
    await answer(page, '删除模型', '删除模型');
    await expect(row(page, 'claude-test')).toBeHidden();
  });
});

test('改地址必须重新填密钥，并说明为什么；填好保存后，输入框立刻清空', async ({ page }) => {
  await signIn(page);
  await createProvider(page);
  await expect(keyInput(page)).toBeHidden();
  const address = page.getByLabel('接口地址');
  await address.fill(`http://${new URL(baseUrlOf('openai')).host}/other`);
  await expect(page.getByText('要重新填写密钥。')).toBeVisible();
  await expect(page.getByText('把地址改成自己的，就能收到它')).toBeVisible();
  await expect(testButton(page)).toBeDisabled();
  await save(page);
  // 没填就提交不了。
  await expect(keyInput(page)).toBeFocused();
  await expect(page.getByText('有未保存的修改')).toBeVisible();

  // 改回去就不用填。
  await address.fill(baseUrlOf('openai'));
  await expect(page.locator('.saved-key')).toContainText('尾号 9c1d');
  await expect(page.getByText('有未保存的修改')).toBeHidden();

  await address.fill(`http://${new URL(baseUrlOf('openai')).host}/other`);
  await keyInput(page).fill('another-key-5e6f');
  await save(page);
  await expect(page.getByText('已保存', { exact: true })).toBeVisible();
  await expect(page.locator('.saved-key')).toContainText('尾号 5e6f');
  await expect(keyInput(page)).toBeHidden();
  await expectNoKey(page, 'another-key-5e6f');
});

test('只换密钥：没收到回答时再保存一次就好；写到一半离开会先问，回来时不留着', async ({ page }) => {
  await signIn(page);
  const name = await createProvider(page);
  await page.getByRole('button', { name: '更换' }).click();
  await expect(keyInput(page)).toBeFocused();
  await keyInput(page).fill('half-typed-key-1111');
  await page.getByRole('link', { name: '收起连接' }).click();
  await answer(page, '有未保存的修改', '离开，不保存');
  await expect(keyInput(page)).toHaveCount(0);
  await openConnection(page, name);
  await expect(page.locator('.saved-key')).toContainText('尾号 9c1d');
  await expectNoKey(page, 'half-typed-key-1111');

  await page.getByRole('button', { name: '更换' }).click();
  await keyInput(page).fill('replaced-key-2222');
  await loseNextResponse(page, '**/api/providers/*', 'PATCH');
  await save(page);
  await expect(page.getByText('不确定有没有保存成功')).toBeInViewport();
  await save(page);
  await expect(page.getByText('已保存', { exact: true })).toBeVisible();
  await expect(page.locator('.saved-key')).toContainText('尾号 2222');
  await expectNoKey(page, 'replaced-key-2222');
});

test('密钥不对时说清楚下一步，供应商把密钥写进错误信息也不会显示出来', async ({ page }) => {
  const responses = recordResponses(page);
  await signIn(page);
  await createProvider(page, { key: WRONG_KEY });
  await addModel(page, 'writer');
  await testButton(page).click();
  await expect(result(page)).toContainText('密钥不对');
  await expect(result(page).getByRole('listitem').nth(0)).toHaveText('连上供应商正常');
  await expect(result(page).getByRole('listitem').nth(1)).toHaveText('身份和权限有问题');
  await expect(opened(page)).toContainText('测试没有通过');
  await expectNoKey(page, WRONG_KEY);
  expect(await responses()).not.toContain(WRONG_KEY);
});

test('没收到回答之后换成另一把密钥，存下来的是后填的那一把', async ({ page }) => {
  await signIn(page);
  await createProvider(page);
  await page.getByRole('button', { name: '更换' }).click();
  await keyInput(page).fill('first-try-key-1111');
  await loseNextResponse(page, '**/api/providers/*', 'PATCH');
  await save(page);
  await expect(page.getByText('不确定有没有保存成功')).toBeInViewport();
  await keyInput(page).fill('second-try-key-2222');
  await save(page);
  await expect(page.getByText('已保存', { exact: true })).toBeVisible();
  await expect(page.locator('.saved-key')).toContainText('尾号 2222');
  await page.reload();
  await expect(page.locator('.saved-key')).toContainText('尾号 2222');
});

test.describe('换密钥没收到回答，之后又不换了', () => {
  const KEPT = '上次新填的密钥没有换上，仍用原来的，尾号 9c1d';
  /** 填好新密钥，保存时没收到回答，再点“不换了”。 */
  async function giveUp(page: Page) {
    await page.getByRole('button', { name: '更换' }).click();
    await keyInput(page).fill('replaced-key-2222');
    await save(page);
    await expect(page.getByText('不确定有没有保存成功')).toBeInViewport();
    await page.getByRole('button', { name: '不换了' }).click();
    await expect(page.getByText('还不确定上次有没有保存')).toBeVisible();
  }
  const status = (page: Page) => page.locator('.save-bar').getByRole('status');

  test('其实已经换上了：说清楚现在用的是哪一把，名称也一起改好', async ({ page }) => {
    await signIn(page);
    await createProvider(page);
    await loseNextResponse(page, '**/api/providers/*', 'PATCH');
    await giveUp(page);
    const name = `改名 ${crypto.randomUUID().slice(0, 8)}`;
    await page.getByLabel('名称', { exact: true }).fill(name);
    await save(page);
    await expect(status(page)).toContainText('上次新填的密钥其实已经换上了，尾号 2222');
    await expect(status(page)).toContainText('原来的已经不在，要用它得重新填一次。已保存');
    await expect(status(page)).toBeInViewport();
    await expect(page.locator('.saved-key')).toContainText('尾号 2222');
    await expect(opened(page)).toHaveAccessibleName(name);
    await expectNoKey(page, 'replaced-key-2222');
    await page.reload();
    await expect(page.locator('.saved-key')).toContainText('尾号 2222');
    await expect(opened(page)).toHaveAccessibleName(name);
  });

  test('没有换上：仍用原来的，之后照常能改；那次请求晚到也不会再换掉', async ({ page }) => {
    await signIn(page);
    await createProvider(page);
    const late = Promise.withResolvers<{ url: string; data: string }>();
    await page.route(
      '**/api/providers/*',
      async (route) => {
        late.resolve({ url: route.request().url(), data: route.request().postData() ?? '' });
        await route.abort();
      },
      { times: 1 },
    );
    await giveUp(page);
    // 去弄清的这一次也没收到回答，再点一次就好。
    await loseNextResponse(page, '**/api/providers/*', 'PATCH');
    await save(page);
    await expect(page.getByText('不确定有没有保存成功')).toBeInViewport();
    await save(page);
    await expect(status(page)).toHaveText(KEPT);
    await expect(page.locator('.saved-key')).toContainText('尾号 9c1d');

    const { url, data } = await late.promise;
    const response = await page.request.patch(url, {
      headers: { origin: new URL(url).origin, 'content-type': 'application/json' },
      data,
    });
    expect(response.status()).toBe(409);
    const name = `改名 ${crypto.randomUUID().slice(0, 8)}`;
    await page.getByLabel('名称', { exact: true }).fill(name);
    await save(page);
    await expect(status(page)).toHaveText('已保存');
    await page.reload();
    await expect(opened(page)).toHaveAccessibleName(name);
    await expect(page.locator('.saved-key')).toContainText('尾号 9c1d');
  });

  test('连地址一起改过又改回去：先弄清，没换上就不用再填密钥', async ({ page }) => {
    await signIn(page);
    await createProvider(page);
    const address = page.getByLabel('接口地址');
    await address.fill(`http://${new URL(baseUrlOf('openai')).host}/other`);
    await keyInput(page).fill('replaced-key-2222');
    await page.route('**/api/providers/*', (route) => route.abort(), { times: 1 });
    await save(page);
    await expect(page.getByText('不确定有没有保存成功')).toBeInViewport();
    await address.fill(baseUrlOf('openai'));
    await page.getByRole('button', { name: '不换了' }).click();
    await save(page);
    await expect(status(page)).toHaveText(KEPT);
  });

  /** 另一个管理员同时改了这个供应商。 */
  async function changeByOther(page: Page, changes: object) {
    const url = `/api/providers/${page.url().split('/').at(-1)}`;
    const { version } = await (await page.request.get(url)).json();
    const response = await page.request.patch(url, {
      headers: { origin: new URL(page.url()).origin },
      data: { version, saveId: crypto.randomUUID(), ...changes },
    });
    expect(response.status()).toBe(200);
  }

  for (const [what, changes, now] of [
    ['换了密钥', { key: 'someone-else-9999' }, '现在保存的密钥尾号 9999'],
    ['改成不需要密钥', { auth: 'none' }, '现在没有密钥'],
  ] as const) {
    test(`没有换上，别人同时${what}：不说成仍用原来的`, async ({ page }) => {
      await signIn(page);
      await createProvider(page);
      await page.route('**/api/providers/*', (route) => route.abort(), { times: 1 });
      await giveUp(page);
      await changeByOther(page, changes);
      await save(page);
      await expect(page.getByText(`上次新填的密钥没有换上。${now}`)).toBeInViewport();
      await expect(page.getByText('仍用原来的')).toHaveCount(0);
      await expect(page.getByText('别人刚改过，你的修改还没有保存。')).toBeInViewport();
    });
  }

  test('别人这时也改过：分不清时照实说，不说成换上了或没换上', async ({ page }) => {
    await signIn(page);
    await createProvider(page);
    await loseNextResponse(page, '**/api/providers/*', 'PATCH');
    await giveUp(page);
    await changeByOther(page, { name: `别人改的 ${crypto.randomUUID().slice(0, 8)}` });
    await save(page);
    await expect(page.getByText('别人刚改过，你的修改还没有保存。')).toBeInViewport();
    await expect(
      page.getByText('上次新填的密钥有没有换上，分不清了。现在保存的密钥尾号 2222，请核对'),
    ).toBeInViewport();
    await page.getByRole('button', { name: '放弃我的修改，使用最新内容' }).click();
    await expect(page.locator('.saved-key')).toContainText('尾号 2222');
    await expect(page.getByText('还不确定上次有没有保存')).toBeHidden();
  });
});

test('保存途中又换了一把密钥，后填的不会丢，会提示还没保存', async ({ page }) => {
  await signIn(page);
  await createProvider(page);
  const release = Promise.withResolvers<void>();
  await page.route('**/api/providers/*', async (route) => {
    if (route.request().method() === 'PATCH') await release.promise;
    await route.continue();
  });
  await page.getByRole('button', { name: '更换' }).click();
  await keyInput(page).fill('first-try-key-1111');
  await save(page);
  await expect(page.getByText('正在保存…')).toBeVisible();
  await keyInput(page).fill('second-try-key-2222');
  release.resolve();
  await expect(page.getByText('有未保存的修改')).toBeVisible();
  await expect(keyInput(page)).toHaveValue('second-try-key-2222');
  await expect(keyInput(page)).toBeFocused();
  await save(page);
  await expect(page.locator('.saved-key')).toContainText('尾号 2222');
  await expect(keyInput(page)).toBeHidden();
});

test('冲突时对方改了地址，刚填的密钥就清空，重新填了才能保存', async ({ page, context }) => {
  await stayBehind(page);
  await signIn(page);
  await createProvider(page);
  const other = await context.newPage();
  await other.goto(page.url());
  const moved = `http://${new URL(baseUrlOf('openai')).host}/moved`;
  await other.getByLabel('接口地址').fill(moved);
  await keyInput(other).fill('others-key-3333');
  await save(other);
  await expect(other.locator('.saved-key')).toContainText('尾号 3333');

  let keysSent = 0;
  page.on('request', (request) => {
    if (request.method() === 'PATCH' && request.postData()?.includes('my-own-key')) keysSent += 1;
  });
  await page.getByRole('button', { name: '更换' }).click();
  await keyInput(page).fill('my-own-key-4444');
  await save(page);
  await page.getByRole('button', { name: /^保留我的修改/ }).click();
  await expect(page.getByLabel('接口地址')).toHaveValue(moved);
  await expect(page.getByText('你刚填的密钥没有保存，已经清空')).toBeVisible();
  await expect(keyInput(page)).toHaveValue('');
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await expectNoKey(page, 'my-own-key-4444');
  // 只有被拒绝的那一次带过它，没有发到新的地址。
  expect(keysSent).toBe(1);

  await keyInput(page).fill('typed-again-5555');
  await expect(page.getByText('你刚填的密钥没有保存')).toBeHidden();
  await save(page);
  await expect(page.locator('.saved-key')).toContainText('尾号 5555');
});

test('只是地址的写法不同，不用重填密钥；接口类型切走再切回来，地址还在；改成不需要密钥时说明会删掉', async ({
  page,
}) => {
  await signIn(page);
  await createProvider(page);
  const address = page.getByLabel('接口地址');
  await address.fill(`${baseUrlOf('openai')}/`);
  await expect(page.locator('.saved-key')).toContainText('尾号 9c1d');
  await save(page);
  await expect(page.getByText('已保存', { exact: true })).toBeVisible();
  await expect(address).toHaveValue(baseUrlOf('openai'));

  await choose(page.getByLabel('接口类型'), 'Anthropic Messages');
  await expect(address).toHaveValue('https://api.anthropic.com');
  await choose(page.getByLabel('接口类型'), 'OpenAI 兼容');
  await expect(address).toHaveValue(baseUrlOf('openai'));
  await expect(page.locator('.saved-key')).toContainText('尾号 9c1d');

  await choose(page.getByLabel('鉴权方式'), '不需要密钥');
  await expect(page.getByText('会删除已经保存的密钥（尾号 9c1d）')).toBeVisible();
  await save(page);
  await expect(page.getByText('已保存', { exact: true })).toBeVisible();
  await expect(page.getByText('会删除已经保存的密钥')).toBeHidden();
});

test('新建时名称先填好，能改；没填好时写明差什么，并停在那一格', async ({ page }) => {
  await signIn(page);
  // 别的测试可能已经添加过，列表里就没有它了，所以直接打开。
  await page.goto('/models/video/new/sand_ai');
  const name = page.getByLabel('名称');
  const submit = page.getByRole('button', { name: '保存', exact: true });
  await expect(name).toHaveValue(/^Sand\.ai/);
  await submit.click();
  await expect(page.getByText('还没有填：密钥', { exact: true })).toBeInViewport();
  await expect(keyInput(page)).toBeFocused();
  await name.fill(' ');
  await submit.click();
  await expect(page.getByText('还没有填：名称、密钥', { exact: true })).toBeInViewport();
  await expect(name).toBeFocused();
  await page.goto('/models');

  await openNew(page, 'OpenAI 兼容');
  await expect(name).toHaveValue(/^OpenAI 兼容/);
  await submit.or(page.getByRole('button', { name: /^保存，/ })).click();
  await expect(page.getByText('还没有填：接口地址、密钥', { exact: true })).toBeInViewport();
});

test('新建时，写法特别的地址也能一次建好', async ({ page }) => {
  await signIn(page);
  await openNew(page, 'OpenAI 兼容');
  const name = unique('写法特别');
  await page.getByLabel('名称').fill(name);
  await page
    .getByLabel('接口地址')
    .fill(` ${baseUrlOf('openai').replace('http', 'HTTP').replace('/v1', '/v0/../v1/')} `);
  await keyInput(page).fill(KEY);
  await page.getByRole('button', { name: /^保存，/ }).click();
  await expect(opened(page)).toHaveAccessibleName(name);
  await expect(page.getByLabel('接口地址')).toHaveValue(baseUrlOf('openai'));
});

for (const [what, first, second] of [
  ['太短、没有尾号', 'short-01', 'short-02'],
  ['只差开头、尾号相同', 'k-wrong-same-tail-7777', 'k-right-same-tail-7777'],
] as const) {
  test(`新建没收到回答后换了密钥（${what}），会说明已经建好，不说成存的是后一把`, async ({
    page,
  }) => {
    await signIn(page);
    await openNew(page, 'OpenAI 兼容');
    const name = unique('换密钥');
    await page.getByLabel('名称').fill(name);
    await page.getByLabel('接口地址').fill(baseUrlOf('openai'));
    await keyInput(page).fill(first);
    await loseNextResponse(page, '**/api/providers', 'POST');
    const submit = page.getByRole('button', { name: /^保存，/ });
    await submit.click();
    await expect(page.getByText('请再点一次刚才的按钮，不会重复建')).toBeVisible();
    await keyInput(page).fill(second);
    await submit.click();
    await expect(page.getByText('之前那次其实已经建好了')).toBeVisible();
    // 换回当时那一把，就是同一次。
    await expect(page.getByRole('link', { name: `打开“${name}”` })).toBeVisible();
  });
}

test('读屏软件能听到测试结果：说明始终是同一个元素，只换里面的字', async ({ page }) => {
  await signIn(page);
  await createProvider(page);
  await addModel(page, 'slow-writer');
  const status = opened(page).getByRole('status').first();
  await status.evaluate((element) => element.setAttribute('data-same', 'yes'));
  await testButton(page).click();
  await expect(result(page).locator('[data-same]')).toContainText('正在用 slow-writer 测试');
  await expect(result(page).locator('[data-same]')).toContainText('连接正常');
});

test('测试途中去别的供应商或别的页面再回来，仍然显示正在测试，不会再发一次', async ({ page }) => {
  await signIn(page);
  const first = await createProvider(page);
  await addModel(page, 'very-slow-writer');
  const url = page.url();
  const second = await createProvider(page);
  await addModel(page, 'writer');
  let tests = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/test')) tests += 1;
  });
  await openConnection(page, first);
  await testButton(page).click();
  await expect(opened(page).getByRole('button', { name: '正在测试…' })).toBeDisabled();
  await openConnection(page, second);
  await expect(testButton(page)).toBeDisabled();
  await expect(opened(page)).toContainText('正在测试另一个供应商的模型');
  await page.getByRole('link', { name: '作品', exact: true }).click();
  await expect(heading(page)).toHaveText('作品');
  await page.getByRole('link', { name: '模型', exact: true }).click();
  await openConnection(page, first);
  await expect(page).toHaveURL(url);
  await expect(opened(page).getByRole('button', { name: '正在测试…' })).toBeDisabled();
  await expect(opened(page).getByRole('button', { name: '测试 very-slow-writer' })).toBeDisabled();
  await expect(result(page)).toContainText('连接正常', { timeout: 15_000 });
  await expect(testButton(page)).toBeEnabled();
  expect(tests).toBe(1);
});

test('没有收到测试结果时，说明可能已经花了钱、结果可能已经在下面', async ({ page }) => {
  await signIn(page);
  await createProvider(page);
  await addModel(page, 'writer');
  await page.route('**/api/text-models/*/test', async (route) => {
    await route.fetch();
    await route.fulfill({ status: 504, body: 'Gateway Timeout' });
  });
  await testButton(page).click();
  const problem = opened(page).getByRole('alert');
  await expect(problem).toContainText('可能已经花了一点钱');
  await expect(problem).toContainText('结果也可能已经记在下面');
  await expect(problem).toBeInViewport();
  await expect(result(page)).toContainText('连接正常');
});

test('以前保存的测试结果缺少后来才加的内容时，页面照常打开', async ({ page }) => {
  await signIn(page);
  const name = await createProvider(page);
  await addModel(page, 'writer');
  await testButton(page).click();
  await expect(result(page)).toContainText('连接正常');
  let keep: string[] = [];
  await withSettings(page, (settings) => ({
    ...settings,
    providers: settings.providers.map((provider) => ({
      ...provider,
      models: provider.models.map((model) => ({
        ...model,
        lastTest:
          model.lastTest &&
          Object.fromEntries(Object.entries(model.lastTest).filter(([key]) => keep.includes(key))),
      })),
    })),
  }));
  // 合并 PR #13 之后、有 steps 之前保存的样子，以及什么都缺的样子。
  for (keep of [
    ['ok', 'problem', 'message', 'formatLevel', 'usage', 'durationMs', 'testedAt'],
    ['ok'],
  ]) {
    await page.reload();
    await expect(opened(page)).toHaveAccessibleName(name);
    await expect(result(page).getByRole('listitem')).toHaveText([
      '连上供应商没测到',
      '身份和权限没测到',
      '模型名没测到',
      '按格式回答没测到',
    ]);
  }
});

test('一家供应商显示不出来时，别的还在，也可以重试', async ({ page }) => {
  await signIn(page);
  // 一个模型都没有时，“拆剧本”只有去加模型的链接，没有下拉，所以先在另一家加一个。
  const other = await createProvider(page);
  await addModel(page, 'writer');
  const name = await createProvider(page);
  // 名称不是文字，只有显示这一家时会用到。
  await withSettings(page, (settings) => ({
    ...settings,
    providers: settings.providers.map((provider) =>
      provider.name === name ? { ...provider, name: 0 } : provider,
    ),
  }));
  await page.reload();
  await expect(page.getByRole('heading', { name: '这一页显示不出来' })).toBeVisible();
  await expect(page.getByText('Unexpected Application Error')).toBeHidden();
  await expect(provider(page, name)).toHaveCount(0);
  await expect(provider(page, other)).toBeVisible();
  await expect(provider(page, '模拟模型')).toBeVisible();
  await expect(purpose(page)).toBeVisible();
  // 正在处理的那一个也等它做完，不然会报错。
  await page.unrouteAll({ behavior: 'wait' });
  await page.getByRole('button', { name: '重试' }).click();
  await expect(opened(page)).toHaveAccessibleName(name);
});

test('供应商很多时，打开地址里的那一家，会滚到看得见的地方', async ({ page }) => {
  await signIn(page);
  const name = await createProvider(page);
  await withSettings(page, (settings) => {
    const mine = settings.providers.find((provider) => provider.name === name);
    const others = Array.from({ length: 40 }, (_, index) => ({
      ...mine,
      id: crypto.randomUUID(),
      name: `别的 ${index}`,
    }));
    return { ...settings, providers: [...others, mine] };
  });
  await page.reload();
  await expect(opened(page)).toHaveAccessibleName(name);
  await expect(page.getByRole('button', { name: '更换' })).toBeInViewport();
});

test('浏览器不能遮住普通输入框里的字时，改用密码框', async ({ page }) => {
  await page.addInitScript(() => {
    const supports = CSS.supports.bind(CSS);
    CSS.supports = ((...args: [string, string]) =>
      args[0] === '-webkit-text-security' ? false : supports(...args)) as typeof CSS.supports;
  });
  await signIn(page);
  await openNew(page, 'OpenAI 兼容');
  const input = page.getByLabel('密钥', { exact: true });
  await expect(input).toHaveAttribute('type', 'password');
  await expect(input).toHaveAttribute('autocomplete', 'new-password');
});

test('测试途中不能再点，只发一次；改了还没保存时先提醒保存', async ({ page }) => {
  await signIn(page);
  await createProvider(page);
  await addModel(page, 'slow-writer');
  await expect(page.getByText(/发一到三次很短的请求.*收一点点钱/)).toBeVisible();
  let tests = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/test')) tests += 1;
  });
  await testButton(page).dblclick();
  await expect(opened(page).getByRole('button', { name: '正在测试…' })).toBeDisabled();
  await expect(opened(page).getByRole('button', { name: '测试 slow-writer' })).toBeDisabled();
  await expect(result(page).getByRole('progressbar')).toBeVisible();
  await expect(result(page)).toContainText('连接正常');
  expect(tests).toBe(1);
  await page.getByLabel('名称').fill('改了一半');
  await expect(testButton(page)).toBeDisabled();
  await expect(opened(page).getByRole('button', { name: '测试 slow-writer' })).toBeDisabled();
  await expect(page.getByText('有修改还没保存，先保存再测试')).toBeVisible();
});

test('两个页面同时改同一个供应商：后保存的看得到别人改了什么，不会悄悄覆盖', async ({
  page,
  context,
}) => {
  await stayBehind(page);
  await signIn(page);
  await createProvider(page);
  const other = await context.newPage();
  await other.goto(page.url());
  await other.getByLabel('名称').fill(unique('别人改的'));
  await other.getByRole('button', { name: '更换' }).click();
  await keyInput(other).fill('others-key-3333');
  await save(other);
  await expect(other.locator('.saved-key')).toContainText('尾号 3333');

  await page.getByRole('button', { name: '更换' }).click();
  await keyInput(page).fill('my-own-key-4444');
  await save(page);
  const conflict = page.getByRole('alert');
  await expect(conflict).toContainText('别人刚改过');
  await expect(conflict).toBeInViewport();
  await expect(conflict).toContainText('名称：别人改的');
  await expect(conflict).toContainText('密钥：尾号 3333');
  await conflict.getByRole('button', { name: /^保留我的修改/ }).click();
  // 对方没有改地址，填好的密钥还在。
  await save(page);
  await expect(page.locator('.saved-key')).toContainText('尾号 4444');
  await expect(page.getByLabel('名称')).toHaveValue(/别人改的/);

  // 放弃时，填的密钥也不留着。
  await other.reload();
  await other.getByLabel('名称').fill(unique('又改了'));
  await save(other);
  await expect(other.getByText('已保存', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '更换' }).click();
  await keyInput(page).fill('dropped-key-5555');
  await save(page);
  await page.getByRole('button', { name: /^放弃我的修改/ }).click();
  await expect(page.locator('.saved-key')).toContainText('尾号 4444');
  await expectNoKey(page, 'dropped-key-5555');
});

test('修改模型、停用和恢复；用过的不能删除时说明原因，可以改为停用', async ({ page }) => {
  await signIn(page);
  const name = await createProvider(page);
  await addModel(page, 'draft-1');
  await opened(page).getByRole('button', { name: '修改 draft-1' }).click();
  const form = page.getByRole('form', { name: '修改 draft-1' });
  await form.getByLabel(/^输入单价/).fill('1.234');
  await form.getByRole('button', { name: '保存' }).click();
  await expect(form.getByRole('alert')).toContainText('输入单价请填写金额');
  await form.getByLabel(/^输入单价/).fill('0.25');
  await form.getByLabel('这个模型能看图').check();
  await form.getByRole('button', { name: '关闭' }).click();
  await answer(page, '有未保存的修改', '接着改');
  await form.getByRole('button', { name: '保存' }).click();
  await expect(form.getByText('已保存', { exact: true })).toBeVisible();
  await form.getByRole('button', { name: '关闭' }).click();
  await expect(opened(page).getByRole('button', { name: '修改 draft-1' })).toBeFocused();
  await expect(row(page, 'draft-1')).toContainText('0.25 元');
  await expect(row(page, 'draft-1').getByRole('cell').nth(1)).toHaveText('能');

  await page.getByRole('switch', { name: '启用 draft-1' }).click();
  await expect(page.getByRole('switch', { name: '启用 draft-1' })).not.toBeChecked();
  await expect(opened(page)).toContainText('先加一个模型，才能测试');
  await page.getByRole('switch', { name: '启用 draft-1' }).click();
  await expect(page.getByRole('switch', { name: '启用 draft-1' })).toBeChecked();

  // 引用模型的任务表由别的功能建立，这里只看被拒绝之后怎么说。
  await page.route('**/api/text-models/*', async (route) => {
    if (route.request().method() !== 'DELETE') return route.continue();
    await route.fulfill({
      status: 409,
      json: { error: 'in_use', message: '这个模型已经用过，不能删除，只能停用' },
    });
  });
  await opened(page).getByRole('button', { name: '删除 draft-1' }).click();
  await answer(page, '用过的模型不能删除，只能停用', '删除模型');
  await expect(page.getByRole('alert')).toContainText('以前的记录要靠它说明');
  await expect(page.getByRole('alert')).toBeInViewport();
  await page.getByRole('button', { name: '改为停用' }).click();
  await expect(page.getByRole('switch', { name: '启用 draft-1' })).not.toBeChecked();

  await page.getByRole('switch', { name: `启用 ${name}` }).click();
  await expect(opened(page)).toContainText('已停用');
  await page.getByRole('button', { name: `删除 ${name}` }).click();
  await answer(page, '保存的密钥会一起删除', '删除供应商');
  await expect(page.getByText(/^已删除供应商/)).toBeVisible();
});

/** 换掉读到的设置，用来看不容易做出来的情况。 */
async function withSettings(page: Page, change: (settings: ModelSettings) => object) {
  await page.route('**/api/model-settings', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ json: change(await response.json()) });
  });
}

test('第一次打开、还没有供应商时，引导从哪里开始；没有主密钥时写明怎么办', async ({ page }) => {
  await signIn(page);
  await withSettings(page, (settings) => ({
    ...settings,
    providers: [],
    canSaveKeys: false,
    keyProblem: '服务器还没有配置主密钥',
  }));
  await page.getByRole('link', { name: '模型', exact: true }).click();
  await expect(splitting(page)).toContainText('现在是模拟的，不会真的拆');
  await splitting(page).getByRole('link', { name: '添加语言供应商' }).click();
  for (const type of ['OpenAI 兼容', 'Anthropic Messages', 'Amazon Bedrock']) {
    await expect(page.getByRole('link', { name: type })).toBeVisible();
  }
  await page.getByRole('link', { name: 'OpenAI 兼容' }).click();
  const help = page.getByRole('region', { name: '还不能保存密钥' });
  await expect(help).toContainText('openssl rand -hex 32');
  await expect(help).toContainText('SECRETS_KEY=');
  await expect(help).toContainText('重新启动');
  await expect(page.getByRole('button', { name: /^保存，/ })).toBeDisabled();
  await choose(page.getByLabel('鉴权方式'), '不需要密钥');
  await expect(page.getByRole('button', { name: /^保存，/ })).toBeEnabled();
  await expect(page.getByText('MODEL_ALLOWED_HOSTS')).toBeVisible();
});

test('返回的地址只认自己的页面，不会被链接带到别处；写明回到哪里', async ({ page }) => {
  await signIn(page);
  const back = page.getByRole('link', { name: /^回到/ });
  for (const from of [
    '/works/1/script?next=https://evil.example',
    '/works/1/script?episode=1&next=2',
    '/works/1/script?episode=//evil.example',
    'https://evil.example/',
    '//evil.example/works/1',
    '/models',
    'javascript:1',
  ]) {
    await page.goto(`/models/text?from=${encodeURIComponent(from)}`);
    await expect(provider(page, '模拟模型')).toBeVisible();
    await expect(back).toHaveCount(0);
  }
  const id = crypto.randomUUID();
  for (const [from, text] of [
    [`/works/${id}/script?episode=${id}`, '回到剧本'],
    [`/works/${id}`, '回到作品设置'],
    [`/episodes/${id}`, '回到画布'],
    [`/episodes/${id}/shots`, '回到这一集'],
    [`/shots/${id}`, '回到镜头'],
    [`/looks/${id}`, '回到设定'],
  ] as const) {
    await page.goto(`/models/video?from=${encodeURIComponent(from)}`);
    await expect(back.first()).toHaveText(text);
    await expect(back.first()).toHaveAttribute('href', from);
    // 换一类，还是能回去。
    await tab(page, 'text').click();
    await expect(back.first()).toHaveAttribute('href', from);
  }
});

test('成员看不到“模型”，直接打开地址也不行', async ({ page }) => {
  await signIn(page);
  const username = `m${crypto.randomUUID().slice(0, 8)}`;
  const password = 'correct horse battery staple';
  const response = await page.request.post('/api/members', {
    headers: { origin: new URL(page.url()).origin },
    data: { username, password },
  });
  expect(response.ok()).toBe(true);
  await signInWithPassword(page, username, password);
  await expect(page.getByRole('link', { name: '模型', exact: true })).toBeHidden();
  await page.goto('/models');
  await expect(heading(page)).toHaveText('没有这个页面');
});

test('三类各有自己的地址，用键盘能切换，刷新之后还在；不认识的去第一类', async ({ page }) => {
  await signIn(page);
  await page.goto('/models');
  await expect(page).toHaveURL(/\/models\/text$/);
  await expect(tab(page, 'text')).toHaveAttribute('aria-current', 'page');
  await tab(page, 'text').focus();
  await page.keyboard.press('Tab');
  await expect(tab(page, 'image')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(tab(page, 'video')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/models\/video$/);
  await page.reload();
  await expect(tab(page, 'video')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('region', { name: '视频候选' })).toBeVisible();
  await page.goto('/models/nonsense/new');
  await expect(page).toHaveURL(/\/models\/text$/);
});

test('把美元当成元填时提醒，一点就按美元换算，汇率能改；新加时也能按美元填', async ({ page }) => {
  await signIn(page);
  await createProvider(page);
  const model = 'global.anthropic.claude-opus-5-6';
  await addModel(page, model, ['5', '20']);
  await expect(opened(page)).toContainText('单价可能填成了美元');
  await expect(opened(page)).toContainText('输入 4 美元、输出 20 美元，约 32 元和 160 元');
  await opened(page).getByRole('button', { name: '这是美元，帮我换算' }).click();
  const form = page.getByRole('form', { name: `修改 ${model}` });
  await expect(form.getByLabel('输入单价（美元/百万 token）')).toHaveValue('5');
  await expect(form).toContainText('存成 40 元');
  await expect(form).toContainText('改了只影响以后的花费，已经记下的不会重算');
  await form.getByLabel('输入单价（美元/百万 token）').fill('4');
  await form.getByLabel(/^汇率/).fill('7.1');
  await expect(form).toContainText('存成 28.40 元');
  await form.getByRole('button', { name: '保存' }).click();
  await expect(form.getByText('已保存', { exact: true })).toBeVisible();
  // 存下来的是人民币，再打开也按人民币显示。
  await expect(form.getByLabel('输入单价（元/百万 token）')).toHaveValue('28.40');
  await form.getByRole('button', { name: '关闭' }).click();
  await expect(row(page, model)).toContainText('142 元');
  await expect(opened(page)).not.toContainText('单价可能填成了美元');

  await opened(page).getByRole('button', { name: '添加模型' }).click();
  const adder = page.getByRole('form', { name: '添加模型' });
  await adder.getByLabel('模型名').fill('claude-haiku-4-5');
  await adder.getByLabel(/^输入单价/).fill('1');
  await expect(adder).toContainText('单价可能填成了美元');
  await adder.getByText('美元', { exact: true }).click();
  await expect(adder).not.toContainText('单价可能填成了美元');
  await adder.getByLabel(/^汇率/).fill('八');
  await adder.getByRole('button', { name: '添加', exact: true }).click();
  await expect(adder.getByRole('alert')).toContainText('汇率请填写');
  await adder.getByLabel(/^汇率/).fill('8');
  await adder.getByRole('button', { name: '添加', exact: true }).click();
  await expect(row(page, 'claude-haiku-4-5')).toContainText('8 元');
});

test.describe('按美元换算时又有别的修改，不会算两次，也不会把美元当成元存下', () => {
  const MODEL = 'global.anthropic.claude-opus-5-6';
  const usd = (page: Page) => page.getByLabel('输入单价（美元/百万 token）');
  const save = (page: Page) =>
    page.getByRole('form', { name: `修改 ${MODEL}` }).getByRole('button', { name: '保存' });
  /** 单价填成了 5 和 20 元，已经点了换算，还没有保存。 */
  async function startConverting(page: Page) {
    await signIn(page);
    await createProvider(page);
    await addModel(page, MODEL, ['5', '20']);
    await opened(page).getByRole('button', { name: '这是美元，帮我换算' }).click();
    await expect(usd(page)).toHaveValue('5');
  }
  /** 重新读一遍，看真正存下的。 */
  async function expectStored(page: Page, input: string, output: string) {
    await expect(page.getByText('已保存', { exact: true })).toBeVisible();
    await page.reload();
    await expect(row(page, MODEL).getByRole('cell').nth(2)).toHaveText(input);
    await expect(row(page, MODEL).getByRole('cell').nth(3)).toHaveText(output);
  }

  test('两个窗口都点了换算，后保存的选“保留我的修改”', async ({ page, context }) => {
    await stayBehind(page);
    await startConverting(page);
    const other = await context.newPage();
    await other.goto(page.url());
    await opened(other).getByRole('button', { name: '这是美元，帮我换算' }).click();
    await save(other).click();
    await expect(other.getByText('已保存', { exact: true })).toBeVisible();

    await save(page).click();
    await page.getByRole('button', { name: /^保留我的修改/ }).click();
    await expect(usd(page)).toHaveValue('5');
    await save(page).click();
    await expectStored(page, '40 元', '160 元');
  });

  test('没收到回答，其实已经存上，之后又改了数字', async ({ page }) => {
    await startConverting(page);
    await loseNextResponse(page, '**/api/text-models/*', 'PATCH');
    await save(page).click();
    await expect(page.getByText('不确定有没有保存成功')).toBeInViewport();
    await usd(page).fill('4');
    await save(page).click();
    await expectStored(page, '32 元', '160 元');
  });

  test('保存还没结束，又改了数字', async ({ page }) => {
    await startConverting(page);
    const release = Promise.withResolvers<void>();
    await page.route('**/api/text-models/*', async (route) => {
      if (route.request().method() === 'PATCH') await release.promise;
      await route.continue();
    });
    await save(page).click();
    await expect(page.getByText('正在保存…')).toBeVisible();
    await usd(page).fill('4');
    release.resolve();
    await expect(page.getByText('有未保存的修改')).toBeVisible();
    await expect(usd(page)).toHaveValue('4');
    await save(page).click();
    await expectStored(page, '32 元', '160 元');
  });
});

test('添加时先列出已经有的；地址填得和已有的一样时提醒直接用它', async ({ page }) => {
  await signIn(page);
  const name = await createProvider(page);
  await page.getByRole('link', { name: '添加供应商' }).click();
  const existing = page.getByRole('region', { name: '已经添加过的，直接用，不用再添加' });
  await expect(existing.getByRole('link', { name, exact: true })).toBeVisible();
  // 只列能提供这一类的。
  await expect(page.getByRole('link', { name: 'OpenAI 兼容', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sand.ai（MAGI-2 视频）' })).toHaveCount(0);
  await page.getByRole('link', { name: 'OpenAI 兼容', exact: true }).click();
  await page.getByLabel('接口地址').fill(`${baseUrlOf('openai')}/chat/completions`);
  await expect(page.getByText('已经是这一家了')).toBeVisible();
  await page.getByLabel('接口地址').fill('https://other.example/v1');
  await expect(page.getByText('已经是这一家了')).toHaveCount(0);
});

const MINIMAX: Provider = {
  id: crypto.randomUUID(),
  name: '一家两用',
  protocol: 'minimax',
  auth: 'bearer',
  baseUrl: null,
  region: 'cn',
  key: { last4: '7f3a', usable: true, problem: null },
  disabledAt: null,
  version: 1,
  saveId: crypto.randomUUID(),
  models: [],
};
const imageModel = (id: string, look: number | null): ImageModelOption => ({
  id,
  label: `图片模型 ${id}`,
  free: false,
  protocol: 'minimax',
  region: '国内站',
  cents: { look_image: look, location_image: 18 },
  otherCents: 22,
  priceNote: '按用量收费',
});

test('图片：角色和地点分别选；以前选的不能用了就请重新选；停用之前列出会影响的用途', async ({
  page,
}) => {
  await signIn(page);
  // 角色以前选的是已经去掉的 Bedrock 图片模型。
  const chosen: Partial<Record<Purpose, PurposeSettings['image']>> = {
    look_image: { providerId: crypto.randomUUID(), modelId: 'bedrock:stability' },
  };
  await withSettings(page, (settings) => ({
    ...settings,
    providers: [MINIMAX],
    purposes: [
      ...settings.purposes
        .filter(({ purpose }) => purpose === 'split_script')
        .map((one) => ({ ...one, modelId: null })),
      ...(['look_image', 'location_image'] as const).map((purpose) => ({
        ...{ purpose, modelId: null, image: chosen[purpose] ?? null },
        ...{ version: 1, saveId: crypto.randomUUID() },
      })),
    ],
    imageModels: [imageModel('甲', 18), imageModel('乙', null)],
  }));
  await page.route('**/api/purposes/*', async (route) => {
    const { image } = route.request().postDataJSON();
    const name = new URL(route.request().url()).pathname.split('/').at(-1) as Purpose;
    chosen[name] = image;
    await route.fulfill({ json: {} });
  });
  await page.goto('/models/image');
  const look = page.getByRole('region', { name: '角色定稿图', exact: true });
  const place = page.getByRole('region', { name: '地点定稿图', exact: true });
  await expect(look).toContainText('以前选的图片模型已经不能用了，请重新选一个');
  await expect(look).toContainText('以前出好的图、定稿和花费都还在');
  await expect(place).toContainText('现在是模拟的，不会真的画');
  await look.getByRole('combobox').click();
  // 画不了三视图的不给选。
  await expect(page.getByRole('option')).toHaveCount(3);
  await page.getByRole('option', { name: '一家两用 · 图片模型 甲' }).click();
  await expect(look).toContainText('每张 0.18 元');
  await expect(look).not.toContainText('重新选');
  await choose(place.getByRole('combobox'), '一家两用 · 图片模型 乙');
  await expect(place).toContainText('每张 0.18 元，其他角度 0.22 元');
  expect(chosen).toEqual({
    look_image: { providerId: MINIMAX.id, modelId: '甲' },
    location_image: { providerId: MINIMAX.id, modelId: '乙' },
  });

  const shared = provider(page, '一家两用');
  await expect(shared).toContainText('也用在配音里');
  await expect(shared).toContainText('第一次出图时才知道');
  await shared.getByRole('switch').click();
  await answer(page, '会影响：角色定稿图、地点定稿图', '取消');
  await shared.getByRole('button', { name: '删除 一家两用' }).click();
  await expect(shared.getByRole('alert')).toContainText('正在用它的：角色定稿图、地点定稿图');
  await shared.getByRole('link', { name: '修改连接' }).click();
  await expect(shared).toContainText('这份连接也用在配音里');
  await shared.getByText('国际站', { exact: true }).click();
  await expect(shared).toContainText('会影响：角色定稿图、地点定稿图');
  await shared.locator('label').getByText('国内站', { exact: true }).click();
  await tab(page, 'speech').click();
  await expect(shared).toContainText('也用在图片里');
});

test('整个 studio 默认的视频：新作品照它来，已有的不变；第一次花钱之前照样先问', async ({
  page,
}) => {
  test.slow();
  await signIn(page);
  const old = unique('以前的作品');
  await createWork(page, old);
  await page.goto('/models/video');
  const card = page.getByRole('region', { name: '视频候选' });
  await expect(card).toContainText('现在是模拟的，新作品不会真的生成视频');
  await card.getByRole('link', { name: '添加视频供应商' }).click();
  await page.getByRole('link', { name: 'Sand.ai（MAGI-2 视频）' }).click();
  await keyInput(page).fill(SAND_AI_KEY);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(opened(page)).toHaveAccessibleName('Sand.ai');

  const model = card.getByLabel('新作品用哪个模型');
  await choose(model, 'Sand.ai · MAGI-2');
  await answer(page, '每部作品第一次生成之前，还会再问你一次', '取消');
  await expect(model).toHaveText('模拟 MiniMax H3');
  await choose(model, 'Sand.ai · MAGI-2');
  await answer(page, '它会真的花钱', '默认用 MAGI-2');
  await expect(card).toContainText('可以用');
  await card.getByText('实时', { exact: true }).click();
  await expect(card).toContainText('每秒 0.5 元');
  await expect(card.getByRole('radio', { name: '实时' })).toBeChecked();
  await expect(card).toContainText('已有的作品不跟着改');
  await expect(card.getByRole('link', { name: old })).toHaveAttribute('href', /\/works\/[\w-]+$/);
  await expect(card.getByRole('listitem').filter({ hasText: old })).toContainText(
    '模拟 MiniMax H3',
  );

  // 停用之前列出会影响的，包括默认用它的作品。
  const added = unique('以后的作品');
  await page.getByRole('link', { name: '作品', exact: true }).click();
  await createWork(page, added);
  await page.getByRole('link', { name: '作品设置' }).click();
  await expect(page.getByLabel('默认的视频模型')).toHaveText('MAGI-2');
  await expect(page.getByRole('radio', { name: '实时' })).toBeChecked();
  await page.goto('/models/video');
  await page.getByRole('switch', { name: '启用 Sand.ai' }).click();
  await answer(page, `会影响：新作品默认的视频、“${added}”`, '取消');

  // 默认已经是真实的，也不能因此少问一次。
  const { episodeId } = await openReadyShot(page, { name: unique('要花钱的') });
  await openTab(page, '生成');
  const videos: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/videos'))
      videos.push(request.url());
  });
  await clickPaid(page.getByRole('button', { name: /^花 2\.50 元 生成视频/ }));
  await answer(page, 'MAGI-2 会真的花钱，要用它吗', '取消');
  expect(videos).toEqual([]);

  // 换密钥、删除之前，也写明单独选了它的镜头。
  await page.goto('/models/video');
  await openConnection(page, 'Sand.ai');
  await page.getByRole('button', { name: '更换' }).click();
  await expect(opened(page)).toContainText('会影响：新作品默认的视频');
  await expect(opened(page)).toContainText('单独选了它的镜头也会用新的');
  await page.getByRole('button', { name: '不换了' }).click();
  await page.getByRole('button', { name: '删除 Sand.ai' }).click();
  await answer(page, '单独选了它的镜头也不能再生成', '取消');

  // 停用之后，在别的类里也看得出来；批量里的“去处理”直接到视频，处理好能回来。
  const enabled = page.getByRole('switch', { name: '启用 Sand.ai' });
  await enabled.click();
  await answer(page, '会影响', '停用');
  await expect(card).toContainText('现在不能用');
  await tab(page, 'text').click();
  await expect(tab(page, 'video')).toContainText('有不能用的');
  await page.goto(`/episodes/${episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  await page
    .getByRole('region', { name: '现在不能做的' })
    .getByRole('link', { name: '去处理' })
    .click();
  await expect(tab(page, 'video')).toHaveAttribute('aria-current', 'page');
  await enabled.click();
  await expect(enabled).toBeChecked();
  await expect(tab(page, 'video')).not.toContainText('有不能用的');
  // 分镜页直接打开要处理的镜头，所以回到的也是它。
  await page.getByRole('link', { name: '回到镜头' }).first().click();
  await expect(page).toHaveURL(/\/shots\/[^/]+$/);
  await expect(page.getByRole('navigation', { name: '这一集的镜头' })).toBeVisible();

  await page.goto('/models/video');
  await choose(model, '模拟 MiniMax H3');
  await expect(card).toContainText('现在是模拟的');
});

test('视频模型用不了时，作品设置里的链接直接到视频那一类，还能回来', async ({ page }) => {
  await signIn(page);
  await createWork(page, unique('去设置视频'));
  // 等这一页读完再换掉回答，不然刷新时正在读的那一次会中断。
  await expect(page.getByLabel('默认的视频模型')).toBeVisible();
  await page.route('**/api/video-models', async (route) => {
    const response = await route.fetch();
    const models: VideoModelOption[] = await response.json();
    await route.fulfill({
      json: models.map((model) =>
        model.simulated ? model : { ...model, available: false, problem: '还不能用：没有密钥' },
      ),
    });
  });
  await page.reload();
  const { pathname } = new URL(page.url());
  await page.getByRole('link', { name: '去“模型”页' }).click();
  await expect(page).toHaveURL(/\/models\/video\?from=/);
  await page.getByRole('link', { name: '回到作品设置' }).first().click();
  await expect(page).toHaveURL(new RegExp(`${pathname}$`));
  // 回到作品设置又会读一次，正在读的时候结束测试不算失败。
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
