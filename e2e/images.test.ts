import { imageConsoleOf } from '@green-fruit/models';
import type { ImageGeneration, ModelSettings } from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { makeImage } from '../test/support/images.ts';
import { OLD_BILL, OLD_LABELS } from '../test/support/old-bedrock.ts';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { DISCONNECTS, FILTERED, THROTTLED } from './image-cases.ts';
import { IMAGES, inStudio, SPEECH_KEY } from './studios.ts';
import {
  answer,
  approveButton,
  choose,
  clickPaid,
  comeBack,
  createItem,
  createLook,
  dropNextRequest,
  fillBudget,
  openStep,
  save,
  signIn,
  stayBehind,
  uploadImage,
} from './support.ts';

const SLOW = { timeout: 30_000 };
const bar = (page: Page) => page.getByRole('region', { name: '出图', exact: true });
const results = (page: Page) => page.getByRole('region', { name: '出好的图' });
const thumb = (page: Page, number: number) =>
  results(page).getByRole('button', { name: new RegExp(`^第 ${number} [套张]`) });
const slot = (page: Page, name: string) => page.getByRole('img', { name, exact: true });
const srcOf = (page: Page, name: string) => slot(page, name).getAttribute('src');
const button = (page: Page, name: string | RegExp, exact = false) =>
  page.getByRole('button', { name, exact });
const prompt = (page: Page) => page.getByRole('group').filter({ hasText: /^提示词/ });
const written = (page: Page) => prompt(page).getByLabel(/^(长什么样|是什么地方)/);
/** 打开“提示词”，自己改。 */
async function writePrompt(page: Page, text: string) {
  if (!(await written(page).isVisible())) await prompt(page).getByText('提示词').first().click();
  await written(page).fill(text);
}

/** 用接口设好预算，再重新打开现在这一页。 */
async function setBudget(page: Page, cents = 10_000) {
  const { origin, pathname } = new URL(page.url());
  const headers = { origin };
  const { work } = await (await page.request.get(`/api${pathname}`)).json();
  const { version } = await (await page.request.get(`/api/works/${work.id}`)).json();
  const response = await page.request.patch(`/api/works/${work.id}`, {
    headers,
    data: { version, saveId: crypto.randomUUID(), budgetLimitCents: cents },
  });
  expect(response.ok(), await response.text()).toBe(true);
  await page.reload();
  await expect(bar(page)).toBeVisible();
}

