/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { SAND_AI_KEY, setStep } from './sand-ai.ts';
import { inStudio, SPLITTING } from './studios.ts';
import {
  answer,
  clickPaid,
  comeBack,
  fromShotMenu,
  loseNextResponse,
  openReadyShot,
  openTab,
  signIn,
} from './support.ts';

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
  const second = await story.addShot({ action: `${action}，转身` });
  const third = await story.addShot({ action: `${action}，回头` });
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
  // 都停着时隔很久才刷新一次，不等它。
  await page.reload();
  return { ...story, second, third };
}

test('内容变了的写明多少钱，确认一次才交；没有变的充值后自动交，也能一次取消', async ({ page }) => {
  test.slow();
  const action = '余额用完之后';
  const story = await holdThree(page, action);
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
  await clickPaid(go);
  await expect(held(page).getByRole('alert')).toContainText('不确定有没有接着交');
  await expect(asking(page)).toHaveCount(0);
  await waiting(page).getByRole('button', { name: '取消这 2 个' }).click();
  await expect(held(page)).toHaveCount(0);
  const records = page.getByRole('region', { name: '全部记录' });
  await expect(records.getByText('已取消')).toHaveCount(2);
  await expect(records.getByText('花费 2.50 元')).toBeVisible(SLOW);
});

test('别的窗口已经确认、交上去之后再点取消：写明没有取消到、花多少钱，不会什么都不说就消失', async ({
  page,
  context,
}) => {
  test.slow();
  const action = '钱不够，两个窗口';
  const story = await holdThree(page, action);
  await page.goto(`/works/${story.workId}/jobs#held`);
  const drop = asking(page).getByRole('button', { name: '都不要了，取消 1 个' });
  await expect(drop).toBeVisible();
  // 这个窗口不再刷新，还是刚才的样子。
  await page.route('**/api/works/*/jobs', (route) => route.abort());
  const other = await context.newPage();
  await other.goto(`/works/${story.workId}/jobs#held`);
  await setStep(action, 'finished');
  await clickPaid(asking(other).getByRole('button', { name: /^花 2\.50 元/ }));
  await expect(
    other.getByRole('region', { name: '全部记录' }).getByText('花费 2.50 元'),
  ).toBeVisible(SLOW);
  await page.unroute('**/api/works/*/jobs');
  await drop.click();
  const outcome = page.getByRole('status').filter({ hasText: '一个都没有取消到' });
  await expect(outcome).toContainText('1 个已经交上去了，取消不了，花费照算，一共 2.50 元');
  await expect(outcome).toBeInViewport();
  await waiting(page).getByRole('button', { name: '取消这 2 个' }).click();
  // 那一块没有了，说明还在。
  await expect(held(page)).toHaveCount(0);
  await expect(page.getByText('取消了 2 个，预算已经释放。')).toBeInViewport();
});

test('停着的时候，镜头页不说正在生成，合成一段也写明怎么办，都能直接过去；镜头删掉的只能取消', async ({
  page,
}) => {
  test.slow();
  const story = await holdThree(page, '钱不够，镜头页');
  await page.goto(`/shots/${story.shotId}`);
  const candidates = page.getByRole('region', { name: '候选', exact: true });
  await expect(candidates).toContainText('有 1 个视频停着，还没有交给供应商，等是等不到的');
  await expect(page.getByText('正在生成')).toHaveCount(0);
  await expect(page.getByRole('progressbar')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: '这一集的镜头' })).toContainText(
    '停着，有任务等你处理',
  );
  await page.getByRole('button', { name: '和后面的镜头 2 合成一段' }).click();
  const dialog = page.getByRole('dialog', { name: '镜头 1、2 合成一段' });
  await expect(dialog).toContainText('先取消它，或者充值、确认之后等它做好，再改');
  await dialog.getByRole('link', { name: '去处理停下的视频' }).first().click();
  await expect(asking(page)).toBeInViewport();

  await page.goto(`/shots/${story.shotId}`);
  await candidates.getByRole('link', { name: '去处理停下的视频' }).click();
  await expect(asking(page)).toBeInViewport();

  // 写着“有任务等你处理”的地方，都直接到停下的这一块，不用先打开镜头。
  await page.goto(`/shots/${story.shotId}`);
  const list = page.getByRole('navigation', { name: '这一集的镜头' });
  await list.getByRole('link', { name: /^去处理\s*镜头 2 的任务$/ }).click();
  await expect(asking(page)).toBeInViewport();
  await page.goto(`/episodes/${story.episodeId}`);
  await page.getByRole('link', { name: /^去处理\s*镜头 1 的任务$/ }).click();
  await expect(asking(page)).toBeInViewport();
  await page.goto(`/episodes/${story.episodeId}`);
  await page.getByRole('button', { name: /个镜头有任务等你处理/ }).click();
  await expect(asking(page)).toBeInViewport();

  await page.goto(`/shots/${story.shotId}`);
  await page.request.delete(`/api/shots/${story.shotId}`, {
    headers: { origin: SPLITTING.url },
  });
  await page.goto(`/works/${story.workId}/jobs#held`);
  const deleted = held(page).getByRole('region', { name: '镜头已经删掉' });
  await expect(deleted.getByRole('listitem')).toHaveText([/镜头 1（已删除）/]);
  await expect(asking(page)).toHaveCount(0);
  await expect(held(page).getByRole('button', { name: /^花/ })).toHaveCount(0);
  await deleted.getByRole('button', { name: '取消镜头已经删掉的 1 个' }).click();
  await expect(deleted).toHaveCount(0);
  await expect(waiting(page).getByRole('listitem')).toHaveCount(2);
  await waiting(page).getByRole('button', { name: '取消这 2 个' }).click();
  await expect(held(page)).toHaveCount(0);
});

