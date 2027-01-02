import { expect, type Locator, type Page, test } from '@playwright/test';
import { type MusicMachine, startMusicMachine } from '../test/support/music-machine.ts';
import { listeningFile, MV_SONG, makeSong } from '../test/support/mv.ts';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { inStudio, MV, MV_SONG_PORT } from './studios.ts';
import { answer, choose, signIn } from './support.ts';

/** MV：新建、选歌、照歌切，到整支预演跟着歌放。音乐机器是本机的假服务，交回来的是一首真的有声音的歌。 */
// 一台机器，按先后一条一条来；一条没过，别的照样测。
test.describe.configure({ mode: 'default' });
test.use({ ...inStudio(MV), viewport: { width: 1440, height: 900 } });
let machine: MusicMachine;
test.beforeAll(async () => {
  machine = await startMusicMachine('yue2', { port: MV_SONG_PORT });
  const { song, vocals } = await makeSong(MV_SONG);
  Object.assign(machine.state, { song, vocals, listening: listeningFile(MV_SONG) });
});
test.afterAll(() => machine.stop());

const SLOW = { timeout: 30_000 };
const SECTIONS: Record<string, string> = { Verse: '主歌', Chorus: '副歌', Outro: '尾奏' };
const LYRICS = MV_SONG.lines
  .map(([section, text], index) =>
    MV_SONG.lines[index - 1]?.[0] === section ? text : `[${SECTIONS[section]}]\n${text}`,
  )
  .join('\n');
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });
const track = (page: Page) => page.getByRole('region', { name: '照歌切的时间线' });
const cells = (page: Page) => track(page).getByRole('list', { name: '镜头' }).getByRole('button');
const line = (page: Page, before: number, after: number | string) =>
  track(page).getByRole('slider', { name: `镜头 ${before}和镜头 ${after}中间的切点` });
const secondsOf = async (slider: Locator) => Number(await slider.getAttribute('aria-valuenow'));
const saved = (page: Page) => expect(page.getByText('从头到尾接上了')).toBeVisible();

async function newMv(page: Page, name: string, from: '在这里出' | '上传现成的' = '在这里出') {
  await signIn(page);
  await connect(page);
  await page.getByRole('link', { name: '新建空白作品' }).click();
  await page.getByRole('radio', { name: 'MV' }).check({ force: true });
  await expect(page.getByLabel('横屏 16:9')).toBeChecked();
  await page.getByLabel('名称').fill(name);
  await page.getByRole('radio', { name: from }).check({ force: true });
  await button(page, /^建好，去/).click();
  await expect(page.getByRole('region', { name: '这支 MV 的歌' })).toContainText('还没有选');
}
/** 整套只有一台，接过了的再接一次会被拒绝，不要紧。 */
async function connect(page: Page) {
  const { url } = machine;
  await page.request.post(`${MV.url}/api/providers`, {
    headers: { origin: MV.url },
    data: {
      ...{ requestId: crypto.randomUUID(), name: '唱歌机器', protocol: 'self_hosted_yue2' },
      ...{ auth: 'none', baseUrl: url },
    },
  });
}
/** 上传一首，写上歌词，对好，就用它。 */
async function uploadSong(page: Page) {
  await page.getByLabel('上传音乐').setInputFiles({
    ...{ name: '海风电台.wav', mimeType: 'audio/wav', buffer: machine.state.song },
  });
  await button(page, '用这首拍').click(SLOW);
  const song = page.getByRole('region', { name: '这支 MV 的歌' });
  await expect(song).toContainText('还没有对歌词');
  await page
    .getByRole('region', { name: '这部作品的音乐' })
    .getByRole('textbox', { name: '歌词' })
    .fill(LYRICS);
  await button(page, '对歌词，分出人声').click();
  await expect(song).toContainText('每句的时间对好了', SLOW);
}
async function firstCut(page: Page) {
  await page.getByRole('link', { name: '去照歌切' }).click();
  await button(page, '照歌词先切一版').click();
  await expect(cells(page).first()).toBeVisible();
  await saved(page);
}

