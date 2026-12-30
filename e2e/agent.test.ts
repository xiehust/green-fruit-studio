/// <reference lib="dom" />
import { type Browser, expect, type Page, test } from '@playwright/test';
import { AgentDoor } from '../apps/cli/src/agent-door.ts';
import { readResult } from '../test/support/agent-result.ts';
import { correctAnswer, MARKED_SCRIPTS } from '../test/support/marked-scripts.ts';
import { checkAccessibility, THEMES, theme } from './accessibility.ts';
import { SAND_AI_KEY, setStep } from './sand-ai.ts';
import { AGENT, AGENT_SOCKET, inStudio } from './studios.ts';
import { clickPaid, loseNextResponse, openReadyShot, savePreviz, signIn } from './support.ts';

test.use({ ...inStudio(AGENT), viewport: { width: 1680, height: 1000 } });
// 让它停下，对整套 studio 都有效，所以一条一条来。
test.describe.configure({ mode: 'serial' });

/** 像 Claude Code 一样连上来，走真的 socket。 */
function connect(name = 'claude-code') {
  const door = new AgentDoor(AGENT_SOCKET);
  return {
    // biome-ignore lint/suspicious/noExplicitAny: 每个工具回答的内容不同。
    use: async (tool: string, input: object = {}): Promise<any> => {
      const said = readResult(await door.call({ name, version: '1.0.0' }, tool, input));
      expect([said.isError, said.text]).toEqual([false, expect.anything()]);
      return said.data;
    },
    refused: async (tool: string, input: object = {}) => {
      const said = readResult(await door.call({ name, version: '1.0.0' }, tool, input));
      expect(said.isError).toBe(true);
      return said.text;
    },
    leave: () => door.close(),
  };
}
const newWork = async (agent: ReturnType<typeof connect>, name: string): Promise<string> =>
  (await agent.use('save_work', { name, aspectRatio: '9:16', styleType: 'anime' })).workId;

const panel = (page: Page) => page.getByRole('complementary', { name: 'agent 在做什么' });
const item = (page: Page, text: string) =>
  panel(page).getByRole('listitem').filter({ hasText: text });
/** 一两秒内要看得到。 */
const SOON = { timeout: 5000 };

