import type { SegmentPreviz, Shot } from '@green-fruit/shared';
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { MAIN } from './studios.ts';
import { choose, openReadyShot, openTab } from './support.ts';

const CODE = (up: number) => `const a = person('阿栀', { color: 'orange', at: [-1.5, 0] })
const b = person('黑衣人', { color: 'blue', at: [1.5, 0], face: a })
a.hold('staff', { hands: 2 })
a.run([0, 1.5], [0.4, 0])
a.jump([1.5, 2.6], [0.6, 0], { up: ${up} })
a.swing([1.6, 2.6])
b.block([1.8, 2.4], { high: true })
b.fly([2.6, 4], [3.5, 0])
rocks([-6, -6], [6, -5])
camera(1, { look: [a, b], angle: 0, distance: 6, height: 1.4 }).to([1, 3], { angle: 30, height: 0.8 })
beat([0, 1.5], '阿栀提着长棍冲过去')
beat([1.5, 2.6], '跃起，一棍砸下')
beat([2.6, 4], '黑衣人被打飞')`;

/** 像 agent 那样直接存一版，不经过页面。 */
async function save(request: APIRequestContext, shotId: string, code: string) {
  const headers = { origin: MAIN.url };
  const shot = (await (await request.get(`/api/shots/${shotId}`)).json()) as Shot;
  const url = `/api/segments/${shot.segment.id}/previz`;
  const { current } = (await (await request.get(url)).json()) as SegmentPreviz;
  const response = await request.post(url, {
    headers,
    data: { requestId: crypto.randomUUID(), code, replaces: current?.id ?? null },
  });
  expect([response.status(), await response.text()]).toEqual([200, expect.any(String)]);
}
const shotIdOf = (page: Page) => /\/shots\/([\da-f-]{36})/.exec(page.url())?.[1] ?? '';
const tab = (page: Page) => page.getByRole('region', { name: '白模', exact: true });
const canvas = (page: Page) => page.getByRole('img', { name: /白模的画面/ });
/** 画布上橙色和蓝色的点各有多少，画布有多大。 */
const look = (page: Page) =>
  canvas(page).evaluate((element) => {
    const own = element as HTMLCanvasElement;
    const { width, height } = own;
    const data = own.getContext('2d')?.getImageData(0, 0, width, height).data ?? [];
    const count = {
      orange: 0,
      blue: 0,
      all: data.length / 4,
      width,
      frame: Number(own.dataset.frame),
    };
    for (let at = 0; at < data.length; at += 4) {
      const [r = 0, g = 0, b = 0] = [data[at], data[at + 1], data[at + 2]];
      if (r > g + 30 && g > b + 15) count.orange += 1;
      if (b > r + 40 && b > g + 20) count.blue += 1;
    }
    return count;
  });

/** 两种颜色各查一遍。 */
async function checkBoth(page: Page, what: string) {
  for (const color of THEMES) {
    await page.evaluate((next) => {
      document.documentElement.dataset.theme = next;
    }, color);
    await checkAccessibility(color)(page, what);
  }
}

