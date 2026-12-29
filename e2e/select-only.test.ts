/// <reference lib="dom" />
import type { ShotJobs } from '@green-fruit/shared';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { listedShot, loseNextResponse, openReadyShot, shotList, stayBehind } from './support.ts';

/** 分镜页：只有一个候选的一起选用；“下一个要处理的”不用滚动就看得到。 */
const line = (page: Page) => shotList(page).getByText(/个镜头只有一个候选/);
const all = (page: Page) => shotList(page).getByRole('button', { name: '都选用' });
const dialog = (page: Page) => page.getByRole('dialog', { name: /^选用这 \d+ 个镜头的候选/ });
const next = (page: Page) =>
  page
    .getByRole('region', { name: '候选', exact: true })
    .getByRole('link', { name: /^下一个(要处理|还没做完)的/ });

/** 不滚动就整个看得到，也没有被别的盖住。click({ trial: true }) 会自己滚，看不出来。 */
const expectUncovered = (target: Locator, what: string) =>
  expect
    .poll(
      () =>
        target.evaluate((element) => {
          const { left, right, top, bottom } = element.getBoundingClientRect();
          return [
            [left + 4, top + 4],
            [right - 4, bottom - 4],
          ].every(([x = 0, y = 0]) => element.contains(document.elementFromPoint(x, y)));
        }),
      { message: what },
    )
    .toBe(true);

/** 5 个镜头：1 和 4 各有一个候选，2、3 合成一段、有一个，5 有两个。 */
async function openFive(page: Page, name: string) {
  const story = await openReadyShot(page, { name });
  const [second, third, fourth, fifth] = [
    await story.addShot(),
    await story.addShot(),
    await story.addShot({ action: '转身走开' }),
    await story.addShot(),
  ];
  const { segments } = await story.send('post', '/api/segments/regroup', {
    segments: [second.segment.id, third.segment.id],
    groups: [[second.id, third.id]],
  });
  await Promise.all([
    story.addCandidates(1),
    story.addCandidates(1, { id: second.id, segment: { id: segments[0].id } }),
    story.addCandidates(1, fourth),
    story.addCandidates(2, fifth),
  ]);
  return { ...story, fourth, fifth };
}
const isChosen = async (page: Page, shotId: string) => {
  const response = await page.request.get(`/api/shots/${shotId}/jobs`);
  return ((await response.json()) as ShotJobs).selection !== null;
};