test('没有设置语言模型、也没有连过 agent：剧本页和模型页写明可以让它拆，看得到怎样接上', async ({
  page,
}) => {
  await signIn(page);
  const send = async (url: string, data: object) => {
    const headers = { origin: new URL(page.url()).origin };
    const response = await page.request.post(url, {
      headers,
      data: { requestId: crypto.randomUUID(), ...data },
    });
    expect([url, response.ok()]).toEqual([url, true]);
    return response.json();
  };
  const work = await send('/api/works', {
    name: '怎样接上',
    aspectRatio: '9:16',
    styleType: 'anime',
    styleDescription: '',
  });
  await send(`/api/works/${work.id}/scripts`, { name: '', text: '阿栀：末班车，还有七分钟。' });
  for (const [color, path] of [
    ['dark', `/works/${work.id}/script`],
    ['light', '/models/text'],
  ] as const) {
    await page.goto(path);
    const button = page.getByRole('button', { name: color === 'light' ? '换成浅色' : '换成深色' });
    if (await button.isVisible()) await button.click();
    await expect(page.getByText('不设置也能真的拆')).toBeVisible();
    await page.getByRole('button', { name: '怎样接上' }).click();
    const dialog = page.getByRole('dialog', { name: '接上 Claude Code 或 Codex' });
    await expect(dialog.getByRole('region', { name: 'Codex' })).toContainText('codex plugin add');
    await checkAccessibility(color)(page, `怎样接上，${path}`, { popup: true });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
});

test('没有连过 agent 的人看不到那一栏；连上来之后出现，做的每一步马上看得到，能改回去', async ({
  page,
}) => {
  await signIn(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
  await expect(page.getByRole('button', { name: /agent 在做什么/ })).toHaveCount(0);

  const agent = connect();
  const workId = await newWork(agent, '雨夜站台');
  await page.goto(`/works/${workId}/settings`);
  await expect(panel(page)).toContainText('Claude Code 已连接');
  await expect(item(page, '新建了作品“雨夜站台”')).toBeVisible();

  const { characterId, version } = await agent.use('save_character', {
    workId,
    name: '阿栀',
    appearance: '齐肩短发',
  });
  await agent.use('save_character', {
    characterId,
    version,
    appearance: '齐肩短发，左眼下有一颗痣',
    owner_words: '她左眼下有一颗痣',
  });
  const edited = item(page, '改了角色“阿栀”');
  await expect(edited).toBeVisible(SOON);
  await expect(edited).toContainText('你说“她左眼下有一颗痣”');
  await expect(edited).toContainText('齐肩短发 → 齐肩短发，左眼下有一颗痣');

  // 去看它改了什么，再改回去。
  await edited.getByRole('link', { name: '去看' }).click();
  await expect(page).toHaveURL(new RegExp(`/characters/${characterId}$`));
  await edited.getByRole('button', { name: '改回去' }).click();
  await expect(edited).toContainText('admin 已经改回去了', SOON);
  await page.reload();
  await expect(page.getByLabel('关键外貌')).toHaveValue('齐肩短发');
  agent.leave();
  await expect(panel(page)).toContainText('现在没有连着', SOON);
});

test('还没有剧本的作品：剧本页和导入的框里写明，小说可以让 agent 改；换剧本时不写', async ({
  page,
}) => {
  await signIn(page);
  const agent = connect();
  const workId = await newWork(agent, '手上是小说');
  await page.goto(`/works/${workId}/script`);
  const hint = page.getByText('把这本小说改成剧本');
  await expect(hint).toBeInViewport();
  await checkAccessibility('dark')(page, '还没有剧本');
  await page.getByRole('button', { name: '导入剧本' }).click();
  const dialog = page.getByRole('dialog', { name: '导入剧本' });
  await expect(dialog.getByText('把这本小说改成剧本')).toBeInViewport();
  await expect(dialog.getByRole('button', { name: '导入', exact: true })).toBeInViewport();
  await checkAccessibility('dark')(page, '导入剧本', { popup: true });
  agent.leave();
});

test('打开着的页面马上跟着 agent 变，主人写到一半的不动；agent 问得到主人在看哪里', async ({
  page,
}) => {
  const agent = connect();
  const workId = await newWork(agent, '跟着变');
  const { characterId, version } = await agent.use('save_character', { workId, name: '阿栀' });
  await page.goto(`/characters/${characterId}`);
  const looks = page.getByLabel('关键外貌');
  await expect(looks).toHaveValue('');
  const second = await agent.use('save_character', {
    characterId,
    version,
    appearance: '齐肩短发',
  });
  await expect(looks).toHaveValue('齐肩短发', SOON);
  await expect
    .poll(async () => (await agent.use('studio_status')).ownerIsViewing)
    .toMatchObject({
      path: `/characters/${characterId}`,
      workId,
    });

  await looks.fill('主人正在写的');
  await agent.use('save_character', {
    characterId,
    version: second.version,
    appearance: '马尾',
  });
  await expect(item(page, '齐肩短发 → 马尾').first()).toBeVisible(SOON);
  await expect(looks).toHaveValue('主人正在写的');
  agent.leave();
});

test('主人之后又改过的，点了改回去只说明原因，内容不动', async ({ page }) => {
  const agent = connect();
  const workId = await newWork(agent, '改过的');
  const { locationId, version } = await agent.use('save_location', { workId, name: '旧站台' });
  await agent.use('save_location', { locationId, version, description: '雨后' });
  await page.goto(`/locations/${locationId}`);
  await page.getByLabel('描述').fill('主人写的');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存')).toBeVisible();
  const edited = item(page, '改了地点“旧站台”');
  await edited.getByRole('button', { name: '改回去' }).click();
  await expect(edited.getByRole('alert')).toContainText('之后又改过了，没有改回去');
  await page.reload();
  await expect(page.getByLabel('描述')).toHaveValue('主人写的');
  agent.leave();
});

test('让它停下：它只能看，收到的回答写明不要重试；放开之后接着做', async ({ page }) => {
  const agent = connect('codex-mcp-client');
  const workId = await newWork(agent, '停一下');
  await page.goto(`/works/${workId}`);
  const exports = {
    cancelled: 2,
    running: [{ episodeId: crypto.randomUUID(), name: '《雨夜站台》第 1 集' }],
  };
  await page.route('**/api/agent/stopped-exports', (route) => route.fulfill({ json: exports }));
  await panel(page).getByRole('button', { name: '让它停下' }).click();
  await expect(panel(page)).toContainText('admin 让它停下了');
  await expect(panel(page)).toContainText('它排着还没开始的 2 份导出，一起取消了');
  await expect(panel(page).getByRole('link', { name: '去成片页取消' })).toBeVisible();
  expect(await agent.refused('save_location', { workId, name: '旧站台' })).toContain('不要重试');
  await expect(item(page, '你让它停下了，没有做')).toBeVisible(SOON);
  await agent.use('read_work', { workId });
  await panel(page).getByRole('button', { name: '让它继续' }).click();
  await expect(panel(page).getByRole('button', { name: '让它停下' })).toBeVisible();
  await agent.use('save_location', { workId, name: '旧站台' });
  await expect(item(page, '新建了地点“旧站台”')).toBeVisible(SOON);
  agent.leave();
});

test('带主人去看：只弹一条，点了才换页；写到一半时先问', async ({ page }) => {
  const agent = connect();
  const workId = await newWork(agent, '去看');
  await page.goto('/works');
  await expect(item(page, '新建了作品“去看”')).toBeVisible();
  const target = { page: 'work', workId };
  await agent.use('show_owner', { target, message: '请填一下预算上限' });
  const invite = page.getByRole('region', { name: 'agent 想带你看' });
  await expect(invite).toContainText('请填一下预算上限', SOON);
  await expect(page).toHaveURL(/\/works$/);
  await invite.getByRole('link', { name: '去看' }).click();
  await expect(page).toHaveURL(new RegExp(`/works/${workId}$`));
  await expect(invite).toHaveCount(0);

  await page.getByLabel('名称').fill('写到一半');
  await agent.use('show_owner', { target: { page: 'settings', workId }, message: '看看角色' });
  await expect(invite).toContainText('看看角色', SOON);
  await invite.getByRole('link', { name: '去看' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.getByRole('alertdialog').getByRole('button').first().click();
  await expect(page.getByLabel('名称')).toHaveValue('写到一半');
  agent.leave();
});

test('确认剧本能整个改回去，先问一句；那一栏在两种颜色、宽窄窗口下都看得清', async ({
  page,
  browser,
}: {
  page: Page;
  browser: Browser;
}) => {
  const agent = connect();
  const workId = await newWork(agent, '确认');
  const [, script] = Object.entries(MARKED_SCRIPTS)[0] as [string, (typeof MARKED_SCRIPTS)[string]];
  const text = script.lines.map(({ t }) => t).join('\n');
  const { episodes } = await agent.use('add_script', { workId, name: '', text });
  let draft = await agent.use('submit_breakdown', {
    scriptEpisodeId: episodes[0].scriptEpisodeId,
    ...correctAnswer(script),
  });
  const { breakdownId } = draft;
  for (;;) {
    const issue = draft.issues.find((one: { mustFix: boolean }) => one.mustFix);
    if (!issue) break;
    draft = await agent.use('edit_breakdown', {
      breakdownId,
      version: draft.version,
      resolve: [{ key: issue.key, option: 1 }],
    });
  }
  const { episodeId } = await agent.use('confirm_breakdown', {
    breakdownId,
    version: draft.version,
    owner_words: '可以，就按这个来',
  });
  await page.goto(`/works/${workId}/episodes`);
  const done = item(page, '确认了剧本，建好第 1 集');
  await expect(done).toContainText('你说“可以，就按这个来”');
  for (const color of THEMES) {
    const button = page.getByRole('button', { name: color === 'light' ? '换成浅色' : '换成深色' });
    if (await button.isVisible()) await button.click();
    await checkAccessibility(color)(page, `agent 那一栏，${color}`);
  }

  await done.getByRole('button', { name: '改回去' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('拆分稿还在');
  await dialog.getByRole('button', { name: '改回去' }).click();
  await expect(done).toContainText('已经改回去了', SOON);
  expect((await page.request.get(`/api/episodes/${episodeId}`)).status()).toBe(404);

  // 窄窗口里浮在上面，收得起来，再打开还在。
  const narrow = await browser.newPage({
    ...inStudio(AGENT),
    viewport: { width: 1280, height: 800 },
  });
  await narrow.goto(`${AGENT.url}/works/${workId}/episodes`);
  const button = narrow.getByRole('button', { name: /agent 在做什么/ });
  await expect(button).toBeVisible();
  await expect(panel(narrow)).toHaveCount(0);
  await button.click();
  await expect(panel(narrow)).toBeInViewport({ ratio: 1 });
  await panel(narrow).getByRole('button', { name: '收起这一栏' }).click();
  await expect(panel(narrow)).toHaveCount(0);
  await narrow.close();
  agent.leave();
});

// ---- 要花真钱的，等主人批准 ----

/** 一个可以做视频的镜头，和请 agent 提一份的办法。假的供应商把它一直留在排队里。 */
async function readyToPropose(page: Page, name: string) {
  await setStep(name, 'pending');
  const story = await openReadyShot(page, { name, action: name });
  const headers = { origin: new URL(page.url()).origin };
  const { providers } = await (await page.request.get('/api/model-settings')).json();
  if (!providers.some((one: { protocol: string }) => one.protocol === 'sand_ai')) {
    const data = { name: 'Sand.ai', protocol: 'sand_ai', auth: 'bearer', key: SAND_AI_KEY };
    const added = await page.request.post('/api/providers', {
      headers,
      data: { requestId: crypto.randomUUID(), ...data },
    });
    expect(added.ok(), await added.text()).toBe(true);
  }
  const propose = (agent: ReturnType<typeof connect>) =>
    agent.use('generate', {
      scope: { kind: 'episode', id: story.episodeId },
      videoModel: 'magi-2',
      mode: 'batch',
      owner_words: '用真的做这一个',
    });
  return { ...story, propose };
}
const approveButton = (page: Page) => page.getByRole('button', { name: /^批准，花 .* 元$/ });
const toColor = async (page: Page, color: (typeof THEMES)[number]) => {
  const button = page.getByRole('button', { name: color === 'light' ? '换成浅色' : '换成深色' });
  if (await button.isVisible()) await button.click();
};

test('agent 提一份要花真钱的：到处看得到，点开看得到买的是什么，点一下批准就提交，记录里查得到', async ({
  page,
}) => {
  const { workId, shotId, propose } = await readyToPropose(page, '等主人点头');
  await savePreviz(
    page,
    shotId,
    "person('阿栀', { color: 'orange' }).walk([0, 2], [1, 0])\ncamera(1, { look: [0, 1, 0], distance: 3 })",
  );
  const agent = connect();
  const proposed = await propose(agent);
  const invite = page.getByRole('region', { name: 'agent 想带你看' });
  await expect(invite).toContainText('提了一份等你批准：做 1 个视频，一共 1.50 元', SOON);
  await expect(page.getByRole('link', { name: '1 份等你批准' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^批准，\d+ 份等着$/ })).toBeVisible();
  await expect(panel(page).getByRole('region', { name: '等你批准' })).toContainText('1.50 元');

  await invite.getByRole('link', { name: '去看' }).click();
  await expect(page).toHaveURL(new RegExp(`/approvals/${proposed.approvalId}$`));
  expect(new URL(proposed.url).pathname).toBe(new URL(page.url()).pathname);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('花 1.50 元，做 1 个视频');
  await expect(page.getByRole('list', { name: '用的模型' })).toContainText('真的花钱，1.50 元');
  await expect(page.getByText('因为你说：“用真的做这一个”')).toBeVisible();
  await expect(page.getByText('还能花 298.50 元（上限 300.00 元）')).toBeVisible();
  const items = page.getByRole('region', { name: '要做的' });
  await expect(items).toContainText('照着白模第 1 版');
  await page.getByRole('button', { name: /^看提示词、定稿、白模和台词/ }).click();
  // 会发出去的白模，在这里就能放。
  const previz = items.getByRole('region', { name: '白模第 1 版' });
  await expect(previz.getByRole('img')).toHaveAttribute('data-frame', '0');
  await previz.getByRole('button', { name: '白模前进一帧' }).click();
  await expect(previz.getByRole('img')).toHaveAttribute('data-frame', '1');
  await expect(items).toContainText('发给模型的提示词');
  await expect(items.getByRole('list', { name: '参考的图' })).toContainText('阿栀 · 校服 · 正面');
  for (const color of THEMES) {
    await toColor(page, color);
    await checkAccessibility(color)(page, `等你批准，${color}`);
  }

  // 不用登录时，照实说它也点得了。
  await expect(page.getByText('批准之前什么都不会提交，它自己也点不了。')).toBeVisible();
  await page.route('**/api/session', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), needsSignIn: false } });
  });
  await page.reload();
  await expect(page.getByText('现在网页不用登录，它不守规矩的话也点得了')).toBeVisible();
  await expect(page.getByText('它自己也点不了')).toHaveCount(0);
  // 正在处理的那一个也等它做完，不然会报错。
  await page.unrouteAll({ behavior: 'wait' });

  await clickPaid(approveButton(page));
  await expect(page.getByText('admin 批准了，提交了 1 个')).toBeVisible();
  await expect(approveButton(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: /份等着$/ })).toHaveCount(0);
  const told = await agent.use('check_approval', { approvalId: proposed.approvalId });
  expect(told).toMatchObject({ status: 'approved', jobs: 1 });
  await page.getByRole('link', { name: '看生成记录' }).click();
  await expect(page).toHaveURL(new RegExp(`/works/${workId}/jobs$`));
  await expect(
    page.getByText('Claude Code 提的，admin 批准的，因为你说“用真的做这一个”'),
  ).toBeVisible();
  agent.leave();
});