test('白模：没有时说明怎样让 agent 写；写好马上出现，能播放、拖时间、逐帧看、自己转着看', async ({
  page,
}) => {
  await openReadyShot(page, { name: '白模' });
  await openTab(page, '白模');
  await expect(tab(page).getByText('灰色的 3D 小人')).toBeVisible();

  await save(page.request, shotIdOf(page), CODE(0.6));
  await expect(tab(page).getByRole('region', { name: '白模第 1 版' })).toBeVisible();
  await expect.poll(async () => (await look(page)).orange).toBeGreaterThan(200);
  await expect(tab(page).getByRole('list', { name: '小人是谁' })).toContainText('黑衣人（蓝色）');
  // 停着时画得和导出的一样大。
  await expect.poll(async () => (await look(page)).width).toBe(768);

  // 逐帧。
  const forward = tab(page).getByRole('button', { name: '白模前进一帧' });
  await forward.click();
  await forward.click();
  await expect.poll(async () => (await look(page)).frame).toBe(2);
  await canvas(page).focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => (await look(page)).frame).toBe(12);

  // 播放会往前走，放到的那一句标出来。
  await page.keyboard.press(' ');
  await expect(tab(page).getByRole('button', { name: '暂停白模' })).toBeVisible();
  await expect(tab(page).locator('[aria-current=true]')).toContainText('一棍砸下');
  await expect(tab(page).locator('[aria-current=true]')).toContainText('黑衣人被打飞');
  await page.keyboard.press(' ');

  // 从上面看，再拖着转。
  await choose(tab(page).getByRole('combobox', { name: '从哪里看' }), '从上面看');
  await expect(tab(page).getByText('蓝色的盒子是镜头')).toBeVisible();
  await expect.poll(async () => (await look(page)).blue).toBeGreaterThan(20);
  const before = await canvas(page).screenshot();
  const box = await canvas(page).boundingBox();
  if (!box) throw new Error('画布不在');
  await page.mouse.move(box.x + 60, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 140, box.y + 20, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () => Buffer.compare(before, await canvas(page).screenshot()))
    .not.toBe(0);
  // 不用鼠标也能转。
  const turned = await canvas(page).screenshot();
  await tab(page).getByRole('slider', { name: '转到哪边' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect
    .poll(async () => Buffer.compare(turned, await canvas(page).screenshot()))
    .not.toBe(0);
  await expect(tab(page).getByText('看得远近')).toBeVisible();
  await checkBoth(page, '白模');
});

test('几个镜头合成一段的，从正在看的那个镜头开始放，写明放到哪个镜头；时长变了的提醒在画面上面', async ({
  page,
}) => {
  await openReadyShot(page, { name: '白模的切镜' });
  const id = shotIdOf(page);
  const headers = { origin: MAIN.url };
  const first = (await (await page.request.get(`/api/shots/${id}`)).json()) as Shot;
  const added = await page.request.post(`/api/scenes/${first.scene.id}/shots`, {
    headers,
    data: { requestId: crypto.randomUUID() },
  });
  const second = (await added.json()) as Shot;
  const merged = await page.request.post('/api/segments/regroup', {
    headers,
    data: { segments: [first.segment.id, second.segment.id], groups: [[first.id, second.id]] },
  });
  expect([merged.status(), await merged.text()]).toEqual([200, expect.any(String)]);
  await save(page.request, id, `${CODE(0.6)}\ncamera(2, { look: b, angle: 60 })`);
  await page.goto(`/shots/${second.id}#previz`);
  await expect(tab(page).getByText(`，镜头 ${second.number}`)).toBeVisible();
  const cut = first.durationMs / 1000;
  await expect.poll(async () => (await look(page)).frame).toBe(cut * 24);
  await tab(page).getByRole('button', { name: '白模后退一帧' }).click();
  await expect(tab(page).getByText(`，镜头 ${first.number}`)).toBeVisible();

  const { version } = (await (await page.request.get(`/api/shots/${id}`)).json()) as Shot;
  await page.request.patch(`/api/shots/${id}`, {
    headers,
    data: { version, saveId: crypto.randomUUID(), durationMs: first.durationMs + 1000 },
  });
  const warning = tab(page).getByText('照现在的时间改好');
  await expect(warning).toBeInViewport();
  const [above, below] = [await warning.boundingBox(), await canvas(page).boundingBox()];
  expect(above?.y).toBeLessThan(below?.y ?? 0);
});

test('agent 改了一版，打开着的页面马上换上；能换回上一版、去掉、再选回来，放大看', async ({
  page,
}) => {
  // 换回来的那一版这时候才画成视频，要等十几秒。
  test.setTimeout(90_000);
  await openReadyShot(page, { name: '白模的版本' });
  const id = shotIdOf(page);
  await save(page.request, id, CODE(0.6));
  // agent 带主人去看，打开的就是这里。
  await page.goto(`/shots/${id}#previz`);
  await expect(tab(page).getByRole('region', { name: '白模第 1 版' })).toBeVisible();
  await save(page.request, id, CODE(1.8));
  await expect(tab(page).getByRole('region', { name: '白模第 2 版' })).toBeVisible();
  await tab(page).getByRole('button', { name: '换回上一版（第 1 版）' }).click();
  await expect(tab(page).getByRole('region', { name: '白模第 1 版' })).toBeVisible();

  await tab(page).getByRole('button', { name: '放大看' }).click();
  const dialog = page.getByRole('dialog', { name: '白模第 1 版' });
  await expect.poll(async () => (await look(page)).orange).toBeGreaterThan(200);
  await checkAccessibility('dark')(page, '放大的白模');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await tab(page).getByRole('button', { name: '去掉白模' }).click();
  await expect(tab(page).getByText('以前做过的还留着')).toBeVisible();
  // 点过的按钮没有了，焦点还在旁边。
  await expect(tab(page).getByRole('combobox', { name: '用哪一版' })).toBeFocused();
  await tab(page).getByRole('combobox', { name: '用哪一版' }).click();
  await page.getByRole('option', { name: /^第 2 版/ }).click();
  await expect(tab(page).getByRole('region', { name: '白模第 2 版' })).toBeVisible();

  // 后台画好之后能下载。
  const link = tab(page).getByRole('link', { name: '下载视频' });
  await expect(link).toBeVisible({ timeout: 60_000 });
  const download = page.waitForEvent('download');
  await link.click();
  expect((await download).suggestedFilename()).toContain('第 2 版.mp4');
});
