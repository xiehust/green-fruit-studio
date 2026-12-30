import { expect, type Locator, type Page, test } from '@playwright/test';
import { makeImage } from '../test/support/images.ts';

const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

/**
 * 打开作品列表。默认是管理员，用 sign-in.setup.ts 里登录好的会话，不再填一次密码：
 * 登录限速在核对密码之前就计数，很多用例同时用同一个账号登录会被拒绝。
 */
export async function signIn(page: Page, username?: string, password = '') {
  if (username) return signInWithPassword(page, username, password);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '作品', exact: true })).toBeVisible();
}

/** 在登录页填用户名和密码。先去掉已有的会话。 */
export async function signInWithPassword(
  page: Page,
  username = 'admin',
  password = ADMIN_PASSWORD,
) {
  // 每个回答都会延长会话，还没回来的请求会把旧的会话又写回去。先离开页面；离开之后仍可能有
  // 回答刚好到达，所以没有看到登录页就再清一次。
  await expect(async () => {
    await page.goto('about:blank');
    await page.context().clearCookies();
    await page.goto('/');
    await expect(page.getByLabel('用户名')).toBeVisible({ timeout: 2000 });
  }).toPass();
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page.getByRole('heading', { name: '作品', exact: true })).toBeVisible();
}

/** 新建一部竖屏动漫作品，停在它的编辑页。 */
export async function createWork(page: Page, name: string) {
  await page.getByRole('link', { name: '新建空白作品' }).click();
  await expect(page.getByRole('heading', { name: '新建作品' })).toBeVisible();
  await page.getByLabel('名称').fill(name);
  await page.getByLabel('竖屏 9:16').check();
  await page.getByLabel('动漫').check();
  await page.getByLabel('画风描述').fill('清爽的赛璐璐上色');
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

/** 首页“全部作品”里的一张卡片。 */
export const workCard = (page: Page, name: string) =>
  page
    .getByRole('region', { name: '全部作品' })
    .getByRole('listitem')
    .filter({ has: page.getByText(name, { exact: true }) });

/** 从首页的作品菜单进去。 */
export async function openFromMenu(page: Page, name: string, item: '作品设置' | '生成记录') {
  await page.getByRole('button', { name: `${name}：更多` }).click();
  await page.getByRole('menuitem', { name: item }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

/** 顶栏里一集的步骤。 */
export const stepLink = (page: Page, name: '设定' | '分镜') =>
  page.getByRole('navigation', { name: '这一集的步骤' }).getByRole('link', { name });
export async function openStep(page: Page, name: '设定' | '分镜') {
  await stepLink(page, name).click();
  // 地址先变，原来的页面要等新的准备好才换掉，这时上面还有同名的角色和地点。
  if (name === '设定') {
    await expect(page.getByRole('heading', { level: 1, name: '设定', exact: true })).toBeVisible();
  }
}

/** 点开下拉或菜单，选一项。数字表示第几项，从 0 开始。 */
export async function choose(control: Locator, option: string | number) {
  await control.click();
  const items = control.page().getByRole('option').or(control.page().getByRole('menuitem'));
  const item =
    typeof option === 'number'
      ? items.nth(option)
      : items.filter({ hasText: new RegExp(`^${option}(：|还没定稿|$)`) });
  await item.click();
  // 收起之后再做下一步，弹出层才不会挡住别处。
  await expect(items).toHaveCount(0);
}

/** 弹出的确认框：核对问的是什么，再点一个按钮。返回问题的全部文字。 */
export async function answer(page: Page, question: string, button: string) {
  // 上一个问题可能还在淡出，只看问这一句的。
  const dialog = page.getByRole('alertdialog').filter({ hasText: question });
  await expect(dialog).toBeVisible();
  const text = await dialog.innerText();
  await dialog.getByRole('button', { name: button, exact: true }).click();
  // 刚被取消的上一个可能还在收起来。
  await expect(dialog).toHaveCount(0);
  return text;
}

/** 填好名称和描述并新建，停在新建好的那一页。 */
export async function createItem(page: Page, link: string, name: string, description: string) {
  await page.getByRole('link', { name: link }).click();
  const label = { 新建角色: '固定称呼', 新建造型: '造型名称', 新建地点: '地点名称' }[link] ?? '';
  await page.getByLabel(label).fill(name);
  await page.getByLabel(/描述/).fill(description);
  await page.getByRole('button', { name: '新建' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
}

/** 分镜页左边的列表。 */
export const shotList = (page: Page) => page.getByRole('navigation', { name: '这一集的镜头' });
/** 列表里的一个镜头，写明景别、时长、动作和做到哪一步。 */
export const listedShot = (page: Page, number: number) =>
  shotList(page).getByRole('link', { name: new RegExp(`^镜头 ${number} `) });
/** 列表里一个镜头的菜单，选一项。 */
export const fromShotMenu = (page: Page, number: number, item: '上移' | '下移' | '删除') =>
  choose(
    shotList(page).getByRole('button', { name: `镜头 ${number}的更多操作` }),
    `${item}镜头 ${number}`,
  );
/** 在列表里新建一场。 */
export async function newScene(page: Page, place: string | number, time = '') {
  await shotList(page).getByRole('button', { name: '新建一场' }).click();
  const dialog = page.getByRole('dialog', { name: '新建一场' });
  await choose(dialog.getByLabel('地点'), place);
  await dialog.getByLabel('时间和光线').fill(time);
  await dialog.getByRole('button', { name: '新建' }).click();
  await expect(dialog).toBeHidden();
}
/** 在列表里新建镜头。 */
export const newShot = (page: Page, scene = 1) =>
  shotList(page)
    .getByRole('button', { name: `在第 ${scene} 场新建镜头` })
    .click();

/** 镜头右边的标签。画面和台词还没保存时会先问，这里不处理。 */
export async function openTab(page: Page, name: '画面和台词' | '白模' | '生成' | '记录') {
  const tab = page.getByRole('tab', { name: new RegExp(`^${name}`) });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

/** 像看清楚了的人一样点付费按钮：它在原处停稳了再点。刚移过位置的那一下，页面不算数，见 ui/paid.ts。 */
export async function clickPaid(button: Locator) {
  // 不先滚过来，Playwright 会在点之前那一刻自己滚，页面就当成按钮刚移到鼠标下面。
  await button.scrollIntoViewIfNeeded();
  await expect(async () => {
    const before = await button.boundingBox();
    await button.page().waitForTimeout(800);
    expect(await button.boundingBox()).toEqual(before);
    await expect(button).toBeEnabled({ timeout: 100 });
  }).toPass();
  await button.click();
}

export const save = (page: Page) => page.getByRole('button', { name: '保存', exact: true }).click();

/**
 * 让服务器照常回答，改掉一部分再给页面，用来看不容易做出来的情况。凡是要改回答的都用它，不要自己写 route.fetch()：
 * 页面随时会自己再读一次，测试做完、浏览器正在关的时候，常常正好读到一半，那一次不算失败。测试还没有做完时，读不到
 * 或者 change 里抛出的错误照样报。
 */
export async function changeAnswer<T>(
  page: Page,
  url: string,
  change: (body: T) => unknown,
  options: { times?: number } = {},
) {
  // 先记住是哪一条：浏览器关得慢时，出错的时候可能已经在做下一条了。
  const info = test.info();
  await page.route(
    url,
    async (route) => {
      try {
        const response = await route.fetch();
        await route.fulfill({ response, json: change(await response.json()) });
      } catch (error) {
        // 做完之前一直是 0。
        if (info.duration === 0) throw error;
      }
    },
    options,
  );
}

/** 服务器收到并处理了请求，但浏览器没有收到回答。只影响下一次写请求。 */
export async function loseNextResponse(page: Page, url: string, method: 'POST' | 'PATCH') {
  let lost = false;
  await page.route(url, async (route) => {
    if (lost || route.request().method() !== method) return route.continue();
    lost = true;
    await route.fetch();
    await route.abort();
  });
}

/** 下一次写请求没有送到服务器，浏览器也没有收到回答。界面分不清和上面有什么不同。 */
export async function dropNextRequest(page: Page, url: string) {
  let dropped = false;
  await page.route(url, async (route) => {
    if (dropped || route.request().method() !== 'POST') return route.fallback();
    dropped = true;
    await route.abort();
  });
}

export async function uploadImage(page: Page, button: string, color = '#3f7a28') {
  const buffer = await makeImage({ color });
  await page
    .getByLabel(button, { exact: true })
    .setInputFiles({ name: '随便什么名字.txt', mimeType: 'text/plain', buffer });
}

/** 从作品页进入角色和地点，建好一个角色和它的造型，停在造型页。 */
export async function createLook(page: Page, work: string) {
  await createWork(page, work);
  await openStep(page, '设定');
  await createItem(page, '新建角色', '阿栀', '黑色长发，左眼下有一颗痣');
  await createItem(page, '新建造型', '校服', '白衬衫，袖口挽起');
}

export async function uploadLookImages(page: Page) {
  await uploadImage(page, '上传正面', '#3f7a28');
  await expect(page.getByRole('img', { name: '正面' })).toBeVisible();
  await uploadImage(page, '上传侧面', '#28507a');
  await expect(page.getByRole('img', { name: '侧面' })).toBeVisible();
  await uploadImage(page, '上传脸部特写', '#7a2850');
  await expect(page.getByRole('img', { name: '脸部特写' })).toBeVisible();
}

export const approveButton = (page: Page) => page.getByRole('button', { name: '确认定稿' });

/** 从别的窗口回到这个页面：页面会重新读取一次。 */
export const comeBack = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

/**
 * 收不到“哪里变了”，像和服务断开时一样：别处改过之后，页面要等回来、或者定时读的时候才知道。打开页面之前调用。
 * 同一个浏览器的几个窗口共用一个连接，所以一起断开。
 */
export const stayBehind = (page: Page) =>
  page.context().route('**/api/changes?*', (route) => route.abort());

/** 在“还没有设置预算上限”那里当场填好，不离开页面。place 是哪一处。 */
export async function fillBudget(place: Locator, yuan: string) {
  const field = place.getByRole('region', { name: '设置预算上限' });
  await expect(field).toContainText('这是最多能花多少，存好不会马上花钱');
  await field.getByLabel('预算上限（元）').fill(yuan);
  await field.getByRole('button', { name: '保存预算上限' }).click();
  await expect(field).toHaveCount(0);
}

/**
 * 直接用接口建好一个可以生成视频的镜头：定稿、音色和预算都有，停在镜头页。
 * 界面上怎么一步步建，由 jobs.test.ts 的第一条测。
 */
export async function openReadyShot(
  page: Page,
  {
    name,
    budgetYuan = '300',
    durationMs = 5000,
    action = '抬起伞沿',
    text = '',
  }: { name: string; budgetYuan?: string; durationMs?: number; action?: string; text?: string },
) {
  await signIn(page);
  const headers = { origin: new URL(page.url()).origin };
  const send = async (method: 'post' | 'patch', url: string, data: object | Buffer) => {
    const response = await page.request[method](url, {
      headers: Buffer.isBuffer(data)
        ? { ...headers, 'content-type': 'application/octet-stream' }
        : headers,
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const create = (url: string, data: object) =>
    send('post', url, { requestId: crypto.randomUUID(), ...data });
  const change = (url: string, version: number, data: object) =>
    send('patch', url, { version, saveId: crypto.randomUUID(), ...data });
  const approve = async (url: string, purposes: string[], characterVersion?: number) => {
    let item = { version: 1, images: [] as { id: string }[] };
    for (const purpose of purposes) {
      const query = new URLSearchParams({ requestId: crypto.randomUUID(), purpose });
      item = await send('post', `${url}/images?${query}`, await makeImage());
    }
    const imageIds = item.images.map((image) => image.id);
    await send('post', `${url}/approvals`, {
      version: item.version,
      imageIds,
      ...(characterVersion ? { characterVersion } : {}),
    });
  };

  const work = await create('/api/works', {
    name,
    aspectRatio: '9:16',
    styleType: 'anime',
    styleDescription: '二维赛璐璐',
    budgetLimitCents: Math.round(Number(budgetYuan) * 100),
  });
  const character = await create(`/api/works/${work.id}/characters`, {
    name: '阿栀',
    appearance: '黑色长发',
  });
  await change(`/api/characters/${character.id}`, 1, { voiceId: 'simulated:young-woman-calm' });
  const look = await create(`/api/characters/${character.id}/looks`, {
    name: '校服',
    description: '白衬衫',
  });
  await approve(`/api/looks/${look.id}`, ['front', 'side', 'face'], 2);
  const location = await create(`/api/works/${work.id}/locations`, {
    name: '旧站台',
    description: '雨后',
  });
  await approve(`/api/locations/${location.id}`, ['wide']);
  const episode = await create(`/api/works/${work.id}/episodes`, { title: '重逢' });
  const scene = await create(`/api/episodes/${episode.id}/scenes`, {
    locationId: location.id,
    time: '雨夜',
  });
  const lineOf = (said: string) => ({
    id: crypto.randomUUID(),
    characterId: character.id,
    text: said,
    tone: '',
    offscreen: false,
  });
  const shot = await create(`/api/scenes/${scene.id}/shots`, {});
  await change(`/api/shots/${shot.id}`, 1, {
    action,
    lines: text ? [lineOf(text)] : [],
    cast: [{ characterId: character.id, lookId: look.id }],
    durationMs,
  });
  await page.goto(`/shots/${shot.id}`);
  await expect(page.getByRole('heading', { name: '镜头 1' })).toBeVisible();
  /** 在同一场里再加一个镜头，同一个角色出场。 */
  const addShot = async (changes: { action?: string; text?: string; durationMs?: number } = {}) => {
    const added = await create(`/api/scenes/${scene.id}/shots`, {});
    const { text: said, ...fields } = { action, durationMs, ...changes };
    await change(`/api/shots/${added.id}`, 1, {
      ...fields,
      lines: said ? [lineOf(said)] : [],
      cast: [{ characterId: character.id, lookId: look.id }],
    });
    return added as { id: string; number: number; segment: { id: string } };
  };
  /** 直接用接口给一个镜头生成几个候选，等全部做好。 */
  const addCandidates = async (
    count: number,
    target = shot as { id: string; segment: { id: string } },
  ) => {
    const read = async <T>(url: string) => (await (await page.request.get(url)).json()) as T;
    for (let index = 0; index < count; index += 1) {
      const preview = await read<{ offers: { fingerprint: string }[] }>(
        `/api/segments/${target.segment.id}/preview`,
      );
      await create(`/api/segments/${target.segment.id}/videos`, {
        fingerprint: preview.offers[0]?.fingerprint,
      });
    }
    const made = async () =>
      (await read<{ candidates: unknown[] }>(`/api/shots/${target.id}/jobs`)).candidates.length;
    await expect.poll(made, { timeout: 60_000 }).toBeGreaterThanOrEqual(count);
  };
  return {
    workId: work.id as string,
    episodeId: episode.id as string,
    sceneId: scene.id as string,
    shotId: shot.id as string,
    addShot,
    addCandidates,
    characterId: character.id as string,
    lookId: look.id as string,
    locationId: location.id as string,
    send,
    create,
    change,
  };
}

/** 定稿好一个造型，再给同一个角色建一个新的，停在新的那一页。 */
export async function openSecondLook(page: Page, work: string) {
  await signIn(page);
  await createLook(page, work);
  await uploadLookImages(page);
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();
  await page.getByRole('link', { name: '← 阿栀' }).click();
  await createItem(page, '新建造型', '冬装', '灰色长大衣，红围巾');
}

/** 像 agent 那样给一个镜头存一版白模，不经过页面上的按钮。 */
export async function savePreviz(page: Page, shotId: string, code: string) {
  const { request } = page;
  const { segment } = await (await request.get(`/api/shots/${shotId}`)).json();
  const url = `/api/segments/${segment.id}/previz`;
  const { current } = await (await request.get(url)).json();
  const response = await request.post(url, {
    headers: { origin: new URL(page.url()).origin },
    data: { requestId: crypto.randomUUID(), code, replaces: current?.id ?? null },
  });
  expect(response.ok(), await response.text()).toBe(true);
}