test('从画布点“等你选候选”过来就看得到；列出是哪几个，确认一次就都选用，有几个候选的不动', async ({
  page,
}) => {
  test.slow();
  const { episodeId, fifth } = await openFive(page, '一起选用');
  await page.goto(`/episodes/${episodeId}`);
  await page.getByRole('link', { name: /5 个镜头等你选候选/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: '镜头 1' })).toBeVisible();
  await expect(line(page)).toHaveText('4 个镜头只有一个候选');
  await expect(all(page)).toBeInViewport({ ratio: 1 });

  await all(page).click();
  const rows = dialog(page).getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('镜头 1');
  await expect(rows.nth(1)).toContainText('镜头 2、3');
  await expect(rows.nth(1)).toContainText('合成一段，一起选用');
  await expect(rows.nth(2)).toContainText('镜头 4');
  await expect(dialog(page)).toContainText('不花钱');
  // 取消就什么都没有发生。
  await dialog(page).getByRole('button', { name: '取消' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(listedShot(page, 1)).toContainText('1 个候选，待选用');

  await all(page).click();
  await dialog(page).getByRole('button', { name: '都选用' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(line(page)).toBeHidden();
  for (const number of [1, 2, 3, 4]) {
    await expect(listedShot(page, number)).toContainText('已选用');
  }
  await expect(listedShot(page, 5)).toContainText('2 个候选，待选用');
  expect(await isChosen(page, fifth.id)).toBe(false);
  // 正在看的镜头也跟着变。
  await expect(page.getByRole('article', { name: '候选 1', exact: true })).toContainText('已选用');
  await expect(next(page)).toContainText('镜头 5');
});

test('列出来之后有一个在别处变了：一个都不选用，说明原因，重新列出再选；没收到回答时再点一次就行', async ({
  page,
}) => {
  await stayBehind(page);
  test.slow();
  const { shotId, fourth, addCandidates } = await openFive(page, '选用时变了');
  await page.reload();
  await expect(line(page)).toHaveText('4 个镜头只有一个候选');
  await all(page).click();
  await addCandidates(2, fourth);
  await dialog(page).getByRole('button', { name: '都选用' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText(/镜头 4 现在有 [23] 个候选/);
  await expect(dialog(page).getByRole('alert')).toContainText('一个都没有选用');
  expect(await isChosen(page, shotId)).toBe(false);
  // 对话框开着时，后面的读屏看不到，所以按样式找。
  await expect(page.locator('.only-candidates')).toContainText('3 个镜头只有一个候选');
  await dialog(page).getByRole('button', { name: '按最新的重新列出' }).click();
  await expect(dialog(page).getByRole('listitem')).toHaveCount(2);
  await expect(dialog(page).getByRole('alert')).toBeHidden();

  await loseNextResponse(page, '**/selections', 'POST');
  await dialog(page).getByRole('button', { name: '都选用' }).click();
  await expect(dialog(page).getByRole('alert')).toContainText('不确定有没有选用');
  await dialog(page).getByRole('button', { name: '都选用' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(listedShot(page, 1)).toContainText('已选用');
  await expect(listedShot(page, 4)).toContainText('3 个候选，待选用');
});

test('竖屏作品：“下一个要处理的”不用滚动就看得到，不管有几个候选、选没选用、窗口多矮', async ({
  page,
}) => {
  test.slow();
  const { episodeId, shotId, fourth, fifth, addShot, addCandidates } = await openFive(
    page,
    '下一个看得到',
  );
  const many = await addShot();
  const none = await addShot();
  await addCandidates(3, many);
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const id of [shotId, fourth.id, fifth.id, many.id, none.id]) {
      await page.goto(`/shots/${id}`);
      await expect(next(page), `${width}×${height}`).toBeInViewport({ ratio: 1 });
      // 没有被播放那一条盖住，也没有盖住选用。
      await expectUncovered(next(page), `${width}×${height}：下一个`);
      if (id !== none.id) {
        const choose = page.getByRole('button', { name: '选用候选 1' });
        await expectUncovered(choose, `${width}×${height}：选用`);
      }
    }
  }
  // 有几个候选都在同一个地方，可以不动鼠标接着点。
  await page.setViewportSize({ width: 1440, height: 900 });
  const places: number[] = [];
  for (const id of [shotId, fifth.id, many.id]) {
    await page.goto(`/shots/${id}`);
    await expectUncovered(next(page), '下一个');
    places.push(Math.round((await next(page).boundingBox())?.y ?? 0));
  }
  expect(Math.max(...places) - Math.min(...places)).toBeLessThanOrEqual(8);
  // 合成一段的，播放下面多写一行，也放得下。
  await page.goto(`/episodes/${episodeId}/shots`);
  await listedShot(page, 2).click();
  await expect(page.getByText('和镜头 3 合成一段')).toBeVisible();
  await expect(next(page)).toBeInViewport({ ratio: 1 });
  await expectUncovered(page.getByRole('button', { name: '选用候选 1' }), '合成一段：选用');
  await page.goto(`/shots/${shotId}`);
  await page.getByRole('button', { name: '选用候选 1' }).click();
  await expect(page.getByRole('article', { name: '候选 1', exact: true })).toContainText('已选用');
  await expect(next(page)).toBeInViewport({ ratio: 1 });
});

test('1280×720 竖屏，候选很多、内容也改过时，“选用”没有被播放那一条盖住', async ({ page }) => {
  test.slow();
  await page.setViewportSize({ width: 1280, height: 720 });
  const { addShot, addCandidates, change, shotId } = await openReadyShot(page, {
    name: '选用没盖住',
  });
  const six = await addShot();
  await Promise.all([addCandidates(4), addCandidates(6, six)]);
  const choose = page.getByRole('button', { name: /^选用候选/ });
  const check = async (what: string) => {
    for (const id of [shotId, six.id]) {
      await page.goto(`/shots/${id}`);
      await expect(choose).toHaveCount(3);
      for (const one of await choose.all()) await expectUncovered(one, what);
      await expectUncovered(next(page), what);
    }
  };
  await check('没有改过');
  await change(`/api/shots/${shotId}`, 2, { action: '转身走开' });
  await change(`/api/shots/${six.id}`, 2, { action: '转身走开' });
  await check('可能过期');
});

test('从画布过来的镜头很靠后，“都选用”也看得到；往上换镜头时，当前的不会被它盖住', async ({
  page,
}) => {
  test.slow();
  const { episodeId, addShot, addCandidates } = await openReadyShot(page, { name: '靠后的' });
  let last = await addShot();
  for (let count = 0; count < 10; count += 1) last = await addShot();
  await addCandidates(1, last);
  for (const [width, height] of [
    [1280, 720],
    [1440, 900],
    [1680, 1050],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(`/episodes/${episodeId}`);
    await page.getByRole('link', { name: /1 个镜头等你选候选/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: '镜头 12' })).toBeVisible();
    await expectUncovered(listedShot(page, 12), `${width}：镜头 12`);
    await expectUncovered(all(page), `${width}：都选用`);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await listedShot(page, 12).focus();
  for (let count = 0; count < 9; count += 1) await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('heading', { level: 1, name: '镜头 3' })).toBeVisible();
  await expectUncovered(listedShot(page, 3), '镜头 3');
  await expectUncovered(all(page), '都选用');
});

for (const color of THEMES) {
  test(`只有一个候选的一行和对话框没有无障碍问题，不会超出去：${color}`, async ({ page }) => {
    test.slow();
    await page.addInitScript((value) => localStorage.setItem('theme', value), color);
    await openFive(page, `一起选用 ${color}`);
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.reload();
    await expect(line(page)).toBeVisible();
    const check = checkAccessibility(color);
    await check(page, '一行');
    await all(page).click();
    await expect(dialog(page).getByRole('listitem')).toHaveCount(3);
    await check(page, '对话框', { popup: true });
    await expect(dialog(page).getByRole('button', { name: '都选用' })).toBeInViewport({ ratio: 1 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });
}