test('模拟的：点一次就出三视图，整套放进图位，只换一格，再换回来，然后定稿', async ({ page }) => {
  test.slow();
  await signIn(page);
  await createLook(page, '出图');
  // 三张是一起出的，所以图位上没有分开的“生成”。没有预算不能出图，写明去哪里设。
  await expect(page.getByRole('heading', { name: '生成三张图' })).toBeVisible();
  await expect(button(page, /^生成/)).toHaveCount(0);
  await expect(button(page, /^出 3 套/)).toBeDisabled();
  await expect(bar(page)).toContainText('还没有设置预算上限');
  await fillBudget(bar(page), '100');
  await expect(button(page, /^出 3 套/)).toBeEnabled();

  await expect(bar(page)).toContainText('现在是模拟的，图只用来走通流程');
  // 按钮上的字最长的时候，也不会撑到卡片外面。
  expect(await bar(page).evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
  await button(page, '换一个底图').click();
  await page.getByRole('radio', { name: '长外套' }).check();
  await page.keyboard.press('Escape');
  await expect(bar(page).getByRole('img', { name: '现在的底图' })).toHaveAttribute(
    'src',
    /woman-coat-long/,
  );
  // 选了马上存下，还没有出图也在，agent 出图也用它。连着换几下，最后那一下算数。
  await button(page, '换一个底图').click();
  for (const name of ['裙子', '上衣和长裤', '长外套']) {
    await page.getByRole('radio', { name }).check();
  }
  await page.keyboard.press('Escape');
  await expect(button(page, /^出 3 套/)).toBeEnabled();
  await page.reload();
  await expect(bar(page)).toContainText(/长外套，长发你选的底图/);
  // 大约一半能直接用，所以默认多出几套来挑。
  await expect(button(page, '出 3 套，预计 0.66 元（模拟，没有花钱）')).toBeEnabled();
  await bar(page).getByRole('radio', { name: '2 套' }).check();
  await button(page, '出 2 套，预计 0.44 元（模拟，没有花钱）').click();
  // 进度就在按钮旁边。
  await expect(bar(page).getByRole('status').filter({ hasText: '正在出 2 套' })).toBeVisible();
  await expect(bar(page).getByRole('progressbar')).toBeInViewport();
  await expect(thumb(page, 2)).toBeVisible(SLOW);
  await expect(bar(page).getByRole('progressbar')).toHaveCount(0);
  await thumb(page, 1).click();
  await expect(slot(page, '第 1 套的大图')).toHaveJSProperty('naturalWidth', 1800);

  await button(page, '放进图位').click();
  await expect(slot(page, '正面')).toHaveJSProperty('naturalWidth', 474);
  await expect(slot(page, '侧面')).toBeVisible();
  await expect(slot(page, '脸部特写')).toHaveJSProperty('naturalWidth', 774);
  await expect(results(page)).toContainText('正在用');
  const [front, face] = [await srcOf(page, '正面'), await srcOf(page, '脸部特写')];

  // 换下来的还在候选里，所以不用问。
  await thumb(page, 2).click();
  await choose(button(page, '只换一格'), '只换脸部特写');
  await expect(slot(page, '脸部特写')).not.toHaveAttribute('src', face ?? '');
  await expect(slot(page, '正面')).toHaveAttribute('src', front ?? '');
  await expect(results(page)).toContainText('用在脸部特写');
  await thumb(page, 1).click();
  await choose(button(page, '只换一格'), '只换脸部特写');
  await expect(slot(page, '脸部特写')).toHaveAttribute('src', face ?? '');

  // 换上自己的图之后，再换掉就找不回来了，先问。用键盘，焦点还在原处。
  await uploadImage(page, '更换正面');
  await expect(slot(page, '正面')).not.toHaveAttribute('src', front ?? '');
  // 图先换上，按钮要等候选也重新读完才能点。还不能点时焦点移不过去，回车会按到原来那一个。
  await expect(button(page, '放进图位')).toBeEnabled();
  await button(page, '放进图位').focus();
  await page.keyboard.press('Enter');
  await answer(page, '换掉现在的正面？', '换掉');
  await expect(slot(page, '正面')).toHaveAttribute('src', front ?? '');
  await expect(button(page, '放进图位')).toBeFocused();
  // 整个页面不会跟着滚，下面不露出空白。
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();

  // 刷新之后，自己选过的底图还在。
  await page.reload();
  await expect(bar(page)).toContainText(/长外套，长发你选的底图/);
});

test('给地点出全景，再照着它出其他角度；自己写的提示词不能用、没发出去都说清楚', async ({
  page,
}) => {
  test.slow();
  await signIn(page);
  await createLook(page, '出地点');
  await openStep(page, '设定');
  await createItem(page, '新建地点', '旧站台', '雨后，只有一盏灯');
  await setBudget(page);

  await writePrompt(page, '站着一个长得像某某明星的人');
  await expect(bar(page)).toContainText('用的是你改过的提示词');
  await button(page, /^出 3 张/).click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('某某明星');
  await expect(page.getByRole('main').getByRole('alert')).toBeInViewport();

  await writePrompt(page, '雨后的旧站台');
  await bar(page).getByRole('radio', { name: '1 张' }).check();
  await dropNextRequest(page, '**/generated-images');
  await button(page, /^出 1 张/).click();
  await expect(page.getByText('不确定').first()).toBeInViewport();
  await expect(button(page, /^出 1 张/)).toBeDisabled();
  await clickPaid(button(page, /^再试上次那一份/));
  await expect(thumb(page, 1)).toBeVisible(SLOW);

  await bar(page).getByRole('radio', { name: '其他角度' }).check();
  await expect(bar(page)).toContainText('先放好全景');
  await expect(button(page, /^出 1 张/)).toBeDisabled();
  await bar(page).getByRole('radio', { name: '全景' }).check();
  await button(page, '放进图位').click();
  await expect(slot(page, '全景')).toBeVisible();
  await bar(page).getByRole('radio', { name: '其他角度' }).check();
  await button(page, /^出 1 张/).click();
  await expect(thumb(page, 1)).toBeVisible(SLOW);
  await button(page, '放进图位').click();
  await expect(slot(page, '其他角度')).toBeVisible();
});

test('手工改过的提示词：离开前先问，改回自动的也先问', async ({ page }) => {
  await signIn(page);
  await createLook(page, '离开');
  await writePrompt(page, '二十岁的女生');
  await page.getByRole('link', { name: '← 阿栀' }).click();
  await answer(page, '有未保存的修改', '留在这里');
  await button(page, '改回自动的').click();
  await answer(page, '不用你改过的提示词了？', '取消');
  await expect(written(page)).toHaveValue('二十岁的女生');
  await button(page, '改回自动的').click();
  await answer(page, '不用你改过的提示词了？', '改回自动的');
  await expect(written(page)).toHaveValue(/造型：白衬衫，袖口挽起/);
  await page.getByRole('link', { name: '← 阿栀' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '阿栀' })).toBeVisible();
});

