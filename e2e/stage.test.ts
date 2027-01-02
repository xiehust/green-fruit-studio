import type { Stage } from '@green-fruit/shared';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { choose, openReadyShot, save, savePreviz, shotList, stayBehind } from './support.ts';

/** 一场三个镜头，两个人：都在的，只写了阿栀的，只写了陆沉的。 */
async function openStage(page: Page, name: string) {
  const story = await openReadyShot(page, { name });
  const { create, change, workId, sceneId, shotId, characterId, lookId } = story;
  const other = await create(`/api/works/${workId}/characters`, {
    name: '陆沉',
    appearance: '黑色短发',
  });
  const otherLook = await create(`/api/characters/${other.id}/looks`, {
    name: '大衣',
    description: '深蓝色长大衣',
  });
  const a = { characterId, lookId };
  const b = { characterId: other.id, lookId: otherLook.id };
  const { version } = await (await page.request.get(`/api/shots/${shotId}`)).json();
  await change(`/api/shots/${shotId}`, version, { cast: [a, b], size: 'wide' });
  for (const [cast, size] of [
    [[a], 'medium_close'],
    [[b], 'close'],
  ] as const) {
    const shot = await create(`/api/scenes/${sceneId}/shots`, {});
    await change(`/api/shots/${shot.id}`, 1, { cast, size, action: '看着对方' });
  }
  await page.reload();
  await shotList(page).getByRole('link', { name: '第 1 场的舞台' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('第 1 场 · 旧站台 · 雨夜的舞台');
  const read = async () =>
    (await (await page.request.get(`/api/scenes/${sceneId}/stage`)).json()) as Stage;
  return { ...story, otherId: other.id as string, read };
}

const still = (page: Page, number: number) =>
  page.getByRole('img', { name: `镜头 ${number} 开场的站位图` });
/** 图上每种颜色的小人横着在哪里，0 到 1；没有时是 null。阿栀是卡其色，陆沉是藏青色。 */
const whereIs = (canvas: Locator) =>
  canvas.evaluate((element) => {
    const { width, height } = element as HTMLCanvasElement;
    const context = (element as HTMLCanvasElement).getContext('2d');
    const data = context?.getImageData(0, 0, width, height).data ?? [];
    const found = { tan: [0, 0], navy: [0, 0] };
    for (let at = 0; at < data.length; at += 4) {
      const [r = 0, b = 0] = [data[at], data[at + 2]];
      const kind = r > b + 40 ? found.tan : b > r + 25 ? found.navy : null;
      if (!kind) continue;
      kind[0] = (kind[0] ?? 0) + 1;
      kind[1] = (kind[1] ?? 0) + ((at / 4) % width) / width;
    }
    const middle = ([count = 0, sum = 0]: number[]) => (count > 100 ? sum / count : null);
    return { tan: middle(found.tan), navy: middle(found.navy) };
  });
/** 整场一排里的一个镜头。 */
const tile = (page: Page, number: number) =>
  page
    .getByRole('list', { name: '整场的站位图' })
    .getByRole('button', { name: new RegExp(`^镜头 ${number} `) });
/** 站位图下面写着发不发给模型的那几句。 */
const sent = (page: Page) => page.locator('.stand-sent');
const drawn = (canvas: Locator) => canvas.evaluate((one) => Number(one.dataset.drawn ?? 0));

async function drag(page: Page, target: Locator, x: number, y: number) {
  const box = await target.boundingBox();
  if (!box) throw new Error('看不到要拖的');
  const [left, top] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(left, top);
  await page.mouse.down();
  await page.mouse.move(left + x / 2, top + y / 2, { steps: 4 });
  await page.mouse.move(left + x, top + y, { steps: 4 });
  await page.mouse.up();
}

test('拖人，站位图马上跟着变；保存之后重新打开还在，开场站位也写好了', async ({ page }) => {
  const { read, shotId } = await openStage(page, '舞台');
  await expect(page.getByText('现在是程序先排的')).toBeVisible();
  await expect.poll(async () => (await whereIs(still(page, 1))).tan).toBeLessThan(0.5);
  await expect.poll(async () => (await whereIs(still(page, 1))).navy).toBeGreaterThan(0.5);
  await expect(page.getByRole('list', { name: '画面里从左到右' })).toHaveText(/阿栀.*陆沉/);

  // 把阿栀拖到陆沉右边。还没有保存，图已经变了。
  const person = page.getByRole('slider', { name: '阿栀的位置' });
  const [at, other] = await Promise.all([
    person.boundingBox(),
    page.getByRole('slider', { name: '陆沉的位置' }).boundingBox(),
  ]);
  await drag(page, person, 2 * ((other?.x ?? 0) - (at?.x ?? 0)), 0);
  await expect.poll(async () => (await whereIs(still(page, 1))).navy).toBeLessThan(0.5);
  await expect(page.getByRole('list', { name: '画面里从左到右' })).toHaveText(/陆沉.*阿栀/);
  expect((await read()).arranged).toBe(false);
  // 箭头往上拖是背对正面，机位往左拖是从左边拍。
  await drag(page, page.locator('.stand-arrow').first(), -22, -40);
  await expect(page.getByRole('group', { name: '阿栀' })).toContainText('背对正面');
  await drag(page, page.getByRole('slider', { name: '镜头 1 的机位' }), -60, 0);
  await expect(page.getByRole('slider', { name: '镜头 1 的机位' })).toHaveAttribute(
    'aria-valuetext',
    /^左边/,
  );

  await save(page);
  await expect(page.getByText('镜头 1、2、3 的“开场站位”也跟着写好了')).toBeVisible();
  const stored = await read();
  expect(stored.arranged).toBe(true);
  await page.reload();
  await expect.poll(async () => (await whereIs(still(page, 1))).navy).toBeLessThan(0.5);
  const shot = await (await page.request.get(`/api/shots/${shotId}`)).json();
  expect(shot.segment.blocking).toMatch(/^陆沉在/);
});

test('只有一个人出场的镜头：图上只画他，同场的人在俯视图里照样能摆，别的镜头跟着变；写明图不发给模型', async ({
  page,
}) => {
  const { read } = await openStage(page, '舞台出场');
  await expect(sent(page)).toContainText('这张图只给你看，不会发给模型。');
  await expect(sent(page)).toContainText('“开场站位”还是空的');
  await tile(page, 2).click();
  await expect.poll(async () => (await whereIs(still(page, 2))).tan).not.toBeNull();
  // 拉远、对着中间：陆沉也在镜头照得到的地方，照样不画。
  await page.getByRole('group', { name: '陆沉' }).getByLabel('镜头对着他').check();
  await page.getByRole('slider', { name: '远近' }).focus();
  for (let step = 0; step < 5; step += 1) await page.keyboard.press('PageUp');
  await expect(page.getByText('陆沉也站在镜头照得到的地方')).toBeVisible();
  const before = await drawn(still(page, 2));
  await expect.poll(async () => (await whereIs(still(page, 2))).tan).not.toBeNull();
  expect((await whereIs(still(page, 2))).navy).toBeNull();
  await expect(page.getByRole('list', { name: '画面里从左到右' })).toHaveText(/^阿栀[^陆]*$/);

  const person = page.getByRole('slider', { name: '陆沉的位置' });
  await expect(person).toContainText('陆沉（没出场）');
  await expect(page.getByRole('group', { name: '陆沉' })).toContainText('站位图上不画');
  const was = (await read()).people[1];
  // 点了下面的镜头，页面滚下去了。
  await person.scrollIntoViewIfNeeded();
  await drag(page, person, 50, 0);
  await expect.poll(() => drawn(still(page, 2))).toBeGreaterThan(before);
  expect((await whereIs(still(page, 2))).navy).toBeNull();
  await expect(sent(page)).toContainText('没有保存的不算');
  await save(page);
  await expect(page.getByText('已保存')).toBeVisible();
  const stored = await read();
  expect(stored.people[1]?.x).toBeGreaterThan(was?.x ?? 0);
  expect(stored.people).toHaveLength(2);
  // 存好之后，发给模型的就是那一句，只说出场的人。
  await expect(sent(page)).toContainText(/站位只用“开场站位”这句话告诉它：“阿栀在[^；陆]*”/);
  await expect(sent(page)).not.toContainText('没有保存的不算');
  // 两个人都出场的镜头里他还在。
  await tile(page, 1).click();
  await expect.poll(async () => (await whereIs(still(page, 1))).navy).not.toBeNull();
});

test('只用键盘：走一步、转身、换姿势、挪机位；放弃的时候会先问', async ({ page }) => {
  const { read } = await openStage(page, '舞台键盘');
  const actor = page.getByRole('group', { name: '陆沉' });
  const before = await read();
  await page.getByRole('slider', { name: '陆沉的位置' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await actor.getByRole('slider', { name: '朝向' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('slider', { name: '从哪边拍' }).focus();
  await page.keyboard.press('ArrowRight');
  await choose(actor.getByRole('combobox', { name: '姿势' }), '坐着');
  await choose(actor.getByRole('combobox', { name: '手里拿着' }), '长棍');
  await save(page);
  await expect(page.getByText('已保存')).toBeVisible();
  const after = await read();
  const [old, now] = [before.people[1], after.people[1]];
  expect(now?.x).toBeCloseTo((old?.x ?? 0) + 0.1);
  expect(now?.z).toBeCloseTo((old?.z ?? 0) + 0.5);
  expect(now?.facing).toBe(185);
  expect(after.shots[0]?.camera.angle).toBe((before.shots[0]?.camera.angle ?? 0) + 1);
  expect(after.shots[0]?.actors).toEqual([
    { characterId: now?.characterId, pose: 'sit', item: 'staff' },
  ]);
  // 没有动过的人和镜头不变。
  expect([after.people[0], after.shots[1]]).toEqual([before.people[0], before.shots[1]]);

  // 换着看别的镜头不用先保存，离开这一页才问。
  await page.getByRole('textbox', { name: '想怎么站' }).fill('陆沉坐着');
  await tile(page, 2).click();
  await expect(still(page, 2)).toBeVisible();
  await shotList(page)
    .getByRole('link', { name: /^镜头 1 / })
    .click();
  await expect(page.getByRole('alertdialog')).toContainText('有未保存的修改');
  await page.getByRole('button', { name: '留在这里' }).click();
  await expect(page.getByRole('textbox', { name: '想怎么站' })).toHaveValue('陆沉坐着');
});

test('越了轴、照得到没写出场的人，都说明；点一下就能写成不在', async ({ page }) => {
  const { read, change, shotId } = await openStage(page, '舞台提醒');
  await tile(page, 3).click();
  const actor = page.getByRole('group', { name: '阿栀' });
  await actor.getByLabel('镜头对着他').check();
  // 绕到背后去。
  const angle = page.getByRole('slider', { name: '从哪边拍' });
  await angle.focus();
  await page.keyboard.press('Home');
  await page.getByRole('slider', { name: '远近' }).focus();
  for (let step = 0; step < 5; step += 1) await page.keyboard.press('PageUp');
  // 出场里只有陆沉：图上、图例里都没有阿栀，另外提醒他也在镜头照得到的地方。
  await expect(page.getByText('阿栀也站在镜头照得到的地方')).toBeVisible();
  await expect.poll(async () => (await whereIs(still(page, 3))).navy).not.toBeNull();
  expect((await whereIs(still(page, 3))).tan).toBeNull();
  await expect(page.getByRole('list', { name: '画面里从左到右' })).toHaveText(/^陆沉[^阿]*$/);
  await expect(page.getByText('机位过了轴线')).toHaveCount(0);
  // 加进出场就画出来，左右反了也说。
  const added = (await read()).infos[2]?.shotId ?? '';
  const shot = await (await page.request.get(`/api/shots/${added}`)).json();
  const first = await (await page.request.get(`/api/shots/${shotId}`)).json();
  await change(`/api/shots/${added}`, shot.version, { cast: first.cast });
  await expect.poll(async () => (await whereIs(still(page, 3))).tan).not.toBeNull();
  await expect(page.getByText('机位过了轴线：镜头 1 里阿栀在陆沉左边')).toBeVisible();
  const again = await (await page.request.get(`/api/shots/${added}`)).json();
  await change(`/api/shots/${added}`, again.version, { cast: shot.cast });
  await expect(page.getByText('阿栀也站在镜头照得到的地方')).toBeVisible();
  await expect(tile(page, 3).and(page.getByRole('button', { name: /有要留意的$/ }))).toBeVisible();
  await page.getByRole('button', { name: '这个镜头里他不在' }).click();
  await expect(page.getByText('阿栀也站在镜头照得到的地方')).toHaveCount(0);
  await expect.poll(async () => (await whereIs(still(page, 3))).tan).toBeNull();
  await save(page);
  await expect(page.getByText('已保存')).toBeVisible();
  expect((await read()).shots[2]?.actors).toMatchObject([{ away: true }]);
});

test('别处摆过：没有写到一半的直接换上；写到一半的保存时说明，留着自己的再存', async ({ page }) => {
  const { read, change, sceneId, characterId, otherId } = await openStage(page, '舞台两处');
  const [a, b] = (await read()).people;
  const url = `/api/scenes/${sceneId}/stage`;
  const before = await drawn(still(page, 1));
  await change(url, 1, { people: [{ ...a, x: 2 }] });
  await expect.poll(async () => (await whereIs(still(page, 1))).tan).toBeGreaterThan(0.5);
  expect(await drawn(still(page, 1))).toBeGreaterThan(before);

  await page.getByRole('slider', { name: '陆沉的位置' }).focus();
  await page.keyboard.press('ArrowUp');
  await change(url, 2, { people: [{ ...a, x: -2 }] });
  await save(page);
  await expect(page.getByText('别人刚改过，你的修改还没有保存')).toBeInViewport();
  await page.getByRole('button', { name: '保留我的修改，继续编辑' }).click();
  await save(page);
  await expect(page.getByText('已保存')).toBeVisible();
  const { people } = await read();
  expect(people.find((one) => one.characterId === characterId)?.x).toBe(-2);
  expect(people.find((one) => one.characterId === otherId)?.z).toBeCloseTo((b?.z ?? 0) - 0.1);
});

test('拖错了能一步步撤回，也能全部放弃；拖出图外停在边上', async ({ page }) => {
  const { read } = await openStage(page, '舞台撤回');
  const before = await read();
  const undo = page.getByRole('button', { name: '撤回上一步' });
  await expect(undo).toBeDisabled();
  const person = page.getByRole('slider', { name: '阿栀的位置' });
  const at = () => person.getAttribute('aria-valuetext');
  const start = await at();
  await drag(page, person, 40, 0);
  const moved = await at();
  expect(moved).not.toBe(start);
  // 一直拖到图外面去。
  await drag(page, person, 0, -900);
  const far = Number(/前后 (-?[\d.]+)/.exec((await at()) ?? '')?.[1]);
  expect(far).toBeGreaterThan(-4);
  await undo.click();
  expect(await at()).toBe(moved);
  await page.keyboard.press('Control+z');
  expect(await at()).toBe(start);
  await expect(undo).toBeDisabled();

  await drag(page, person, 40, 0);
  await page.getByRole('button', { name: '放弃没保存的' }).click();
  expect(await at()).toBe(start);
  await expect(page.getByText('有未保存的修改')).toHaveCount(0);
  expect((await read()).version).toBe(before.version);
});

test('正面的机位往外拖，越拖越远', async ({ page }) => {
  await openStage(page, '舞台机位');
  const camera = page.getByRole('slider', { name: '镜头 1 的机位' });
  const far = async () =>
    Number(/([\d.]+) 米远/.exec((await camera.getAttribute('aria-valuetext')) ?? '')?.[1]);
  let last = await far();
  for (let round = 0; round < 3; round += 1) {
    await drag(page, camera, 0, 25);
    const now = await far();
    expect(now).toBeGreaterThan(last + 0.2);
    last = now;
  }
  // 拖出图外、还没有松手的时候，也看得到它。
  const box = await camera.boundingBox();
  const map = await page.locator('.stand-top').boundingBox();
  if (!box || !map) throw new Error('看不到机位');
  const bottom = map.y + map.height;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, bottom + 40, { steps: 5 });
  const now = await camera.boundingBox();
  expect(now?.y).toBeLessThan(bottom - 5);
  expect(await far()).toBeGreaterThan(last + 0.5);
  await page.mouse.up();
});

test('镜头页上拖好的站位不换；后来加的镜头提醒一声，点一下写好；有白模的写明照白模拍', async ({
  page,
}) => {
  const { read, create, change, sceneId, shotId, characterId, lookId } = await openStage(
    page,
    '舞台站位',
  );
  const shots = (await read()).infos;
  const read_ = async (id: string) => (await page.request.get(`/api/shots/${id}`)).json();
  const own = '阿栀在最右边，面向镜头。';
  const { segment } = await read_(shots[1]?.shotId ?? '');
  await change(`/api/segments/${segment.id}`, segment.version, { blocking: own });
  await page.getByRole('slider', { name: '陆沉的位置' }).focus();
  await page.keyboard.press('ArrowRight');
  await save(page);
  await expect(page.getByText('镜头 2 的“开场站位”没有换：是你自己写的')).toBeVisible();
  expect((await read_(shots[1]?.shotId ?? '')).segment.blocking).toBe(own);

  const added = await create(`/api/scenes/${sceneId}/shots`, {});
  await change(`/api/shots/${added.id}`, 1, { cast: [{ characterId, lookId }] });
  await expect(page.getByText('镜头 4 的“开场站位”和舞台对不上')).toBeVisible();
  await page.getByRole('button', { name: '照舞台写好' }).click();
  await expect(page.getByText('镜头 4 的“开场站位”和舞台对不上')).toHaveCount(0);
  expect((await read_(added.id)).segment.blocking).toMatch(/^阿栀在/);

  await expect(page.getByText('这个镜头有白模')).toHaveCount(0);
  await savePreviz(
    page,
    shotId,
    "person('阿栀', { at: [0, 0] }); camera(1, { look: [0, 1, 0], distance: 4 })",
  );
  await expect(page.getByText('这个镜头有白模')).toHaveCount(0);
  // 平常的模型照不了白模，仍然发那句站位；换成能照的，就写明照白模。
  await expect(sent(page)).toContainText('站位只用“开场站位”这句话告诉它');
  const { segment: first } = await read_(shotId);
  const chosen = await page.request.post(`/api/segments/${first.id}/video-model`, {
    headers: { origin: new URL(page.url()).origin },
    data: { videoModel: 'simulated:magi-2', replaces: null },
  });
  expect(chosen.ok(), await chosen.text()).toBe(true);
  await expect(sent(page)).toContainText('这一段照白模拍，站位照白模');
  await expect(page.getByText('这个镜头有白模，拍的时候照白模')).toBeVisible();
});

test('窄的窗口：拖俯视图的时候，站位图一直看得见', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await openStage(page, '舞台窄');
  const person = page.getByRole('slider', { name: '阿栀的位置' });
  await person.scrollIntoViewIfNeeded();
  await expect(still(page, 1)).toBeInViewport({ ratio: 0.95 });
  await expect(person).toBeInViewport({ ratio: 1 });
  const before = await drawn(still(page, 1));
  await drag(page, person, 30, 0);
  await expect.poll(() => drawn(still(page, 1))).toBeGreaterThan(before);
});

test('没有镜头时说明先做什么，没有人的能定机位；两种颜色都看得清', async ({ page }) => {
  await stayBehind(page);
  const { create, episodeId, locationId } = await openStage(page, '舞台样子');
  await expect.poll(() => drawn(still(page, 1))).toBeGreaterThan(0);
  // 没有接上图片机器：说清楚，不给出图的按钮，摆舞台照样能用。
  await expect(page.getByText('还没有接上自己部署的图片机器')).toBeVisible();
  await expect(page.getByRole('button', { name: /出没有的|出开场图|出空景/ })).toHaveCount(0);
  for (const color of THEMES) {
    await page.evaluate((next) => {
      document.documentElement.dataset.theme = next;
    }, color);
    await checkAccessibility(color)(page, '舞台');
  }
  const empty = await create(`/api/episodes/${episodeId}/scenes`, { locationId, time: '清晨' });
  await page.goto(`/scenes/${empty.id}/stage`);
  await expect(page.getByText('这一场还没有镜头')).toBeVisible();
  await create(`/api/scenes/${empty.id}/shots`, {});
  await page.reload();
  await expect(page.getByText('还没有写谁出场')).toBeVisible();
  // 空镜头：没有人可摆，机位照样能定，保存之后还在。
  await expect(page.getByText('画面里没有人。')).toBeVisible();
  await expect(sent(page)).toContainText('没有人出场，没有站位要告诉模型');
  const far = page.getByRole('slider', { name: '远近' });
  await far.press('ArrowRight');
  const value = await far.inputValue();
  await save(page);
  await page.reload();
  await expect(page.getByRole('slider', { name: '远近' })).toHaveValue(value);
});