test('新建 MV：步骤是歌、照歌切、设定、拍、成片，没有剧本；出一首、选它，就能照着切', async ({
  page,
}) => {
  test.slow();
  await newMv(page, '第一支');
  const steps = page.getByRole('navigation', { name: '这一集的步骤' });
  await expect(steps).toContainText(/画布.*歌.*照歌切.*设定.*拍.*成片/);
  await expect(steps).not.toContainText('剧本');
  await expect(steps.getByRole('button', { name: /照歌切.*先在“歌”里选一首/ })).toBeVisible();
  await expect(page.getByText('第 1 集')).toHaveCount(0);
  await expect(page.getByText('配乐，没有人声')).toHaveCount(0);
  await page.getByRole('textbox', { name: '名字' }).fill('海风电台');
  await page.getByRole('textbox', { name: '歌词' }).fill(LYRICS);
  await page.getByRole('textbox', { name: '风格' }).fill('Mandarin city pop, 84 BPM');
  await page.getByRole('radio', { name: '1', exact: true }).check({ force: true });
  await button(page, /^出 1 首/).click();
  await button(page, '用 1 号拍').click(SLOW);
  await expect(page.getByRole('region', { name: '这支 MV 的歌' })).toContainText('海风电台 · 1 号');
  await firstCut(page);
  await expect(steps.getByRole('link', { name: /照歌切/ })).toContainText('12');
  await expect(track(page)).toContainText(/前奏.*主歌.*副歌.*尾奏/);
  await expect(track(page)).toContainText('旧收音机还在窗边转');

  // 首页、画布和列表都按歌的段落，不说第几集、第几场。
  await steps.getByRole('link', { name: '画布' }).click();
  await expect(page.getByRole('region', { name: '副歌' })).toBeVisible();
  await expect(page.getByText('还没有剧本')).toHaveCount(0);
  await steps.getByRole('link', { name: /^拍/ }).click();
  const list = page.getByRole('navigation', { name: '这一集的镜头' });
  await expect(list.getByRole('heading', { name: '主歌' })).toBeVisible();
  await expect(list.getByRole('button', { name: '新建一场' })).toHaveCount(0);
  await expect(page.getByLabel('时长（秒）')).toHaveCount(0);
  await expect(page.getByText('唱的词在歌里，这里不写台词')).toBeVisible();
  await page.goto('/works');
  const card = page.getByRole('region', { name: '接着上次做' });
  await expect(card.getByRole('heading', { name: 'MV' })).toBeVisible();
});