test('以前用 Bedrock 的：要重新选模型时不写价格；没结清的图能直接去看账单', async ({ page }) => {
  await signIn(page);
  await createLook(page, '以前的图');
  await setBudget(page);
  await bar(page).getByRole('radio', { name: '2 套' }).check();
  await button(page, /^出 2 套/).click();
  await expect(thumb(page, 2)).toBeVisible(SLOW);
  // 那个图片模型已经没有了，照它留下的样子换掉回答：一张太忙停下，一张状态不明，名称是两种写法各一个。去哪里看账单照接口的
  // 算法来，不直接写成对的。
  const labels = [OLD_LABELS[0], OLD_LABELS[3]];
  await page.route('**/image-generation', async (route) => {
    const state: ImageGeneration = await (await route.fetch()).json();
    const problem = '以前选的图片模型已经不能用了，请在“模型”页重新选';
    const old = { status: 'unknown', simulated: false, costState: 'reserved' };
    const nameOf = (index: number) => labels[index % 2] as string;
    await route.fulfill({
      json: {
        ...state,
        model: { ...state.model, missing: true },
        targets: state.targets.map((target) => ({ ...target, problem })),
        jobs: state.jobs.map((job, index) => ({
          ...{ ...job, ...old, isBusy: index === 0 },
          costCents: index === 0 ? 168 : 56,
          modelLabel: nameOf(index),
          consoleUrl: imageConsoleOf(nameOf(index)),
        })),
      },
    });
  });
  await page.reload();
  await expect(button(page, '出 3 套', true)).toBeDisabled();
  await expect(bar(page)).toContainText('请在“模型”页重新选');
  await expect(bar(page)).not.toContainText('模拟');
  for (const name of ['供应商太忙，等你决定', '处理状态不明']) {
    const link = page.getByRole('region', { name }).getByRole('link', { name: /看账单$/ });
    await expect(link).toHaveAttribute('href', OLD_BILL);
  }
  await expect(page.getByRole('region', { name: '供应商太忙，等你决定' })).toContainText('1.68 元');
});

