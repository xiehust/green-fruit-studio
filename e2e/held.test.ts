/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { SAND_AI_KEY, setStep } from './sand-ai.ts';
import { inStudio, SPLITTING } from './studios.ts';
import { loseNextResponse, openReadyShot, openTab, signIn } from './support.ts';

/**
 * 余额不足停下的真实视频。停下会让同一个供应商的其余任务都等着，所以不用主要的那一套，也不同时跑。
 */
test.describe.configure({ mode: 'serial' });
test.use(inStudio(SPLITTING));
const SLOW = { timeout: 45_000 };
const held = (page: Page) => page.getByRole('region', { name: '余额不足停下的' });
const asking = (page: Page) => held(page).getByRole('region', { name: '要你确认' });
const waiting = (page: Page) => held(page).getByRole('region', { name: '充值后自动接着交' });
const CONFIRM = '**/held-jobs/confirm';

/** 三个镜头用 MAGI-2 实时提交，都因为余额不足停下。然后改了第一个镜头的动作。 */
async function holdThree(page: Page, action: string) {
  await setStep(action, 'poor');
  await signIn(page);
  const headers = { origin: SPLITTING.url };
  const { providers } = await (await page.request.get('/api/model-settings')).json();
  if (!providers.some((one: { protocol: string }) => one.protocol === 'sand_ai')) {
    const data = { name: 'Sand.ai', protocol: 'sand_ai', auth: 'bearer', key: SAND_AI_KEY };
    const added = await page.request.post('/api/providers', {
      headers,
      data: { requestId: crypto.randomUUID(), ...data },
    });
    expect(added.ok(), await added.text()).toBe(true);
  }
  const story = await openReadyShot(page, { name: `余额不足 ${action}`, action });
  await story.addShot({ action: `${action}，转身` });
  await story.addShot({ action: `${action}，回头` });
  const scope = { kind: 'scene', id: story.sceneId };
  const options = { scope, videoModel: 'magi-2', mode: 'realtime' };
  const { fingerprint } = await story.send('post', '/api/batches/quote', options);
  const batch = { ...options, requestId: crypto.randomUUID(), fingerprint };
  await story.send('post', '/api/batches', batch);
  await page.goto(`/works/${story.workId}/jobs`);
  await expect(waiting(page).getByRole('listitem')).toHaveCount(3, SLOW);
  const shot = await (await page.request.get(`/api/shots/${story.shotId}`)).json();
  await story.send('patch', `/api/shots/${story.shotId}`, {
    version: shot.version,
    saveId: crypto.randomUUID(),
    action: `${action}，后来又改了`,
  });
  return story;
}

test('内容变了的写明多少钱，确认一次才交；没有变的充值后自动交，也能一次取消', async ({ page }) => {
  test.slow();
  const action = '余额用完之后';
  const story = await holdThree(page, action);
  await page.reload();
  await expect(held(page)).toContainText('没有花钱，但占用着预算');
  await expect(asking(page).getByRole('listitem')).toHaveText([/镜头 1.*内容和提交时不一样了/]);
  await expect(asking(page)).toContainText('接着交的仍是提交时的内容');
  await expect(waiting(page).getByRole('listitem')).toHaveCount(2);
  const go = asking(page).getByRole('button', { name: '花 2.50 元，接着交 1 个' });
  await expect(go).toHaveClass(/paid/);
  // 不在“等你处理”里再列一遍。
  await expect(page.getByRole('region', { name: '等你处理' })).toHaveCount(0);

  // 从镜头和报价框都能过来，直接停在这一块。
  await page.goto(`/episodes/${story.episodeId}/shots`);
  await page.getByRole('button', { name: '补齐整集' }).click();
  await page.getByRole('dialog').getByRole('link', { name: '看停下的几个' }).click();
  await expect(asking(page)).toBeInViewport();

  await setStep(action, 'finished');
  await loseNextResponse(page, CONFIRM, 'POST');
  await go.click();
  await expect(held(page).getByRole('alert')).toContainText('不确定有没有接着交');
  await expect(asking(page)).toHaveCount(0);
  await waiting(page).getByRole('button', { name: '取消这 2 个' }).click();
  await expect(held(page)).toHaveCount(0);
  const records = page.getByRole('region', { name: '全部记录' });
  await expect(records.getByText('已取消')).toHaveCount(2);
  await expect(records.getByText('花费 2.50 元')).toBeVisible(SLOW);
});

test('要确认的自己出现、自己变多时，付费按钮先停住，点“按现在的价格”才能付', async ({ page }) => {
  test.slow();
  const action = '余额不够，又变多了';
  const story = await holdThree(page, action);
  let confirmations = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/held-jobs/confirm')) confirmations++;
  });
  const pay = asking(page).getByRole('button', { name: /^花 .*接着交/ });
  const accept = asking(page).getByRole('button', { name: '按现在的价格' });

  // 页面开着，等它自己刷新。要确认的出现之前，那里是别的内容。
  await expect(pay).toHaveText('花 2.50 元，接着交 1 个', SLOW);
  await expect(asking(page)).toContainText('刚才是 没有要你确认的；现在是 接着交 1 个，2.50 元');
  await expect(pay).toBeDisabled();
  await accept.click();
  // 刚刚能点的时候，双击也不算。
  const box = await pay.boundingBox();
  if (!box) throw new Error('看不见付费按钮');
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(pay).toBeDisabled();
  await expect(pay).toBeEnabled();
  expect(confirmations).toBe(0);

  const { scenes } = await (await page.request.get(`/api/episodes/${story.episodeId}`)).json();
  const second = await (await page.request.get(`/api/shots/${scenes[0].shots[1].id}`)).json();
  await story.send('patch', `/api/shots/${second.id}`, {
    version: second.version,
    saveId: crypto.randomUUID(),
    action: `${action}，第二个也改了`,
  });
  await pay.hover();
  await expect(pay).toHaveText('花 5.00 元，接着交 2 个', SLOW);
  await expect(asking(page)).toContainText(
    '刚才是 接着交 1 个，2.50 元；现在是 接着交 2 个，5.00 元',
  );
  await expect(pay).toBeDisabled();
  await accept.click();
  await expect(pay).toBeEnabled();
  expect(confirmations).toBe(0);
  await pay.click();
  await expect(held(page)).toContainText('充值后自动接着交');
  await expect(asking(page)).toHaveCount(0);
  expect(confirmations).toBe(1);
  // 余额还是不够，不留给别的测试。
  await waiting(page)
    .getByRole('button', { name: /^取消这 / })
    .click();
});

for (const color of THEMES) {
  test(`停下的一块在${color === 'dark' ? '深色' : '浅色'}里通过无障碍检查，只用键盘也能全部取消`, async ({
    page,
  }) => {
    test.slow();
    await page.addInitScript((theme) => localStorage.setItem('theme', theme), color);
    const story = await holdThree(page, `余额不够 ${color}`);
    await page.goto(`/works/${story.workId}/jobs#held`);
    await expect(asking(page)).toBeVisible();
    await checkAccessibility(color)(page, '余额不足停下的');
    await page.goto(`/shots/${story.shotId}`);
    await openTab(page, '记录');
    await page.getByRole('link', { name: '去确认，或者取消' }).click(SLOW);
    await expect(asking(page)).toBeInViewport();
    await asking(page).getByRole('button', { name: '都不要了，取消 1 个' }).focus();
    await page.keyboard.press('Enter');
    await expect(asking(page)).toHaveCount(0);
    await waiting(page).getByRole('button', { name: '取消这 2 个' }).focus();
    await page.keyboard.press('Enter');
    await expect(held(page)).toHaveCount(0);
  });
}
