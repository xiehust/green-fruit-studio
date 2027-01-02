import { expect, type Page, test } from '@playwright/test';
import { type MusicMachine, startMusicMachine } from '../test/support/music-machine.ts';
import { makeRecording } from '../test/support/recordings.ts';
import { checkAccessibility, THEMES, theme } from './accessibility.ts';
import { inStudio, SELF_HOSTED, SELF_HOSTED_SCORE_PORT, SELF_HOSTED_SONG_PORT } from './studios.ts';
import { answer, createWork, openReadyShot, signIn } from './support.ts';

/** 用自己的机器出歌、出配乐，两台机器都是本机的假服务。第一条接好，后面的都要用它。 */
test.describe.configure({ mode: 'serial' });
test.use(inStudio(SELF_HOSTED));
let singer: MusicMachine;
let composer: MusicMachine;
test.beforeAll(async () => {
  [singer, composer] = await Promise.all([
    startMusicMachine('yue2', { port: SELF_HOSTED_SONG_PORT }),
    startMusicMachine('stable-audio', { port: SELF_HOSTED_SCORE_PORT }),
  ]);
});
test.afterAll(() => Promise.all([singer.stop(), composer.stop()]));

const SLOW = { timeout: 30_000 };
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });
/** 出歌和出配乐的两份都在页面里，只找看得见的。 */
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const LYRICS = '[主歌]\n晚风绕过窗台\n生僻的字\n\n[副歌]\n等你靠岸';

async function openMusic(page: Page, name: string) {
  await signIn(page);
  await createWork(page, name);
  await page.getByRole('link', { name: '音乐', exact: true }).click();
  await expect(region(page, '做一首')).toBeVisible();
}
async function writeSong(page: Page, name: string) {
  await field(page, '名字').fill(name);
  await field(page, '歌词').fill(LYRICS);
  await field(page, '风格').fill('Mandarin pop ballad, 74 BPM');
}

test('没有填地址时写明去哪里设置；两台机器各填各的，测试连接说得出是哪一个，填完能回来', async ({
  page,
}) => {
  await openMusic(page, '还没有机器');
  const form = region(page, '做一首');
  await expect(form).toContainText('还不能做歌');
  await expect(button(page, /^出 4 首/)).toBeDisabled();
  await form.getByRole('link', { name: '去“模型”页设置' }).click();
  await expect(region(page, '出歌')).toContainText('还没有');
  await region(page, '出歌')
    .getByRole('link', { name: /填 自部署 YuE2/ })
    .click();
  await expect(page.getByRole('link', { name: '看它的许可' })).toHaveAttribute(
    'href',
    /^https:\/\/github\.com\/multimodal-art-projection\/YuE\//,
  );
  await expect(page.getByText('公司要用，得另外向作者取得授权')).toBeVisible();
  // 填反了地址：存得进去，一测就知道。
  await page.getByLabel('接口地址').fill(`${composer.url}/v1/music`);
  await button(page, /^保存/).click();
  const own = region(page, '唱歌机器');
  await own.getByRole('button', { name: '测试连接' }).click();
  await expect(own).toContainText('这个地址上是 Stable Audio 3，不是 YuE2');
  await page.getByLabel('接口地址').fill(singer.url);
  await button(page, /^保存/).click();
  await expect(own).toContainText(singer.url);
  await own.getByRole('button', { name: '测试连接' }).click();
  await expect(own).toContainText('能连上，机器上有 YuE2');
  await expect(own.getByRole('row', { name: /自部署 YuE2/ })).toContainText('不另外计费');
  await page.goto('/models/music/new/self_hosted_stable_audio');
  await expect(page.getByRole('link', { name: '去登记、看许可' })).toHaveAttribute(
    'href',
    'https://stability.ai/community-license',
  );
  await page.getByLabel('接口地址').fill(composer.url);
  await button(page, /^保存/).click();
  await expect(region(page, '出配乐')).toContainText('已填地址');
  await region(page, '配乐机器').getByRole('switch').click();
  await answer(page, '还在排队、没有交给机器的会马上结束', '取消');
  for (const theme of THEMES) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.reload();
    await expect(own).toBeVisible();
    await checkAccessibility(theme)(page, `音乐供应商，${theme}`);
  }
});