test('开着的批准页：内容在别处变了马上停住；不批准写的原因 agent 看得到；没收到回答再点只提交一次', async ({
  page,
}) => {
  const { change, shotId, propose } = await readyToPropose(page, '开着的那一页');
  const agent = connect();
  const first = await propose(agent);
  await page.goto(`/approvals/${first.approvalId}`);
  await expect(approveButton(page)).toBeEnabled(SOON);
  const { version } = await (await page.request.get(`/api/shots/${shotId}`)).json();
  await change(`/api/shots/${shotId}`, version, { durationMs: 8000 });
  await expect(page.getByText('镜头 1：5 秒变成 8 秒')).toBeVisible(SOON);
  await expect(approveButton(page)).toBeDisabled();
  await page.getByRole('button', { name: '不批准…' }).click();
  const dialog = page.getByRole('dialog', { name: '不批准这一份' });
  await dialog.getByLabel('为什么，或者想怎么改（可以不写）').fill('我改成 8 秒了，重新报一次');
  await checkAccessibility(await theme(page))(page, '不批准的对话框', { popup: true });
  await dialog.getByRole('button', { name: '不批准' }).click();
  await expect(page.getByText('你写的原因：我改成 8 秒了，重新报一次')).toBeVisible();
  const told = await agent.use('check_approval', { approvalId: first.approvalId });
  expect(told.reason).toBe('我改成 8 秒了，重新报一次');

  const second = await propose(agent);
  await page.goto(`/approvals/${second.approvalId}`);
  await loseNextResponse(page, '**/approve', 'POST');
  await clickPaid(page.getByRole('button', { name: '批准，花 2.40 元' }));
  await expect(page.getByText('admin 批准了，提交了 1 个')).toBeVisible(SOON);
  const { jobs } = await (await page.request.get(`/api/shots/${shotId}/jobs`)).json();
  expect(jobs).toHaveLength(1);
  agent.leave();
});

