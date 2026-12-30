import type { ModelSettings } from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { BUSY, DISCONNECTS, FILTERED, THROTTLED } from './image-provider.ts';
import { IMAGES, inStudio, PICKING } from './studios.ts';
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
import { BLOCKED, baseUrlOf, REFUSED } from './text-providers.ts';

const SLOW = { timeout: 30_000 };
const bar = (page: Page) => page.getByRole('region', { name: '出图', exact: true });
const results = (page: Page) => page.getByRole('region', { name: '出好的图' });
const thumb = (page: Page, number: number) =>
  results(page).getByRole('button', { name: new RegExp(`^第 ${number} [套张]`) });
const slot = (page: Page, name: string) => page.getByRole('img', { name, exact: true });
const srcOf = (page: Page, name: string) => slot(page, name).getAttribute('src');
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });
const prompt = (page: Page) => page.getByRole('group').filter({ hasText: /^提示词/ });
const english = (page: Page) => prompt(page).getByLabel(/^(长什么样|是什么地方)/);
/** 打开“提示词”，自己写英文。 */
async function writeEnglish(page: Page, text: string) {
  if (!(await english(page).isVisible())) await prompt(page).getByText('提示词').first().click();
  await english(page).fill(text);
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
  // 大约一半能直接用，所以默认多出几套来挑。
  await expect(button(page, '出 3 套，预计 1.68 元（模拟，没有花钱）')).toBeEnabled();
  await bar(page).getByRole('radio', { name: '2 套' }).check();
  await button(page, '出 2 套，预计 1.12 元（模拟，没有花钱）').click();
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

test('给地点出全景，再照着它出其他角度；自己写的英文没写好、没发出去都说清楚', async ({ page }) => {
  test.slow();
  await signIn(page);
  await createLook(page, '出地点');
  await openStep(page, '设定');
  await createItem(page, '新建地点', '旧站台', '雨后，只有一盏灯');
  await setBudget(page);

  await writeEnglish(page, '雨后的站台');
  await expect(bar(page)).toContainText('用的是你改过的英文提示词');
  await button(page, /^出 3 张/).click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('雨后的站台');
  await expect(page.getByRole('main').getByRole('alert')).toBeInViewport();

  await writeEnglish(page, 'old platform after rain');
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

test('手工改过的英文：离开前先问，改回自动的也先问', async ({ page }) => {
  await signIn(page);
  await createLook(page, '离开');
  // 排得太靠后、图片模型看不到的，写在旁边，不拦。
  await writeEnglish(page, `young woman, ${'very '.repeat(70)}long hair, white shoes`);
  await expect(prompt(page)).toContainText('图片模型可能看不到：');
  await expect(prompt(page).getByRole('status').first()).toContainText('white shoes');
  await writeEnglish(page, 'young woman');
  await expect(prompt(page)).not.toContainText('图片模型可能看不到：');
  await page.getByRole('link', { name: '← 阿栀' }).click();
  await answer(page, '有未保存的修改', '留在这里');
  await button(page, '改回自动的').click();
  await answer(page, '不用你改过的英文了？', '取消');
  await expect(english(page)).toHaveValue('young woman');
  await button(page, '改回自动的').click();
  await answer(page, '不用你改过的英文了？', '改回自动的');
  await expect(english(page)).toHaveValue('');
  await page.getByRole('link', { name: '← 阿栀' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '阿栀' })).toBeVisible();
});

test.describe('从还没有选图片模型开始', () => {
  test.use(inStudio(PICKING));

  test('去模型页加好 Bedrock、选给角色和地点，回到造型页出图、换颜色、定稿；语言模型也能从这里去选', async ({
    page,
  }) => {
    test.slow();
    await signIn(page);
    await createLook(page, '从头选');
    await setBudget(page);
    const look = page.url();
    await expect(bar(page)).toContainText('现在是模拟的');
    await page.getByRole('link', { name: '去选真实的图片模型' }).click();
    await expect(page).toHaveURL(/\/models\/image\?from=\/looks\//);
    const card = page.getByRole('region', { name: '角色定稿图' });
    await expect(card).toContainText('现在是模拟的，不会真的画');
    await card.getByRole('link', { name: '添加图片供应商' }).click();
    const bedrock = page.getByRole('link', { name: /Amazon Bedrock/ });
    await bedrock.click();
    await page.getByLabel('名称').fill('我的 AWS');
    await page.getByLabel('区域').fill('us-east-1');
    await button(page, /^保存/).click();
    await choose(card.getByRole('combobox'), '我的 AWS · Stability 图片服务');
    await expect(card).toContainText('每张 0.56 元');
    await expect(card).toContainText('2027-05-09');
    const place = page.getByRole('region', { name: '地点定稿图' });
    await choose(place.getByRole('combobox'), '我的 AWS · Stability 图片服务');
    await expect(place).toContainText('每张 0.56 元');
    const next = page.getByRole('region', { name: '下一步' });
    await next.getByRole('link', { name: '回到设定' }).click();
    await expect(page).toHaveURL(look);

    // 图片能用了，还没有语言模型：能去选一个，也能自己写英文。
    await expect(button(page, /^花 1\.68 元 出 3 套$/)).toBeDisabled();
    await bar(page).getByRole('radio', { name: '2 套' }).check();
    await expect(bar(page)).toContainText('还没有选语言模型');
    await expect(page.getByRole('link', { name: '或者去选一个' })).toHaveAttribute(
      'href',
      /^\/models\/text\?from=\/looks\//,
    );
    await writeEnglish(page, 'young woman, (long black hair:1.4)');
    await clickPaid(button(page, '花 1.12 元 出 2 套'));
    await answer(page, '会真的花钱', '花 1.12 元 出图');
    await expect(thumb(page, 2)).toBeVisible(SLOW);
    await results(page).getByText('怎么画的').click();
    await expect(results(page)).toContainText('Stability 图片服务（Control Structure）');
    await button(page, '换颜色').click();
    const recolor = page.getByRole('region', { name: '换颜色' });
    await choose(recolor.getByLabel('给什么换', { exact: true }), '头发');
    await choose(recolor.getByLabel('换成什么颜色', { exact: true }), '酒红');
    await clickPaid(recolor.getByRole('button', { name: '花 0.56 元 换颜色' }));
    await expect(thumb(page, 3)).toBeVisible(SLOW);
    await button(page, '放进图位').click();
    await expect(slot(page, '脸部特写')).toBeVisible();
    await approveButton(page).click();
    await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();

    await openStep(page, '设定');
    await createItem(page, '新建地点', '旧站台', '雨后');
    await expect(bar(page)).toContainText('真实花费');
  });
});

test.describe('用真实的模型', () => {
  test.use(inStudio(IMAGES));

  /** 只有第一条测试真的设置，其余的用设好的。同时设置时，晚的会发现已经有了。 */
  async function connect(page: Page) {
    const headers = { origin: new URL(page.url()).origin };
    const send = async (method: 'post' | 'patch', url: string, data: object) => {
      const response = await page.request[method](url, { headers, data });
      // 两条测试同时设置同一个用途时，晚的那条会得到 409，下面再读一次就好。
      expect([200, 201, 409], await response.text()).toContain(response.status());
      return response.json();
    };
    const read = async (): Promise<ModelSettings> =>
      (await page.request.get('/api/model-settings')).json();
    const create = (url: string, data: object) =>
      send('post', url, { requestId: crypto.randomUUID(), ...data });
    const name = crypto.randomUUID().slice(0, 8);
    const aws = await create('/api/providers', {
      name: `AWS ${name}`,
      protocol: 'bedrock',
      auth: 'aws',
      region: 'us-east-1',
    });
    const text = await create('/api/providers', {
      name: `文字 ${name}`,
      protocol: 'openai',
      baseUrl: baseUrlOf('openai'),
      auth: 'none',
    });
    const writer = await create(`/api/providers/${text.id}/models`, {
      name: 'prompt-writer',
      inputPerMillionCents: 10_000,
      outputPerMillionCents: 30_000,
    });
    await expect(async () => {
      const { purposes, imageModels } = await read();
      const drawer = imageModels.find(({ protocol }) => protocol === 'bedrock');
      for (const { purpose, version, image, modelId } of purposes) {
        if (purpose === 'split_script' || image || modelId) continue;
        const choice =
          purpose === 'image_prompt'
            ? { modelId: writer.id }
            : { image: { providerId: aws.id, modelId: drawer?.id } };
        await send('patch', `/api/purposes/${purpose}`, {
          ...{ version, saveId: crypto.randomUUID() },
          ...choice,
        });
      }
      expect((await read()).purposes.filter(({ image, modelId }) => image || modelId)).toHaveLength(
        3,
      );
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

  test('点一次就整理好英文再出图，一次确认；用中文说想改哪里，再出；换颜色', async ({ page }) => {
    test.slow();
    await openLook(page, '真的出图');
    await expect(bar(page)).toContainText('先整理成英文，约');
    await expect(bar(page)).toContainText('出图 1.12 元。真实花费');
    await expect(bar(page)).toContainText('2027-05-09 停用');
    await expect(button(page, PAY)).toHaveClass(/paid/);
    const question = await pay(page, '会真的花钱');
    expect(question).toContain('预算上限是 100.00 元');
    expect(question).toContain('其中整理提示词约');
    await expect(bar(page).getByRole('status').filter({ hasText: '正在出 2 套' })).toBeVisible();
    await expect(thumb(page, 2)).toBeVisible(SLOW);
    // 底图换成了整理时选的，英文收着，不用看。
    await expect(bar(page)).toContainText(/裙子，长发自动选的底图/);
    await expect(english(page)).toBeHidden();
    await expect(bar(page)).toContainText('没有写哪里人，按东亚人画');
    // 已经整理好，再出就不用再付整理的钱。
    await expect(button(page, '花 1.12 元 出 2 套')).toBeEnabled();

    await results(page).getByLabel('想改这一套的哪里，用中文写').fill('大衣再长一点');
    await clickPaid(button(page, /照着改，出 2 套$/));
    await expect(thumb(page, 4)).toBeVisible(SLOW);
    await results(page).getByText('怎么画的').click();
    await expect(results(page)).toContainText('大衣再长一点');

    // 说过的要求不会自己跟到下一次，写在按钮旁边，要带上得自己点，随时能去掉。
    await expect(bar(page)).toContainText('按描述画，不带你上次说的“大衣再长一点”');
    await button(page, '带上它').click();
    await expect(bar(page)).toContainText('这次带着你说过的“大衣再长一点”');
    await expect(button(page, '花 1.12 元 出 2 套')).toBeEnabled();
    const sent = page.waitForRequest('**/generated-images');
    await clickPaid(button(page, '花 1.12 元 出 2 套'));
    expect((await sent).postDataJSON().carry).toMatch(/^[\da-f-]{36}$/);
    await expect(thumb(page, 6)).toBeVisible(SLOW);
    await button(page, '去掉，只按描述画').click();
    await expect(bar(page)).toContainText('按描述画，不带');

    await button(page, '换颜色').click();
    const recolor = page.getByRole('region', { name: '换颜色' });
    await choose(recolor.getByLabel('给什么换', { exact: true }), '头发');
    await choose(recolor.getByLabel('换成什么颜色', { exact: true }), '深蓝');
    await clickPaid(recolor.getByRole('button', { name: '花 0.56 元 换颜色' }));
    await expect(thumb(page, 7)).toBeVisible(SLOW);

    // 描述没有保存时不能出图；改了之后会先重新整理。
    await page.getByLabel(/^外观描述/).fill('灰色大衣');
    await expect(bar(page)).toContainText('描述有没保存的修改');
    await expect(button(page, PAY)).toBeDisabled();
    await save(page);
    await expect(bar(page)).toContainText('先整理成英文，约');
    await expect(button(page, PAY)).toBeEnabled();
  });

  test('只用键盘付款，焦点还在按钮上；整理好了但没有出成图，写明整理花了多少', async ({ page }) => {
    test.slow();
    await openLook(page, '键盘付款', `白衬衫，${BLOCKED}`);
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
    await expect(alert).toContainText('先按扣费记账', SLOW);
    await expect(alert).toContainText(/先整理英文记下花费 [\d.]+ 元/);
    await expect(button(page, PAY)).toBeFocused();
  });

  test('付款之后再点一次，先问，写明还有几套没有出来；不同意就不再花钱', async ({ page }) => {
    // 假的供应商很快就画好，推送一来就都有结果了，来不及再点。
    await stayBehind(page);
    test.slow();
    await openLook(page, '再点一次');
    await writeEnglish(page, 'young woman');
    await pay(page, '会真的花钱');
    await expect(bar(page).getByRole('progressbar')).toBeInViewport();
    let submitted = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/generated-images'))
        submitted += 1;
    });
    await clickPaid(button(page, PAY));
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('还要再花 1.12 元 出图吗？');
    await expect(dialog).toContainText('上次的 2 套三视图还没有出来');
    await dialog.getByRole('button', { name: '取消' }).click();
    expect(submitted).toBe(0);
    await expect(thumb(page, 2)).toBeVisible(SLOW);
    await expect(thumb(page, 3)).toHaveCount(0);
    // 都有结果之后，就不用再问。
    await clickPaid(button(page, PAY));
    await expect(thumb(page, 4)).toBeVisible(SLOW);
  });

  test('价格不是在这里改出来的，先停住，按新的价格点过才能付；自己提交和保存带来的变化不用再点', async ({
    page,
  }) => {
    await stayBehind(page);
    test.slow();
    await openLook(page, '价格变了');
    await pay(page, '会真的花钱');
    await expect(thumb(page, 2)).toBeVisible(SLOW);
    const held = page.getByRole('button', { name: '按现在的价格' });
    await expect(button(page, '花 1.12 元 出 2 套')).toBeEnabled();
    await expect(held).toHaveCount(0);
    // 自己在这里保存描述，要重新整理，价格变高也不用再点。
    await page.getByLabel(/^外观描述/).fill('灰色大衣');
    await save(page);
    await expect(bar(page)).toContainText('先整理成英文，约');
    await expect(button(page, PAY)).toBeEnabled();
    await expect(held).toHaveCount(0);
    await clickPaid(button(page, PAY));
    await expect(thumb(page, 4)).toBeVisible(SLOW);
    await expect(button(page, '花 1.12 元 出 2 套')).toBeEnabled();

    // 别的窗口改了描述，这里还是旧的价格。
    const url = `/api${new URL(page.url()).pathname}`;
    const { version } = await (await page.request.get(url)).json();
    const changed = await page.request.patch(url, {
      headers: { origin: new URL(page.url()).origin },
      data: { version, saveId: crypto.randomUUID(), description: '红色围巾' },
    });
    expect(changed.ok()).toBe(true);
    await clickPaid(button(page, '花 1.12 元 出 2 套'));
    await expect(page.getByRole('main').getByRole('alert').first()).toContainText('刚刚变了');
    await expect(bar(page)).toContainText('刚才是');
    await expect(button(page, PAY)).toBeDisabled();
    await expect(thumb(page, 5)).toHaveCount(0);
    await held.click();
    await clickPaid(button(page, PAY));
    await expect(thumb(page, 6)).toBeVisible(SLOW);

    // 写好了要求，又出来新的一套：照着改的换成了新的，也先停住。自己换着看的不用再点。
    const revise = button(page, /照着改，出 1 套$/);
    await bar(page).getByRole('radio', { name: '1 套' }).check();
    await results(page).getByLabel('想改这一套的哪里，用中文写').fill('头发短一点');
    await expect(revise).toBeEnabled();
    await clickPaid(button(page, PAY));
    await expect(thumb(page, 7)).toBeVisible(SLOW);
    await expect(results(page)).toContainText('要做的内容刚刚变了');
    await expect(revise).toBeDisabled();
    await held.click();
    await expect(revise).toBeEnabled();
    await thumb(page, 1).click();
    await expect(revise).toBeEnabled();
    await expect(held).toHaveCount(0);
  });

  test('没有整理好时停在那里说明，不出图；断开的标为状态不明，再付款先问；没有图的写明怎么记账', async ({
    page,
  }) => {
    test.slow();
    await openLook(page, '出图失败', REFUSED);
    await bar(page).getByRole('radio', { name: '1 套' }).check();
    await pay(page, '会真的花钱');
    const main = page.getByRole('main');
    await expect(main.getByRole('alert')).toContainText('所以没有出图', SLOW);
    await expect(main.getByRole('alert')).toContainText('像刘某某');
    await expect(main.getByRole('alert')).toContainText('出图没有花钱');
    await expect(main.getByRole('alert')).toBeInViewport();
    // 价格和提交时一样，不用再点一次。
    await expect(page.getByRole('button', { name: '按现在的价格' })).toHaveCount(0);

    await writeEnglish(page, `young woman, ${DISCONNECTS}`);
    await clickPaid(button(page, PAY));
    await expect(main).toContainText('状态不明', SLOW);
    await writeEnglish(page, `young woman, ${FILTERED}`);
    expect(await pay(page, '还要再花', '仍然花')).toContain('不知道出成没有');
    await expect(main).toContainText('先按扣费记账', SLOW);

    // 供应商限流时会自动再试，写明为什么一直在排队。
    await writeEnglish(page, `young woman, ${THROTTLED}`);
    await pay(page, '还要再花', '仍然花');
    await expect(bar(page).getByRole('status').last()).toContainText('供应商限流', SLOW);
    await expect(thumb(page, 1)).toBeVisible(SLOW);
  });

  test('供应商太忙：自动试几次就停下，写明可能扣了费；能再花钱试一次，也能不出了', async ({
    page,
  }) => {
    test.slow();
    const LONG = { timeout: 60_000 };
    await openLook(page, '太忙');
    await bar(page).getByRole('radio', { name: '1 套' }).check();
    await writeEnglish(page, `young woman, ${BUSY}`);
    await pay(page, '会真的花钱');
    const status = bar(page).getByRole('status').last();
    await expect(status).toContainText('过一会儿自动再试', SLOW);
    const box = page.getByRole('region', { name: '供应商太忙，等你决定' });
    await expect(box).toContainText('占用预算 1.68 元', LONG);
    const main = page.getByRole('main');
    await expect(main).toContainText(
      '供应商太忙，试了 3 次都没有收，没有出图。可能没有扣费，也可能有。',
    );
    await clickPaid(box.getByRole('button', { name: '花 0.56 元 再试一次' }));
    await answer(page, '再花 0.56 元 试一次？', '取消');
    await box.getByRole('button', { name: '不出了' }).click();
    await answer(page, '不出这一张了？', '不出了，记 1.68 元');
    await expect(box).toHaveCount(0);
    await expect(main.getByRole('alert')).toContainText('不再试了');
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