test('出歌：词写错了先说，写好出两首；听得到，可疑的字标出来，选一首放进音乐，再分出人声', async ({
  page,
}) => {
  test.slow();
  await openMusic(page, '出一首歌');
  await field(page, '名字').fill('信纸');
  await field(page, '歌词').fill('[主哥]\n晚风');
  await button(page, '出 4 首').click();
  await expect(page.getByText('认不出段落“主哥”')).toBeInViewport();
  await writeSong(page, '信纸');
  await page.getByRole('radio', { name: '2', exact: true }).check();
  // 从来没有填过预算上限，不收费的照样能出。
  await expect(region(page, '做一首')).toContainText('不另外计费');
  await button(page, '出 2 首').click();
  const batch = region(page, '信纸的候选');
  const second = batch.getByRole('listitem').filter({ hasText: '2 号' });
  await expect(second).toContainText('1 句可能没唱准', SLOW);
  await second.getByRole('button', { name: '看每一句' }).click();
  const line = second.getByRole('button', { name: /生僻的字/ });
  await expect(line).toContainText('可能“生僻”听成“升起”');
  await expect(second.getByText('副歌')).toBeVisible();
  await line.click();
  await expect(second.getByRole('button', { name: '暂停信纸 2 号' })).toBeVisible();
  await expect(second.locator('li[aria-current]')).toHaveCount(1);
  // 放的时候每一帧最多画一次。以前会不停地重画，占满一个处理器。
  const drawn = await second.locator('.song-bars').evaluate(async (bars) => {
    let count = 0;
    const observer = new MutationObserver((changes) => {
      count += changes.length;
    });
    observer.observe(bars, { attributes: true });
    const from = performance.now();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    observer.disconnect();
    return (count / (performance.now() - from)) * 1000;
  });
  expect(drawn).toBeGreaterThan(5);
  expect(drawn).toBeLessThan(130);
  // 放另一首，这一首停下。
  await batch.getByRole('button', { name: '播放信纸 1 号' }).click();
  await expect(second.getByRole('button', { name: '播放信纸 2 号' })).toBeVisible();
  await batch.getByRole('button', { name: '暂停信纸 1 号' }).click();

  await second.getByRole('button', { name: '用这一首' }).click();
  await expect(second).toContainText('已经放进音乐');
  const library = region(page, '这部作品的音乐');
  await expect(library).toContainText('信纸 · 2 号');
  await library.getByRole('button', { name: '歌词和人声' }).click();
  await library.getByRole('button', { name: '分出人声和伴奏' }).click();
  await expect(library).toContainText('分好了人声', SLOW);
  await expect(library.getByRole('button', { name: '播放信纸 · 2 号的人声' })).toBeVisible();
  for (const theme of THEMES) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.reload();
    await expect(batch).toBeVisible();
    await button(page, '看每一句').first().click();
    await checkAccessibility(theme)(page, `音乐页，${theme}`);
  }
  // 窄的屏幕上下排，不用左右滚动。
  await page.setViewportSize({ width: 900, height: 900 });
  const isWide = await page.evaluate(() => {
    const scroll = document.querySelector('.page-scroll');
    return scroll ? scroll.scrollWidth > scroll.clientWidth : true;
  });
  expect(isWide).toBe(false);
});