test('手机宽度也看得清楚、点得准：不用左右滚动，按钮够大，一直看得到', async ({ page }) => {
  const { propose } = await readyToPropose(page, '在手机上点');
  const agent = connect();
  const { approvalId } = await propose(agent);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/approvals/${approvalId}`);
  const button = approveButton(page);
  await expect(button).toBeInViewport({ ratio: 1 });
  expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  const isWide = () =>
    page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(await isWide()).toBe(false);
  for (const color of THEMES) {
    await toColor(page, color);
    await checkAccessibility(color)(page, `手机上的批准页，${color}`);
  }
  await page.goto('/approvals');
  expect(await isWide()).toBe(false);
  await page.getByRole('region', { name: '等你批准' }).getByRole('link').first().click();
  await clickPaid(button);
  await expect(page.getByText('admin 批准了，提交了 1 个')).toBeVisible();
  agent.leave();
});

test('批准时顺手给一笔额度：以内的直接花，看得到还剩多少；能改能收回，收回之后又要批准', async ({
  page,
}) => {
  const { workId, addShot, propose } = await readyToPropose(page, '顺手给一笔');
  const agent = connect();
  const first = await propose(agent);
  await page.goto(`/approvals/${first.approvalId}`);
  await page.getByRole('radio', { name: /^批准，并给《顺手给一笔》一笔额度/ }).check();
  await page.getByLabel('给多少（元）').fill('4.00');
  for (const color of THEMES) {
    await toColor(page, color);
    await checkAccessibility(color)(page, `顺手给额度，${color}`);
  }
  await clickPaid(page.getByRole('button', { name: '批准，花 1.50 元，再给 4.00 元额度' }));
  await expect(page.getByText('admin 批准了，提交了 1 个')).toBeVisible();
  const card = page.getByRole('region', { name: '额度', exact: true });
  await expect(card).toContainText('还能花 4.00 元');

  // 额度以内的，不用再点。
  const add = async (action: string) => {
    await setStep(action, 'pending');
    await addShot({ action });
  };
  await add('额度里的一个');
  const spent = await propose(agent);
  expect(spent).toMatchObject({ spent: '1.50 元', allowanceLeft: '2.50 元' });
  await expect(card).toContainText('还能花 2.50 元，一共 4.00 元，用掉 1.50 元', SOON);
  await expect(item(page, '从额度里花的：做 1 个视频，一共 1.50 元')).toBeVisible(SOON);
  await page.goto(`/works/${workId}/jobs`);
  await expect(page.getByText('Claude Code 提的，从你给的 额度里花的')).toBeVisible();
  await expect(panel(page)).toContainText('额度还能花 2.50 元');

  await page.goto('/approvals');
  const mine = card.locator('.allowance').filter({ hasText: '《顺手给一笔》' });
  await mine.getByRole('button', { name: '改' }).click();
  const dialog = page.getByRole('dialog', { name: '改额度' });
  await expect(dialog).toContainText('现在一共 4.00 元，已经用掉 1.50 元');
  await dialog.getByLabel('一共多少（元）').fill('2');
  await checkAccessibility(await theme(page))(page, '改额度', { popup: true });
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(mine).toContainText('还能花 0.50 元');
  await mine.getByRole('button', { name: '收回' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '收回' }).click();
  await expect(mine).toHaveCount(0);

  await add('收回之后的一个');
  const asked = await propose(agent);
  expect(asked.url).toContain('/approvals/');
  // 没有等着批准的时候，也能在这里单独给。
  await card.getByRole('button', { name: '给一笔额度…' }).click();
  const giving = page.getByRole('dialog', { name: '给一笔额度' });
  await giving.getByLabel('给哪部作品').click();
  await page.getByRole('option', { name: '顺手给一笔' }).click();
  await giving.getByRole('button', { name: '给额度' }).click();
  await expect(mine).toContainText('还能花 20.00 元，一共 20.00 元');
  agent.leave();
});

test('恢复过备份的：写明不确定有没有花过钱、去哪里核对；用键盘批准之后，焦点在写着结果的地方', async ({
  page,
}) => {
  const { propose } = await readyToPropose(page, '恢复过备份的');
  const agent = connect();
  const { approvalId } = await propose(agent);
  /** 真的恢复一份要停下整套 studio，这里只换掉接口的回答，规矩由 approvals.test.ts 测。 */
  let changes: object = { status: 'void', maybeDone: true, reason: '恢复了今天的备份' };
  await page.route(`**/api/approvals/${approvalId}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), ...changes } });
  });
  const link = page.getByRole('link', { name: '打开供应商的控制台' });
  await page.goto(`/approvals/${approvalId}`);
  await expect(page.getByText('不确定有没有花过钱。')).toBeVisible();
  await expect(link).toHaveAttribute('href', 'https://platform.sandai.cn');
  await expect(page.getByText('也没有花钱')).toHaveCount(0);
  await checkAccessibility(await theme(page))(page, '恢复备份之后作废的');

  changes = {
    mayRepeat: [{ id: approvalId, what: '做 1 个视频', createdAt: new Date().toISOString() }],
  };
  await page.reload();
  await expect(page.getByRole('region', { name: '可能已经做过' })).toContainText('可能花两次');
  await expect(link).toBeVisible();
  await checkAccessibility(await theme(page))(page, '可能重复的一份');

  await page.unroute(`**/api/approvals/${approvalId}`);
  await page.reload();
  const button = approveButton(page);
  await expect(button).toBeEnabled();
  await button.focus();
  await expect(button).not.toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await expect(page.getByText('admin 批准了，提交了 1 个')).toBeInViewport();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: '看生成记录' })).toBeFocused();
  agent.leave();
});