/** 像在别的窗口一样，用接口给同一个角色定稿另一个造型。 */
async function approveOther(page: Page, characterId: string) {
  const headers = { origin: new URL(page.url()).origin };
  const post = async (url: string, data: object | Buffer, more = {}) => {
    const response = await page.request.post(url, { headers: { ...headers, ...more }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  let look = await post(`/api/characters/${characterId}/looks`, {
    ...{ requestId: crypto.randomUUID(), name: '冬装', description: '灰色大衣' },
  });
  for (const purpose of ['front', 'side', 'face']) {
    const query = new URLSearchParams({ requestId: crypto.randomUUID(), purpose });
    look = await post(`/api/looks/${look.id}/images?${query}`, await makeImage(), {
      'content-type': 'application/octet-stream',
    });
  }
  await post(`/api/looks/${look.id}/approvals`, {
    version: look.version,
    characterVersion: look.character.version,
    imageIds: look.images.map(({ id }: { id: string }) => id),
  });
}

test.describe('用真实的模型', () => {
  test.use(inStudio(IMAGES));

  /** 只有第一条测试真的设置，其余的用设好的。同时设置时，晚的会发现已经有了。 */
  async function connect(page: Page) {
    const headers = { origin: new URL(page.url()).origin };
    const send = (method: 'post' | 'patch', url: string, data: object) =>
      page.request[method](url, { headers, data });
    const read = async (): Promise<ModelSettings> =>
      (await page.request.get('/api/model-settings')).json();
    await expect(async () => {
      await send('post', '/api/providers', {
        ...{ requestId: crypto.randomUUID(), name: 'MiniMax', protocol: 'minimax' },
        ...{ auth: 'bearer', region: 'cn', key: SPEECH_KEY },
      });
      const { purposes, imageModels, providers } = await read();
      const providerId = providers.find(({ protocol }) => protocol === 'minimax')?.id;
      for (const { purpose, version, image } of purposes) {
        if (purpose === 'split_script' || image) continue;
        await send('patch', `/api/purposes/${purpose}`, {
          ...{ version, saveId: crypto.randomUUID() },
          image: { providerId, modelId: imageModels[0]?.id },
        });
      }
      expect((await read()).purposes.filter(({ image }) => image)).toHaveLength(2);
    }).toPass();
  }
  async function openLook(page: Page, name: string, description = '白衬衫，袖口挽起') {
    await signIn(page);
    await connect(page);
    await createLook(page, name);
    if (description !== '白衬衫，袖口挽起') {
      await page.getByLabel(/^外观描述/).fill(description);
      await save(page);
      await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
    }
    await setBudget(page);
    await bar(page).getByRole('radio', { name: '2 套' }).check();
  }

  const PAY = /^花 [\d.]+ 元 出 \d 套$/;
  /** 点付款，确认框里写明按钮上的那一笔。 */
  async function pay(page: Page, question: string, word = '花') {
    const label = (await button(page, PAY).innerText()).match(/[\d.]+ 元/)?.[0];
    await clickPaid(button(page, PAY));
    return answer(page, question, `${word} ${label} 出图`);
  }

  test('描述写了还没保存：说先保存，不说先写', async ({ page }) => {
    await openLook(page, '还没保存');
    await openStep(page, '设定');
    await createItem(page, '新建地点', '空地方', '');
    await expect(bar(page)).toContainText('先写描述');
    await page.getByLabel(/^描述/).fill('雨后的站台');
    await expect(bar(page)).toContainText('描述有没保存的修改，请先在右边保存');
    await expect(bar(page)).not.toContainText('先写描述');
    const pay3 = button(page, '花 0.60 元 出 3 张');
    await expect(pay3).toBeDisabled();
    await save(page);
    await expect(pay3).toBeEnabled();
  });

  test('预算在别的窗口设好了，切回来就能出图，不用再填', async ({ page }) => {
    await signIn(page);
    await createLook(page, '别处设预算');
    const pay = bar(page).getByRole('button', { name: /出 \d 套/ });
    await expect(bar(page).getByRole('region', { name: '设置预算上限' })).toBeVisible();
    await expect(pay).toBeDisabled();
    const id = new URL(page.url()).pathname;
    const { work } = await (await page.request.get(`/api${id}`)).json();
    const { version } = await (await page.request.get(`/api/works/${work.id}`)).json();
    await page.request.patch(`/api/works/${work.id}`, {
      headers: { origin: new URL(page.url()).origin },
      data: { version, saveId: crypto.randomUUID(), budgetLimitCents: 10_000 },
    });
    await comeBack(page);
    await expect(bar(page).getByRole('region', { name: '设置预算上限' })).toHaveCount(0);
    await expect(pay).toBeEnabled();
  });

  test('只用键盘付款，焦点还在按钮上；审核没有通过，写明没有扣费', async ({ page }) => {
    test.slow();
    await openLook(page, '键盘付款', `白衬衫，${FILTERED}`);
    await button(page, PAY).focus();
    // 刚出现的付费按钮，过一会儿才能点。
    await expect(button(page, PAY)).toBeEnabled();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('会真的花钱');
    const agree = dialog.getByRole('button', { name: /出图$/ });
    await agree.focus();
    await expect(agree).toBeEnabled();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(button(page, PAY)).toBeFocused();
    const alert = page.getByRole('main').getByRole('alert');
    await expect(alert).toContainText('内容审核不通过', SLOW);
    await expect(alert).toContainText('没有扣费');
    await expect(button(page, PAY)).toBeFocused();
  });

  test('换颜色的时候别的图刚好出好、报价作废：在按钮旁边说明，再点一次就行', async ({ page }) => {
    await stayBehind(page);
    test.slow();
    await openLook(page, '换颜色碰上出图');
    await pay(page, '会真的花钱');
    await expect(thumb(page, 2)).toBeVisible(SLOW);
    await button(page, '换颜色').click();
    const recolor = page.getByRole('region', { name: '换颜色' });
    await choose(recolor.getByLabel('给什么换', { exact: true }), '头发');
    await choose(recolor.getByLabel('换成什么颜色', { exact: true }), '深蓝');
    // 收起之后，还看着刚才那一套，不跳到最新的。
    await thumb(page, 1).click();
    await expect(recolor).toContainText('请选择');
    await recolor.getByRole('button', { name: '收起' }).press('Enter');
    await expect(recolor).toHaveCount(0);
    await expect(button(page, '换颜色')).toBeFocused();
    await expect(thumb(page, 1)).toHaveAttribute('aria-pressed', 'true');
    await thumb(page, 2).click();
    await button(page, '换颜色').click();
    await choose(recolor.getByLabel('给什么换', { exact: true }), '头发');
    await choose(recolor.getByLabel('换成什么颜色', { exact: true }), '深蓝');
    // 点下去、还没有送到的时候，别处又出了一套。
    await page.route(
      '**/recolored-images',
      async (route) => {
        const url = new URL(page.url()).pathname;
        const { targets }: ImageGeneration = await (
          await page.request.get(`/api${url}/image-generation`)
        ).json();
        const made = await page.request.post(`/api${url}/generated-images`, {
          headers: { origin: new URL(page.url()).origin },
          data: {
            ...{ requestId: crypto.randomUUID(), fingerprint: targets[0]?.fingerprint },
            ...{ target: 'sheet', manual: null, revise: null, count: 1 },
          },
        });
        expect(made.status(), await made.text()).toBe(201);
        await route.continue();
      },
      { times: 1 },
    );
    const pay2 = recolor.getByRole('button', { name: '花 0.25 元 换颜色' });
    await clickPaid(pay2);
    const alert = recolor.getByRole('alert');
    await expect(alert).toContainText('变了');
    await expect(alert).toBeInViewport();
    // 别的那套出好了，要换的还是原来那一套，选好的和说明都还在。
    await expect(thumb(page, 3)).toBeVisible(SLOW);
    await expect(thumb(page, 2)).toHaveAttribute('aria-pressed', 'true');
    await expect(alert).toContainText('变了');
    await expect(recolor).toContainText('深蓝');
    await clickPaid(pay2);
    // 交上去就收起来，出好之后看的是新的那一套。
    await expect(recolor).toHaveCount(0);
    await expect(thumb(page, 4)).toHaveAttribute('aria-pressed', 'true', SLOW);
  });

  test('付款之后再点一次，先问，写明还有几套没有出来；不同意就不再花钱', async ({ page }) => {
    // 假的供应商很快就画好，推送一来就都有结果了，来不及再点。
    await stayBehind(page);
    test.slow();
    await openLook(page, '再点一次');
    await pay(page, '会真的花钱');
    await expect(bar(page).getByRole('progressbar')).toBeInViewport();
    await expect(bar(page)).toContainText('一般半分钟，忙的时候要几分钟');
    let submitted = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/generated-images'))
        submitted += 1;
    });
    await clickPaid(button(page, PAY));
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('还要再花 0.44 元 出图吗？');
    await expect(dialog).toContainText('上次的 2 套三视图还没有出来');
    await dialog.getByRole('button', { name: '取消' }).click();
    expect(submitted).toBe(0);
    await expect(thumb(page, 2)).toBeVisible(SLOW);
    await expect(thumb(page, 3)).toHaveCount(0);
    // 都有结果之后，就不用再问。
    await clickPaid(button(page, PAY));
    await expect(thumb(page, 4)).toBeVisible(SLOW);
  });

  test('不是在这里改出来的，先停住或者先说明；自己提交和保存带来的变化不用再点', async ({
    page,
  }) => {
    await stayBehind(page);
    test.slow();
    await openLook(page, '价格变了');
    await pay(page, '会真的花钱');
    await expect(thumb(page, 2)).toBeVisible(SLOW);
    const held = page.getByRole('button', { name: '按现在的价格' });
    await expect(button(page, '花 0.44 元 出 2 套')).toBeEnabled();
    await expect(held).toHaveCount(0);

    // 别的窗口改了描述，这里还是旧的：不照旧的出。
    const url = `/api${new URL(page.url()).pathname}`;
    const headers = { origin: new URL(page.url()).origin };
    const { version, character } = await (await page.request.get(url)).json();
    const changed = await page.request.patch(url, {
      headers,
      data: { version, saveId: crypto.randomUUID(), description: '红色围巾' },
    });
    expect(changed.ok()).toBe(true);
    await clickPaid(button(page, '花 0.44 元 出 2 套'));
    await expect(page.getByRole('main').getByRole('alert').first()).toContainText('刚刚变了');
    await expect(thumb(page, 3)).toHaveCount(0);

    // 别的窗口给这个人定稿了另一个造型，会带上那两张，贵了：先停住。
    await approveOther(page, character.id);
    await comeBack(page);
    await expect(button(page, '花 0.64 元 出 2 套')).toBeDisabled();
    await expect(bar(page)).toContainText('刚才是');
    await held.click();
    await clickPaid(button(page, '花 0.64 元 出 2 套'));
    await expect(thumb(page, 4)).toBeVisible(SLOW);

    // 写好了要求，又出来新的一套：照着改的换成了新的，也先停住。自己换着看的不用再点。
    const revise = button(page, /照着改，出 1 套$/);
    await bar(page).getByRole('radio', { name: '1 套' }).check();
    await results(page).getByLabel('想改这一套的哪里，用中文写').fill('头发短一点');
    await expect(revise).toBeEnabled();
    await clickPaid(button(page, PAY));
    await expect(thumb(page, 5)).toBeVisible(SLOW);
    await expect(results(page)).toContainText('要做的内容刚刚变了');
    await expect(revise).toBeDisabled();
    await held.click();
    await expect(revise).toBeEnabled();
    await thumb(page, 1).click();
    await expect(revise).toBeEnabled();
    await expect(held).toHaveCount(0);
  });

  test('断开的标为状态不明，再付款先问；没有通过审核的写明没有扣费；限流时自动再试', async ({
    page,
  }) => {
    test.slow();
    await openLook(page, '出图失败');
    await bar(page).getByRole('radio', { name: '1 套' }).check();
    const main = page.getByRole('main');
    await writePrompt(page, `二十岁的女生，${DISCONNECTS}`);
    await pay(page, '会真的花钱');
    await expect(main).toContainText('状态不明', SLOW);
    await writePrompt(page, `二十岁的女生，${FILTERED}`);
    expect(await pay(page, '还要再花', '仍然花')).toContain('不知道出成没有');
    await expect(main.getByRole('alert').first()).toContainText('内容审核不通过', SLOW);

    // 供应商限流时会自动再试，写明为什么一直在排队。
    await writePrompt(page, `二十岁的女生，${THROTTLED}`);
    await pay(page, '还要再花', '仍然花');
    await expect(bar(page).getByRole('status').last()).toContainText('限制了频率', SLOW);
    await expect(thumb(page, 1)).toBeVisible(SLOW);
  });

  for (const color of THEMES) {
    test(`无障碍检查：${color === 'dark' ? '深色' : '浅色'}`, async ({ page }) => {
      test.slow();
      const check = checkAccessibility(color);
      await page.addInitScript((value) => localStorage.setItem('theme', value), color);
      await openLook(page, `检查出图${color}`);
      await check(page, '还没有出过图');
      await button(page, '换一个底图').click();
      await expect(page.getByRole('radio', { name: '长外套' })).toBeVisible();
      await check(page, '换底图', { popup: true });
      await page.keyboard.press('Escape');
      await pay(page, '会真的花钱');
      await expect(bar(page).getByRole('progressbar')).toBeVisible();
      await check(page, '正在出图');
      await expect(thumb(page, 2)).toBeVisible(SLOW);
      await button(page, '放进图位').click();
      await expect(slot(page, '正面')).toBeVisible();
      await button(page, '换颜色').click();
      await results(page).getByText('怎么画的').click();
      await prompt(page).getByText('提示词').first().click();
      await check(page, '有候选，正在换颜色，打开了提示词');
      await button(page, '只换一格').click();
      await expect(page.getByRole('menuitem').first()).toBeVisible();
      await check(page, '只换一格', { popup: true });
    });
  }
});