test('音乐页选用的歌，成片页设成这一集的歌：和歌词一样的台词自动有时间；手动调过能照歌词重填', async ({
  page,
}) => {
  test.slow();
  const { shotId, episodeId, workId } = await openReadyShot(page, {
    ...{ name: '歌直接用', text: '晚风，绕过窗台。', durationMs: 4000 },
  });
  await page.goto(`/works/${workId}/music`);
  await writeSong(page, '信纸');
  await page.getByRole('radio', { name: '1', exact: true }).check();
  await button(page, '出 1 首').click();
  const first = region(page, '信纸的候选').getByRole('listitem').filter({ hasText: '1 号' });
  await first.getByRole('button', { name: '用这一首' }).click(SLOW);
  await expect(first).toContainText('已经放进音乐');

  await page.goto(`/episodes/${episodeId}/final`);
  const settings = page.getByRole('region', { name: '成片的设置' });
  await settings.getByRole('tab', { name: '音乐' }).click();
  const song = settings.locator('.final-music', { hasText: '信纸' });
  await expect(song).toContainText('对过歌词');
  await song.getByRole('radio').check();
  await settings.getByText('这一集的歌', { exact: true }).click();
  const line = settings.getByRole('group', { name: '晚风，绕过窗台。' });
  await expect(line.getByRole('switch')).toBeChecked();
  const from = line.getByLabel(/从歌的第几秒开始$/);
  const wanted = await from.inputValue();
  expect(Number(wanted)).toBeGreaterThan(0);
  const refill = settings.getByRole('button', { name: '照歌词的时间填 1 句' });
  await expect(refill).toHaveCount(0);
  await from.fill('0.1');
  await refill.click();
  await expect(from).toHaveValue(wanted);
  await checkAccessibility(await theme(page))(page, '成片：对过歌词的歌');
  await settings.getByRole('button', { name: '保存' }).click();
  await expect(settings.getByText('已保存')).toBeVisible();
  const { cut } = await (await page.request.get(`/api/episodes/${episodeId}/final`)).json();
  expect(cut).toMatchObject({
    music: { role: 'song' },
    lyrics: [{ startMs: Math.round(Number(wanted) * 1000) }],
  });
  // 在唱的人画面里看得见：写明拍不了和怎么办。
  await page.goto(`/shots/${shotId}`);
  await expect(page.getByText('画面里没有人在唱的，把这句改成画外音').first()).toBeVisible();
});

test('机器没开：写明怎样开；交了先排着，能不要；开好了自动做', async ({ page }) => {
  test.slow();
  await openMusic(page, '机器没开');
  await page.getByText('配乐，没有人声').click();
  await composer.turnOff();
  await page.reload();
  await page.getByText('配乐，没有人声').click();
  const form = region(page, '做一首');
  await expect(form).toContainText('“配乐机器”没有开');
  await expect(form).toContainText('deploy/music 里运行 ./up.sh');
  await field(page, '名字').fill('紧张');
  await field(page, '要什么样的').fill('tense low strings');
  await form.getByLabel('多少秒').fill('5');
  await page.getByRole('radio', { name: '2', exact: true }).check();
  await button(page, '出 2 段').click();
  const batch = region(page, '紧张的候选');
  await expect(batch.getByText('机器没开')).toHaveCount(2, SLOW);
  await expect(batch.getByText('最多等 30 分钟')).toHaveCount(2);
  await expect(batch.getByText('deploy/music')).toHaveCount(2);
  await batch.getByRole('button', { name: '不要这一段' }).first().click();
  await expect(batch.getByRole('listitem')).toHaveCount(1);
  // 后来又交了几批，还在等的那一批也不收起来。
  const workId = /works\/([^/]+)/.exec(page.url())?.[1];
  for (const name of ['清晨', '黄昏', '深夜']) {
    const added = await page.request.post(`/api/works/${workId}/music/pieces`, {
      headers: { origin: new URL(page.url()).origin },
      data: {
        ...{ requestId: crypto.randomUUID(), makes: 'score', model: 'self-hosted-stable-audio' },
        ...{ cents: 0, name, description: 'soft piano', seconds: 5, count: 1 },
      },
    });
    expect(added.status()).toBe(201);
  }
  await expect(region(page, '深夜的候选')).toBeVisible(SLOW);
  await expect(batch).toBeVisible();
  await composer.reconnect();
  await expect(batch.getByRole('button', { name: /^播放紧张/ })).toBeVisible(SLOW);
});

test('上传现成的歌：写上歌词，对好每一句', async ({ page }) => {
  await openMusic(page, '上传的歌');
  const library = region(page, '这部作品的音乐');
  await library.getByLabel('上传音乐').setInputFiles({
    name: '老歌.mp3',
    mimeType: 'audio/mpeg',
    buffer: await makeRecording({ format: 'mp3', seconds: 6 }),
  });
  await expect(library).toContainText('老歌');
  await library.getByRole('button', { name: '这是一首歌？' }).click();
  const listen = library.getByRole('button', { name: '对歌词，分出人声' });
  await expect(listen).toBeDisabled();
  await library.getByLabel('歌词', { exact: true }).fill(LYRICS);
  await listen.click();
  await expect(library).toContainText('分好了人声', SLOW);
  await expect(library.getByRole('button', { name: /^\d+:\d+ ?晚风绕过窗台/ })).toBeVisible();
});
