import type { ModelSettings } from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { DISCONNECTS, FILTERED } from './image-provider.ts';
import { IMAGES, inStudio } from './studios.ts';
import {
  answer,
  approveButton,
  choose,
  createItem,
  createLook,
  dropNextRequest,
  openStep,
  save,
  signIn,
  uploadImage,
} from './support.ts';
import { baseUrlOf, ENGLISH } from './text-providers.ts';

const SLOW = { timeout: 30_000 };
const panel = (page: Page) => page.getByRole('region', { name: '出图', exact: true });
const results = (page: Page) => panel(page).getByRole('list', { name: '出好的图' });
const picture = (page: Page, number: number) =>
  results(page).getByRole('img', { name: `第 ${number} 张` });
const english = (page: Page) =>
  panel(page)
    .getByLabel(/（英文）$/)
    .first();
const slot = (page: Page, name: string) => page.getByRole('img', { name, exact: true });
const srcOf = (page: Page, name: string) => slot(page, name).getAttribute('src');
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });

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
  await expect(panel(page)).toBeVisible();
}

test('模拟的：给造型出三视图，整套放进图位，只换一格，再换回来，然后定稿', async ({ page }) => {
  test.slow();
  await signIn(page);
  await createLook(page, '出图');
  // 没有预算不能出图，写明去哪里设。
  await expect(panel(page)).toContainText('还没有出过图');
  await english(page).fill('young woman, (long black hair:1.4)');
  await expect(button(page, /^出 2 张三视图/)).toBeDisabled();
  await setBudget(page);

  await button(page, '生成正面').click();
  await expect(panel(page)).toBeFocused();
  await expect(panel(page)).toContainText('现在是模拟的，图只用来走通流程');
  await english(page).fill('young woman, (long black hair:1.4)');
  await panel(page).getByRole('radio', { name: '长外套' }).check();
  await expect(panel(page).getByRole('img', { name: '现在的底图' })).toHaveAttribute(
    'src',
    /woman-coat-long/,
  );
  await button(page, '出 2 张三视图，预计 1.12 元（模拟，没有花钱）').click();
  await expect(results(page).getByRole('progressbar')).toHaveCount(2);
  await expect(picture(page, 2)).toBeVisible(SLOW);
  await expect(picture(page, 1)).toBeVisible();
  await expect(picture(page, 1)).toHaveJSProperty('naturalWidth', 1800);

  await button(page, '第 1 张：整套放进图位').click();
  await expect(slot(page, '正面')).toHaveJSProperty('naturalWidth', 474);
  await expect(slot(page, '侧面')).toBeVisible();
  await expect(slot(page, '脸部特写')).toHaveJSProperty('naturalWidth', 774);
  await expect(results(page)).toContainText('正在用');
  const [front, face] = [await srcOf(page, '正面'), await srcOf(page, '脸部特写')];

  // 换下来的还在候选里，所以不用问。
  await choose(button(page, '第 2 张：只换一格'), '只换脸部特写');
  await expect(slot(page, '脸部特写')).not.toHaveAttribute('src', face ?? '');
  await expect(slot(page, '正面')).toHaveAttribute('src', front ?? '');
  await expect(results(page)).toContainText('用在脸部特写');
  await choose(button(page, '第 1 张：只换一格'), '只换脸部特写');
  await expect(slot(page, '脸部特写')).toHaveAttribute('src', face ?? '');

  // 换上自己的图之后，再换掉就找不回来了，先问。
  await uploadImage(page, '更换正面');
  await expect(slot(page, '正面')).not.toHaveAttribute('src', front ?? '');
  await button(page, '第 1 张：整套放进图位').click();
  await answer(page, '换掉现在的正面？', '换掉');
  await expect(slot(page, '正面')).toHaveAttribute('src', front ?? '');
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();

  // 刷新之后，写过的提示词和选过的底图都在。
  await page.reload();
  await expect(english(page)).toHaveValue('young woman, (long black hair:1.4)');
  await expect(panel(page).getByRole('radio', { name: '长外套' })).toBeChecked();
});

test('给地点出全景，再照着它出其他角度；提示词没写好、没发出去都说清楚', async ({ page }) => {
  test.slow();
  await signIn(page);
  await createLook(page, '出地点');
  await openStep(page, '设定');
  await createItem(page, '新建地点', '旧站台', '雨后，只有一盏灯');
  await setBudget(page);

  await english(page).fill('雨后的站台');
  await button(page, /^出 2 张全景/).click();
  await expect(panel(page).getByRole('alert')).toContainText('雨后的站台');
  await expect(panel(page).getByRole('alert')).toBeInViewport();

  await english(page).fill('old platform after rain');
  await panel(page).getByRole('radio', { name: '1 张' }).check();
  await dropNextRequest(page, '**/generated-images');
  await button(page, /^出 1 张全景/).click();
  await expect(panel(page)).toContainText('不确定');
  await expect(button(page, /^出 1 张全景/)).toBeDisabled();
  await button(page, /再(发|试)/)
    .first()
    .click();
  await expect(picture(page, 1)).toBeVisible(SLOW);

  await button(page, '生成其他角度').click();
  await expect(panel(page)).toContainText('先放好全景');
  await expect(button(page, /^出 1 张其他角度/)).toBeDisabled();
  await panel(page).getByRole('radio', { name: '全景' }).check();
  await button(page, '第 1 张：放进图位').click();
  await expect(slot(page, '全景')).toBeVisible();
  await panel(page).getByRole('radio', { name: '其他角度' }).check();
  await button(page, /^出 1 张其他角度/).click();
  await expect(picture(page, 1)).toBeVisible(SLOW);
  await button(page, '第 1 张：放进图位').click();
  await expect(slot(page, '其他角度')).toBeVisible();
});