test('停下、收回之后写明还有几个照常扣费，能一起取消；顺手再加一笔，期限默认不变，改了就写明', async ({
  page,
}) => {
  const { workId, propose } = await readyToPropose(page, '停下之后');
  const agent = connect();
  const headers = { origin: new URL(page.url()).origin };
  const terms = { cents: 100, expiresAt: '2099-12-31T12:00:00.000Z', includesFree: true };
  const given = await page.request.post(`/api/works/${workId}/allowance`, {
    headers,
    data: { terms, seen: null },
  });
  expect(given.ok(), await given.text()).toBe(true);

  const { approvalId } = await propose(agent);
  await page.goto(`/approvals/${approvalId}`);
  await page.getByRole('radio', { name: /^批准，并在《停下之后》的额度上再加一笔/ }).check();
  await page.getByLabel('再加多少（元）').fill('3');
  const added = page.locator('.approval-added');
  await expect(added).toContainText('现在一共 1.00 元，还能花 1.00 元。加上之后一共 4.00 元');
  await expect(added).toContainText('到 2099/12/31 为止');
  await expect(added).not.toContainText('改成');
  await page.getByLabel(/^到哪天为止/).fill('');
  await expect(added).toContainText('期限从“到 2099/12/31 为止”改成“没有期限”');
  await checkAccessibility(await theme(page))(page, '再加一笔');
  await page.getByLabel(/^到哪天为止/).fill('2099-12-31');
  await expect(added).not.toContainText('改成');
  await clickPaid(page.getByRole('button', { name: '批准，花 1.50 元，再给 3.00 元额度' }));
  await expect(page.getByText('admin 批准了，提交了 1 个')).toBeVisible();
  const card = page.getByRole('region', { name: '额度', exact: true });
  await expect(card).toContainText('一共 4.00 元');
  await expect(card).toContainText('到 2099/12/31 为止');

  // 还没轮到交的是哪几个，由后台决定，所以只换掉数目，点了之后发出去的是真的。
  await page.route('**/api/agent/unfinished*', (route) =>
    route.fulfill({
      json: { unsent: { jobs: 2, free: 0, cents: 300 }, sent: { jobs: 1, free: 0, cents: 150 } },
    }),
  );
  await card.getByRole('button', { name: '收回' }).click();
  const asked = page.getByRole('alertdialog');
  await expect(asked).toContainText('已经提交的 3 个照常做、照常扣费');
  await asked.getByRole('button', { name: '收回' }).click();
  const left = card.getByRole('region', { name: '《停下之后》还会照常做完的任务' });
  await expect(left).toContainText('还有 2 个真实任务已经提交、还没交给供应商，一共 3.00 元');
  await expect(left).toContainText('会照常交、照常扣费');
  await left.getByRole('button', { name: '把还没交出去的 2 个也取消' }).click();
  await expect(left.getByRole('status').first()).toBeVisible();

  await panel(page).getByRole('button', { name: '让它停下' }).click();
  const stopped = panel(page).getByRole('region', { name: '还会照常做完的任务', exact: true });
  await expect(stopped).toContainText('还有 2 个真实任务已经提交');
  await expect(panel(page)).toContainText('也不能再花钱');
  await checkAccessibility(await theme(page))(page, '停下之后还有几个');
  await panel(page).getByRole('button', { name: '让它继续' }).click();
  await expect(stopped).toHaveCount(0);
  agent.leave();
});