test('又有一个变了，金额自己变：付费按钮先停住，鼠标不动点下去不会交；看过再点才交', async ({
  page,
}) => {
  test.slow();
  const action = '钱不够，金额自己变';
  const story = await holdThree(page, action);
  const pay = asking(page).getByRole('button', { name: /^花/ });
  await expect(pay).toHaveText('花 2.50 元，接着交 1 个');
  await expect(pay).toBeEnabled();
  let confirmed = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/held-jobs/confirm')) confirmed += 1;
  });
  const change = async ({ id }: { id: string }) => {
    const { version } = await (await page.request.get(`/api/shots/${id}`)).json();
    const saveId = crypto.randomUUID();
    await story.send('patch', `/api/shots/${id}`, { version, saveId, action: '也改了' });
    await comeBack(page);
  };
  await change(story.second);
  await expect(pay).toHaveText('花 5.00 元，接着交 2 个');
  await expect(pay).toBeDisabled();
  await expect(asking(page)).toContainText('刚才是 1 个，2.50 元；现在是 2 个，5.00 元');
  await pay.click({ force: true });
  const accept = asking(page).getByRole('button', { name: '按现在的价格' });
  await accept.click();
  // 刚刚能点的时候，双击也不算。
  const box = await pay.boundingBox();
  if (!box) throw new Error('看不见付费按钮');
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(pay).toBeDisabled();
  await expect(pay).toBeEnabled();
  expect(confirmed).toBe(0);

  // 都取消之后又冒出来的，也先停住。
  await asking(page).getByRole('button', { name: '都不要了，取消 2 个' }).click();
  await expect(asking(page)).toHaveCount(0);
  await expect(accept).toHaveCount(0);
  await change(story.third);
  await expect(pay).toHaveText('花 2.50 元，接着交 1 个');
  await expect(pay).toBeDisabled();
  await setStep(action, 'finished');
  await accept.click();
  await clickPaid(pay);
  await expect(held(page)).toHaveCount(0);
  expect(confirmed).toBe(1);
  await expect(
    page.getByRole('region', { name: '全部记录' }).getByText('花费 2.50 元'),
  ).toBeVisible(SLOW);
});

test('页面开着、原来一个都没有停下：付费按钮第一次冒出来就停住，点过“按现在的价格”才能付', async ({
  page,
}) => {
  test.slow();
  const action = '钱不够，突然冒出来';
  const story = await holdThree(page, action);
  let isHidden = true;
  await page.route('**/api/works/*/jobs', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (isHidden) body.held = null;
    await route.fulfill({ response, json: body });
  });
  let confirmed = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/held-jobs/confirm')) confirmed += 1;
  });
  await page.reload();
  await expect(page.getByRole('region', { name: '全部记录' })).toBeVisible();
  await expect(held(page)).toHaveCount(0);
  isHidden = false;
  await comeBack(page);
  const pay = asking(page).getByRole('button', { name: /^花/ });
  await expect(pay).toHaveText('花 2.50 元，接着交 1 个');
  await expect(pay).toBeDisabled();
  await expect(asking(page)).toContainText('刚才是 没有要确认的；现在是 1 个，2.50 元');
  await pay.click({ force: true });
  await asking(page).getByRole('button', { name: '按现在的价格' }).click();
  await expect(pay).toBeEnabled();
  expect(confirmed).toBe(0);
  await asking(page).getByRole('button', { name: '都不要了，取消 1 个' }).click();
  await waiting(page).getByRole('button', { name: '取消这 2 个' }).click();
  await expect(held(page)).toHaveCount(0);

  // 合着的一段停着时删其中一个镜头：不让删，写明原因，能直接过去。
  const segments = [story.second.segment.id, story.third.segment.id];
  const groups = [[story.second.id, story.third.id]];
  await story.send('post', '/api/segments/regroup', { segments, groups });
  const options = {
    scope: { kind: 'scene', id: story.sceneId },
    ...{ videoModel: 'magi-2', mode: 'realtime' },
  };
  const { fingerprint } = await story.send('post', '/api/batches/quote', options);
  const requestId = crypto.randomUUID();
  await story.send('post', '/api/batches', { ...options, requestId, fingerprint });
  await page.reload();
  await expect(waiting(page).getByRole('listitem')).toHaveCount(2, SLOW);
  await page.goto(`/episodes/${story.episodeId}/shots`);
  await fromShotMenu(page, 2, '删除');
  await answer(page, '删除镜头 2？', '删除');
  const refused = page.getByRole('alert').filter({ hasText: '余额不足停着' });
  await expect(refused).toBeInViewport();
  await refused.getByRole('link', { name: '去处理停下的视频' }).click();
  await expect(waiting(page)).toBeInViewport();
  await waiting(page).getByRole('button', { name: '取消这 2 个' }).click();
  await expect(held(page)).toHaveCount(0);
  // 生成记录还在定时刷新，结束时正好读到一半的不算失败。
  await page.unrouteAll({ behavior: 'ignoreErrors' });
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