test('写了一半的提示词，离开前先问；改了描述没保存时不能整理', async ({ page }) => {
  await signIn(page);
  await createLook(page, '离开');
  await english(page).fill('young woman');
  await page.getByRole('link', { name: '← 阿栀' }).click();
  await answer(page, '有未保存的修改', '留在这里');
  await expect(english(page)).toHaveValue('young woman');
  await page.getByRole('link', { name: '← 阿栀' }).click();
  await answer(page, '有未保存的修改', '离开，不保存');
  await expect(page.getByRole('heading', { level: 1, name: '阿栀' })).toBeVisible();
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
      for (const { purpose, version, image, modelId } of purposes) {
        if (purpose === 'split_script' || image || modelId) continue;
        const choice =
          purpose === 'image_prompt'
            ? { modelId: writer.id }
            : { image: { providerId: aws.id, modelId: imageModels[0]?.id } };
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
  async function openLook(page: Page, name: string) {
    await signIn(page);
    await connect(page);
    await createLook(page, name);
    await setBudget(page);
  }

  test('整理成英文，看清花多少钱再出图，换颜色得到新的一张', async ({ page }) => {
    test.slow();
    await openLook(page, '真的出图');
    await panel(page).getByLabel('另外的要求（可以写中文，可不填）').fill('袖子挽起来');
    await expect(panel(page)).toContainText('prompt-writer');
    await button(page, '把描述整理成英文').click();
    await expect(english(page)).toHaveValue(ENGLISH.description, SLOW);
    await expect(panel(page).getByRole('radio', { name: '裙子' })).toBeChecked();

    const pay = button(page, '花 1.12 元 出 2 张三视图');
    await expect(pay).toHaveClass(/paid/);
    await expect(panel(page)).toContainText('这是真实花费');
    await expect(panel(page)).toContainText('2027');
    await pay.click();
    const question = await answer(page, '会真的花钱', '花 1.12 元 出图');
    expect(question).toContain('预算上限是 100.00 元');
    await expect(picture(page, 2)).toBeVisible(SLOW);
    await expect(picture(page, 1)).toBeVisible();

    await button(page, '第 2 张：换颜色').click();
    const recolor = page.getByRole('region', { name: '换颜色' });
    await choose(recolor.getByLabel('给什么换', { exact: true }), '头发');
    await choose(recolor.getByLabel('换成什么颜色', { exact: true }), '深蓝');
    await recolor.getByRole('button', { name: '花 0.56 元 换颜色' }).click();
    await expect(picture(page, 3)).toBeVisible(SLOW);
    await expect(results(page).getByRole('listitem')).toHaveCount(3);
    await results(page).getByText('怎么画的').first().click();
    await expect(results(page)).toContainText('在另一张上换颜色：hair');
    await expect(panel(page)).toContainText('已花 1.');

    // 改了描述，英文就是以前的了。
    await page.getByLabel(/^外观描述/).fill('灰色大衣');
    await expect(button(page, '重新整理成英文')).toBeDisabled();
    await save(page);
    await expect(panel(page)).toContainText('下面的英文还是按以前的写的');
    await expect(button(page, '重新整理成英文')).toBeEnabled();
  });

  test('连接断开后标为状态不明，在这一页就能处理；没有图的写明怎么记账', async ({ page }) => {
    test.slow();
    await openLook(page, '出图失败');
    await panel(page).getByRole('radio', { name: '1 张' }).check();
    await english(page).fill(`young woman, ${DISCONNECTS}`);
    await button(page, /^花 0\.56 元 出 1 张/).click();
    await answer(page, '会真的花钱', '花 0.56 元 出图');
    await expect(panel(page)).toContainText('状态不明', SLOW);
    await expect(
      panel(page)
        .getByRole('button', { name: /扣了|已经扣|没有扣/ })
        .first(),
    ).toBeVisible();

    await english(page).fill(`young woman, ${FILTERED}`);
    await button(page, /^花 0\.56 元 出 1 张/).click();
    await expect(panel(page)).toContainText('先按扣费记账', SLOW);
  });

  for (const color of THEMES) {
    test(`无障碍检查：${color === 'dark' ? '深色' : '浅色'}`, async ({ page }) => {
      test.slow();
      const check = checkAccessibility(color);
      await page.addInitScript((value) => localStorage.setItem('theme', value), color);
      await openLook(page, `检查出图${color}`);
      await check(page, '还没有出过图');
      await english(page).fill('young woman');
      await button(page, /^花 1\.12 元 出 2 张/).click();
      await answer(page, '会真的花钱', '花 1.12 元 出图');
      await expect(results(page).getByRole('progressbar').first()).toBeVisible();
      await check(page, '正在出图');
      await expect(picture(page, 1)).toBeVisible(SLOW);
      await button(page, '第 1 张：整套放进图位').click();
      await expect(slot(page, '正面')).toBeVisible();
      await button(page, '第 2 张：换颜色').click();
      await results(page).getByText('怎么画的').first().click();
      await check(page, '有候选，正在换颜色');
      await button(page, '第 2 张：只换一格').click();
      await expect(page.getByRole('menuitem').first()).toBeVisible();
      await check(page, '只换一格', { popup: true });
    });
  }
});