test('挪切点：拖着会吸到小节线，按住 Alt 不吸；键盘一次一帧；只动左右两个；能撤销', async ({
  page,
}) => {
  test.slow();
  await newMv(page, '挪切点', '上传现成的');
  await uploadSong(page);
  await firstCut(page);
  const lengths = async () =>
    await cells(page).evaluateAll((all) => all.map((one) => one.textContent ?? ''));
  const before = await lengths();
  await cells(page).nth(5).click();
  await expect(page.getByRole('heading', { name: '镜头 6' })).toBeVisible();
  const slider = line(page, 6, 7);
  const from = await secondsOf(slider);
  const box = (await slider.boundingBox()) as { x: number; y: number; height: number };
  const pxPerSecond = ((await track(page).locator('.cut-lanes').boundingBox())?.width ?? 0) / 64.3;
  const start = [box.x + 12, box.y + box.height / 2] as const;

  // 拖到它旁边两个像素的地方。第 12 小节的开头，在两句中间空着的地方。
  const bar = 11 * (60 / 84) * 4;
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(start[0] + (bar - from) * pxPerSecond + 2, start[1], { steps: 8 });
  await expect(slider).toContainText('小节的开头');
  await page.mouse.up();
  await saved(page);
  expect(Math.abs((await secondsOf(slider)) - bar)).toBeLessThan(0.02);
  const after = await lengths();
  // 别的镜头一个都没有变。
  expect(after.toSpliced(5, 2)).toEqual(before.toSpliced(5, 2));

  await slider.focus();
  const at = await secondsOf(slider);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  // 平常一秒 25 帧，先到最近的一帧，所以最多差一帧。
  expect(Math.abs((await secondsOf(slider)) - at - 0.12)).toBeLessThan(0.041);
  await saved(page);
  await page.keyboard.press('PageUp');
  expect(Math.abs((await secondsOf(slider)) - at)).toBeLessThan(0.002);
  await saved(page);
  // 连着按的几下算一次。
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => secondsOf(slider)).toBeGreaterThan(at + 0.05);
  await saved(page);
  await button(page, '撤销').click();
  await expect.poll(() => secondsOf(slider)).toBeCloseTo(at, 2);
  await button(page, '撤销').click();
  await expect.poll(() => secondsOf(slider)).toBeCloseTo(from, 2);
  await expect(button(page, '撤销')).toBeDisabled();
  await page.reload();
  expect(await secondsOf(line(page, 6, 7))).toBeCloseTo(from, 2);

  // 按着 Alt，停在放开的地方。
  await cells(page).nth(5).click();
  await page.keyboard.down('Alt');
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(start[0] + (bar - from) * pxPerSecond + 3, start[1], { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await saved(page);
  expect(Math.abs((await secondsOf(line(page, 6, 7))) - bar)).toBeGreaterThan(0.04);
});

test('拆开、合起来、写画面、换谁在唱；别处先改过的写明白，换成最新的；没收到回答再试一次不会做两遍', async ({
  page,
}) => {
  test.slow();
  await newMv(page, '拆和合', '上传现成的');
  await uploadSong(page);
  await firstCut(page);
  const count = await cells(page).count();
  await cells(page).nth(3).click();
  await button(page, '从中间拆开').click();
  await expect(cells(page)).toHaveCount(count + 1);
  await saved(page);
  const inspector = page.getByRole('region', { name: '选中的镜头' });
  await expect(inspector.getByRole('heading')).toHaveText(`镜头 ${count + 1}`);

  await button(page, '写画面').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('画面和动作').fill('她转过身，看向远处的灯塔');
  await choose(dialog.getByRole('combobox', { name: '景别' }), '近景');
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(inspector).toContainText('她转过身，看向远处的灯塔');

  await cells(page).nth(3).click();
  await button(page, '和下一个合起来').click();
  await expect(cells(page)).toHaveCount(count);
  await saved(page);
  await button(page, '撤销').click();
  await expect(cells(page)).toHaveCount(count + 1);
  await cells(page).nth(4).click();
  // 放回来的还是原来的编号和画面。
  await expect(inspector.getByRole('heading')).toHaveText(`镜头 ${count + 1}`);
  await expect(inspector).toContainText('她转过身，看向远处的灯塔');

  // 没有人物时说去哪里建，建好回来就能选。
  await inspector.getByRole('link', { name: '去新建唱歌的人' }).click();
  await page.getByLabel('称呼').fill('夏禾');
  await button(page, '新建').click();
  await expect(page.getByRole('heading', { name: '夏禾' })).toBeVisible();
  await page.getByRole('link', { name: /照歌切/ }).click();
  await cells(page).nth(4).click();
  await choose(inspector.getByRole('combobox', { name: '谁在唱' }), '夏禾');
  await saved(page);
  await expect(page.getByText('唱的 1 个', { exact: true })).toBeVisible();
  await expect(cells(page).nth(4)).toContainText('在唱');

  // 第一次没收到回答，其实已经存上了。
  let lost = false;
  await page.route('**/song-cut', async (route) => {
    if (route.request().method() !== 'POST' || lost) return route.fallback();
    lost = true;
    await route.fetch();
    await route.abort();
  });
  await cells(page).nth(0).click();
  await button(page, '从中间拆开').click();
  await expect(page.getByText('不确定有没有存上')).toBeVisible();
  await button(page, '再试一次').click();
  await saved(page);
  await expect(cells(page)).toHaveCount(count + 2);
  await page.unroute('**/song-cut');
  // 撤销的还是第一次之前的那一版。
  await button(page, '撤销').click();
  await expect(cells(page)).toHaveCount(count + 1);
  await saved(page);

  // 别处刚改过，这里还照着旧的：不盖掉，说一声。
  const api = `${MV.url}/api/episodes/${/episodes\/([\w-]+)/.exec(page.url())?.[1]}/song-cut`;
  await page.route('**/song-cut', async (route) => {
    if (route.request().method() === 'POST') return route.fallback();
    await new Promise(() => {});
  });
  const now = await (await page.request.get(api)).json();
  const shots = now.shots.slice(0, 3).map((one: Record<string, unknown>) => ({
    ...{ id: one.id, startMs: one.startMs, singerId: one.singerId, locationId: one.locationId },
  }));
  const removes = now.shots.slice(3).map(({ id, seen }: Record<string, unknown>) => ({ id, seen }));
  const other = {
    ...{ version: now.version, saveId: crypto.randomUUID(), musicId: now.song.musicId },
    removes,
  };
  const written = await page.request.post(api, {
    headers: { origin: MV.url },
    data: { ...other, shots },
  });
  expect(written.ok()).toBe(true);
  await cells(page).last().click();
  await button(page, '从中间拆开').click();
  await expect(page.getByText('切点刚在别处改过')).toBeVisible();
  await expect(cells(page)).toHaveCount(3);
  await expect(button(page, '撤销')).toBeDisabled();
});

test('正改着的时候别处加了镜头：不悄悄盖掉；撤销会去掉别处写过的镜头时先问', async ({ page }) => {
  test.slow();
  await newMv(page, '一起改', '上传现成的');
  await uploadSong(page);
  await firstCut(page);
  const url = `${MV.url}/api/episodes/${/episodes\/([\w-]+)/.exec(page.url())?.[1]}/song-cut`;
  const read = async () => (await page.request.get(url)).json();
  /** agent 在最后加一个写好画面的镜头。 */
  const addElsewhere = async (action: string) => {
    const now = await read();
    const last = now.shots.at(-1);
    const shots = now.shots.map((one: Record<string, unknown>) => ({
      ...{ id: one.id, startMs: one.startMs, singerId: one.singerId, locationId: one.locationId },
    }));
    const startMs = Math.round((last.startMs + last.endMs) / 2);
    const added = { id: crypto.randomUUID(), startMs, singerId: null, locationId: null };
    const response = await page.request.post(url, {
      headers: { origin: MV.url },
      data: {
        ...{ version: now.version, saveId: crypto.randomUUID(), musicId: now.song.musicId },
        ...{ shots: [...shots, { ...added, content: { action } }], removes: [] },
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  const actions = async () =>
    (await read()).shots.map(({ action }: { action: string }) => action).join();
  const count = await cells(page).count();

  // 按着方向键，还没有停下来存。页面自己已经读到了别处加的那一个。
  await cells(page).nth(1).click();
  await line(page, 2, 3).focus();
  await page.keyboard.press('ArrowRight');
  const pressing = setInterval(() => void page.keyboard.press('ArrowRight').catch(() => {}), 150);
  await addElsewhere('灯塔亮了');
  await page.waitForTimeout(1500);
  clearInterval(pressing);
  await expect(page.getByText('切点刚在别处改过')).toBeVisible();
  await expect(cells(page)).toHaveCount(count + 1);
  expect(await actions()).toContain('灯塔亮了');

  // 确认框开着的时候。
  await button(page, '重新切一版…').click();
  await addElsewhere('海鸥飞过');
  await page.waitForTimeout(1000);
  await answer(page, '重新切一版？', '重新切');
  await expect(page.getByText('切点刚在别处改过')).toBeVisible();
  await expect(cells(page)).toHaveCount(count + 2);
  expect(await actions()).toContain('海鸥飞过');

  // 拆出来的镜头在别处写了画面，撤销会去掉它，先问。
  await cells(page).nth(0).click();
  await button(page, '从中间拆开').click();
  await expect(cells(page)).toHaveCount(count + 3);
  await saved(page);
  const split = (await read()).shots[1];
  await page.request.patch(`${MV.url}/api/shots/${split.id}`, {
    headers: { origin: MV.url },
    data: { version: split.version, saveId: crypto.randomUUID(), action: '另一个窗口写的' },
  });
  await cells(page).nth(1).click();
  await expect(page.getByRole('region', { name: '选中的镜头' })).toContainText('另一个窗口写的');
  await button(page, '撤销').click();
  await answer(page, '撤销这一步？', '取消');
  await expect(cells(page)).toHaveCount(count + 3);
  await button(page, '撤销').click();
  await answer(page, '撤销这一步？', '仍然撤销');
  await expect(cells(page)).toHaveCount(count + 2);
});

test('整支预演跟着歌放：没有拍也听得到歌，唱到哪句出哪句字幕；换一首歌先问，切点跟着挪', async ({
  page,
}) => {
  test.slow();
  await newMv(page, '跟着歌放', '上传现成的');
  await uploadSong(page);
  await firstCut(page);
  const preview = page.getByRole('region', { name: '整支预演' });
  // 从第一句前面一点放起，唱到的时候字幕要出来。
  await track(page).getByText('我把频道调到你那端').click();
  await preview.getByRole('button', { name: '播放' }).click();
  await expect(preview).toContainText('我把频道调到你那端', SLOW);
  await expect(track(page).getByRole('button', { pressed: true })).toHaveCount(1);
  await preview.getByRole('button', { name: '暂停' }).click();
  await page.keyboard.press('Home');

  await page.getByRole('link', { name: /^歌/ }).click();
  await page.getByLabel('上传音乐').setInputFiles({
    ...{ name: '第二版.wav', mimeType: 'audio/wav', buffer: machine.state.song },
  });
  await button(page, '用这首拍').click(SLOW);
  // 新传的还没有对过歌词，写明会差多少。
  await answer(page, '这一首还没有对过歌词', '取消');
  await expect(page.getByRole('region', { name: '这支 MV 的歌' })).toContainText('海风电台');
  await button(page, '用这首拍').click();
  await answer(page, '这一首还没有对过歌词', '换歌');
  const song = page.getByRole('region', { name: '这支 MV 的歌' });
  await expect(song).toContainText('第二版');
  await expect(song).toContainText('还没有对歌词');
  // 选错了能换回去，再换过来也不用从头来。
  await expect(song).toContainText('只按长短挪的');
  await song.getByRole('button', { name: '换回“海风电台”' }).click();
  await expect(song).toContainText('每句的时间对好了');
  await song.getByRole('button', { name: '换回“第二版”' }).click();
  await expect(song).toContainText('还没有对歌词');
  // 成片页不能换歌，说得出去哪里。
  await page.getByRole('link', { name: '成片' }).click();
  await page.getByRole('tab', { name: '音乐' }).click();
  await expect(page.getByText('整支照着这首歌，从头放到尾')).toBeVisible();
  await expect(page.getByText('从几时到几时由歌里的切点定')).toBeHidden();
});

test('听着改一句几时唱：在“歌”那一步改，照歌切和字幕跟着变', async ({ page }) => {
  test.slow();
  await newMv(page, '改一句', '上传现成的');
  await uploadSong(page);
  const library = page.getByRole('region', { name: '这部作品的音乐' });
  const open = library.getByRole('button', { name: '歌词和人声' });
  if (await open.isVisible()) await open.click();
  await library.getByRole('button', { name: '改“我把频道调到你那端”几时唱' }).click();
  await library.getByLabel('从第几秒开始唱').fill('15.5');
  await library.getByRole('button', { name: '保存', exact: true }).click();
  await expect(library.getByLabel('从第几秒开始唱')).toHaveCount(0);
  await expect(library.getByText('0:15').first()).toBeVisible();
  await firstCut(page);
  const url = `${MV.url}/api/episodes/${/episodes\/([\w-]+)/.exec(page.url())?.[1]}/song-cut`;
  const { song } = await (await page.request.get(url)).json();
  expect(song.timing.lines[1]).toMatchObject({ startMs: 15_500, endMs: 19_900 });
});

test('新页面在两种颜色和窄一点的窗口里都看得清、用得了', async ({ page }) => {
  test.slow();
  await newMv(page, '颜色', '上传现成的');
  await uploadSong(page);
  await firstCut(page);
  await cells(page).nth(4).click();
  const cut = page.url();
  for (const theme of THEMES) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.goto(cut);
    await saved(page);
    await line(page, 5, 6).focus();
    await checkAccessibility(theme)(page, `照歌切，${theme}`);
    await page.goto('/works/new');
    await page.getByRole('radio', { name: 'MV' }).check({ force: true });
    await checkAccessibility(theme)(page, `新建 MV，${theme}`);
  }
  await page.setViewportSize({ width: 1180, height: 720 });
  await page.goto(cut);
  await saved(page);
  for (const one of [button(page, '撤销'), button(page, '和下一个合起来'), cells(page).nth(4)]) {
    await one.scrollIntoViewIfNeeded();
    await expect(one).toBeInViewport();
  }
  // 画面没有被挤没。
  const stage = await page.locator('.preview-stage').boundingBox();
  expect(stage?.height).toBeGreaterThan(150);
});
