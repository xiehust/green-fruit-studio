import type { Voice, WorkSettings } from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { inStudio, SPEECH_KEY, VOICES } from './studios.ts';
import { choose, openReadyShot, signIn } from './support.ts';

/** 给角色定音色：在设定页一行一个，选音色、听一下、定稿。音色的供应商是假的，不花钱。 */
test.use(inStudio(VOICES));
// 第一条接上供应商、做好试听，后面的都要用。
test.describe.configure({ mode: 'serial', timeout: 90_000 });

const MAN = 'minimax:Chinese (Mandarin)_Gentleman';
const WOMAN = 'minimax:Chinese (Mandarin)_News_Anchor';
const SLOW = { timeout: 30_000 };
const section = (page: Page) => page.getByRole('region', { name: '角色的声音' });
const row = (page: Page, name: string) =>
  section(page).getByRole('listitem', { name, exact: true });
const step = (page: Page) =>
  page.getByRole('navigation', { name: '这一集的步骤' }).getByRole('link', { name: /^设定/ });
const chip = (page: Page, text: string, name: string) =>
  page.getByRole('link', { name: `${text}：${name}` });

async function connect(page: Page) {
  const headers = { origin: new URL(page.url()).origin };
  for (const provider of [
    { protocol: 'minimax', name: 'MiniMax', auth: 'bearer', region: 'cn', key: SPEECH_KEY },
    { protocol: 'self_hosted_h3', name: 'H3', auth: 'none', baseUrl: 'http://127.0.0.1:9' },
  ]) {
    const response = await page.request.post('/api/providers', {
      headers,
      data: { requestId: crypto.randomUUID(), ...provider },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
}
/** 先做好两个音色的试听。 */
async function audition(page: Page, workId: string) {
  const read = async () => (await (await page.request.get('/api/voices')).json()) as Voice[];
  for (const voiceId of [MAN, WOMAN]) {
    const found = (await read()).find(({ id }) => id === voiceId);
    const response = await page.request.post(`/api/works/${workId}/voice-samples`, {
      headers: { origin: new URL(page.url()).origin },
      data: { requestId: crypto.randomUUID(), voiceId, fingerprint: found?.sample?.fingerprint },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await expect
    .poll(async () => (await read()).filter(({ sample }) => sample?.result).length, SLOW)
    .toBe(2);
}

/** 几个人各说一句，都照标准音说。写 null 的还没有选音色。 */
async function tell(page: Page, name: string, people: Record<string, string | null>) {
  const story = await openReadyShot(page, { name, text: '你来了。' });
  const { workId, characterId, create, change, sceneId } = story;
  const ids: Record<string, string> = { 阿栀: characterId };
  for (const other of Object.keys(people)) {
    if (!ids[other]) {
      ids[other] = (
        await create(`/api/works/${workId}/characters`, { name: other, appearance: '' })
      ).id;
    }
  }
  for (const [other, voiceId] of Object.entries(people)) {
    const url = `/api/characters/${ids[other]}`;
    const { version } = await (await page.request.get(url)).json();
    if (voiceId || other === '阿栀') await change(url, version, { voiceId });
    if (other === '阿栀') continue;
    const shot = await create(`/api/scenes/${sceneId}/shots`, {});
    const line = { id: crypto.randomUUID(), text: '好。', tone: '', offscreen: true };
    await change(`/api/shots/${shot.id}`, 1, { lines: [{ ...line, characterId: ids[other] }] });
  }
  const url = `/api/works/${workId}`;
  const { version } = await (await page.request.get(url)).json();
  await change(url, version, { videoModel: 'self-hosted-h3', speaking: 'own' });
  return { ...story, ids };
}

test('设定页照实说还差谁的音色；一起做，一个没做成不影响别人，能单独再试；听过一起定稿', async ({
  page,
}) => {
  await signIn(page);
  await connect(page);
  const people = { 阿栀: WOMAN, 陆沉: MAN, 陈屿: MAN, 周先生: null };
  const { workId, ids, episodeId, create } = await tell(page, '定音色', people);
  await create(`/api/works/${workId}/characters`, { name: '林晚', appearance: '' });
  await audition(page, workId);

  await page.goto(`/works/${workId}/settings`);
  await expect(page.getByText('还差 4 个人的音色没有定')).toBeVisible();
  await expect(step(page)).toContainText('还差 4 个人的音色');
  await expect(chip(page, '待选音色', '陆沉')).toBeVisible();
  // 没有台词的不催。
  await expect(chip(page, '没选音色', '林晚')).toBeVisible();
  await expect(row(page, '林晚')).toHaveCount(0);

  // 点角色卡上的按钮，直接停在他那一行。
  await chip(page, '待选音色', '周先生').click();
  await expect(row(page, '周先生')).toBeFocused();
  await expect(row(page, '周先生')).toBeInViewport({ ratio: 1 });
  await expect(section(page)).toContainText('周先生要先选音色，不影响别人');

  // 陆沉的第一次做不成。
  await page.route(
    `**/api/characters/${ids.陆沉}/reference-voices`,
    (route) =>
      route.fulfill({
        status: 409,
        json: { error: 'not_ready', message: '里面听不到声音，请换一段' },
      }),
    { times: 1 },
  );
  await section(page).getByRole('button', { name: '给还没有的 3 个人都做一段' }).click();
  for (const name of ['阿栀', '陈屿']) {
    await expect(row(page, name)).toContainText('做好了，等你听', SLOW);
    await expect(
      row(page, name).getByRole('button', { name: `播放${name}刚做好的样本` }),
    ).toBeVisible();
  }
  await expect(row(page, '陆沉')).toContainText('里面听不到声音，请换一段');
  await expect(row(page, '陆沉')).toContainText('还没有样本');
  await row(page, '陆沉').getByRole('button', { name: '做一段听听：陆沉' }).click();
  await expect(row(page, '陆沉')).toContainText('做好了，等你听', SLOW);
  await expect(row(page, '陆沉')).not.toContainText('听不到声音');
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await checkAccessibility(theme)(page, `角色的声音，${theme}`);
  }

  // 键盘：一个人单独定稿，焦点还在他那一行。
  await row(page, '阿栀').getByRole('button', { name: '听过了，定稿：阿栀' }).press('Enter');
  await expect(row(page, '阿栀')).toContainText('音色已定');
  await expect(row(page, '阿栀')).toBeFocused();
  await expect(chip(page, '音色已定', '阿栀')).toBeVisible();
  await expect(page.getByText('还差 3 个人的音色没有定')).toBeVisible();
  await section(page).getByRole('button', { name: '都听过了，全部定稿（2 个）' }).click();
  for (const name of ['陆沉', '陈屿']) await expect(row(page, name)).toContainText('音色已定');
  await expect(page.getByText('还差 1 个人的音色没有定')).toBeVisible();

  // 画布、首页都写着还差谁，点过去就到这一块。
  await page.goto(`/episodes/${episodeId}`);
  await page.getByRole('link', { name: /还差 1 个人的音色没定/ }).click();
  await expect(page).toHaveURL(new RegExp(`/works/${workId}/settings#voices$`));
  await expect(section(page)).toBeInViewport();
  await page.goto('/');
  await page.getByRole('link', { name: /^去定音色：定音色，周先生的音色还没定/ }).click();
  await expect(row(page, '周先生')).toBeVisible();

  // 就在这一行给他选一个，听过的音色马上能做。
  await row(page, '周先生').getByRole('button', { name: '选音色：周先生' }).click();
  const dialog = page.getByRole('dialog', { name: '周先生的音色' });
  await choose(dialog.getByLabel('音色'), '温润男声（听过）');
  await dialog.getByRole('button', { name: '就用这个音色' }).click();
  await expect(dialog).toHaveCount(0);
  await row(page, '周先生').getByRole('button', { name: '做一段听听：周先生' }).click();
  await row(page, '周先生').getByRole('button', { name: '听过了，定稿：周先生' }).click(SLOW);
  await expect(page.getByText(/个人的音色没有定/)).toHaveCount(0);
  await expect(step(page)).not.toContainText('音色');
  const { voices } = (await (
    await page.request.get(`/api/works/${workId}/settings`)
  ).json()) as WorkSettings;
  expect(voices?.people.every(({ approved }) => approved !== null)).toBe(true);
  // 都定好了，下次打开就收着，点角色卡照样过得去、换得了。
  await page.goto(`/works/${workId}/settings`);
  await expect(row(page, '陆沉')).toHaveCount(0);
  await chip(page, '音色已定', '陆沉').click();
  await expect(row(page, '陆沉')).toBeFocused();
  await expect(row(page, '陆沉').getByRole('button', { name: '换音色：陆沉' })).toBeVisible();
});

test('镜头里写着还没有定稿的标准音，点过去就到设定页；照配音拍的作品不多出这一步', async ({
  page,
}) => {
  const { workId, shotId, change, ids } = await tell(page, '镜头里的提示', { 阿栀: WOMAN });
  await page.goto(`/shots/${shotId}#generate`);
  await page.getByRole('link', { name: '去给角色定音色' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/works/${workId}/settings#voices$`));
  await expect(section(page)).toBeFocused();
  // 角色自己的页面是同一套说法。
  await row(page, '阿栀').getByRole('link', { name: '阿栀' }).click();
  await expect(page).toHaveURL(new RegExp(`/characters/${ids.阿栀}$`));
  const own = page.getByRole('region', { name: '定下声音' });
  await expect(own).toContainText('选了音色，还没有样本');
  await own.getByRole('button', { name: '用音色的试听做一段' }).click();
  await expect(own).toContainText('做好了，等你听', SLOW);

  await page.goto(`/works/${workId}/settings`);
  await expect(page.getByText('角色和地点的画面都已定稿，只差声音。')).toBeVisible();
  await expect(step(page)).toHaveAttribute('href', /settings#voices$/);
  await section(page).getByRole('button', { name: '听过了，定稿这 1 个' }).click();
  await expect(page.getByText('使用中的角色和地点都已定稿，说话的人音色也都定了。')).toBeVisible();
  await expect(step(page)).toContainText('都已定稿');

  const url = `/api/works/${workId}`;
  const { version } = await (await page.request.get(url)).json();
  await change(url, version, { speaking: 'dubbed' });
  await page.goto(`/works/${workId}/settings`);
  await expect(page.getByText('使用中的角色和地点都已定稿')).toBeVisible();
  await expect(chip(page, '音色已定', '阿栀')).toBeVisible();
  await expect(step(page)).toContainText('都已定稿');
});

test('1000 宽和宽屏都放得下，不用左右滚，按钮不会挤到外面', async ({ page }) => {
  const people = { 阿栀: WOMAN, 陆沉: MAN, 名字特别特别长的一位老人家: null };
  const { workId } = await tell(page, '宽窄', people);
  await page.goto(`/works/${workId}/settings`);
  for (const width of [1000, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const sizes = await section(page).evaluate((box) => {
      const right = box.getBoundingClientRect().right;
      const parts = [...box.querySelectorAll('button, a, .badge, .wave')];
      return {
        scroll: box.scrollWidth - box.clientWidth,
        outside: parts.filter((one) => one.getBoundingClientRect().right > right + 1).length,
        // 整个页面最窄是 1080，再窄要左右滚：各人那一行的按钮不用滚也看得见。
        hidden: [...box.querySelectorAll('.speaker button')].filter(
          (one) => one.getBoundingClientRect().right > innerWidth,
        ).length,
      };
    });
    expect(sizes, `${width} 宽`).toEqual({ scroll: 0, outside: 0, hidden: 0 });
  }
});
