import type { EpisodeProgress } from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { changeAnswer, openReadyShot, save, shotList } from './support.ts';

/** 去舞台的几个入口：顶栏的一步、舞台页上换场、分镜页每一场的一行、镜头页和画布。 */
const steps = (page: Page) => page.getByRole('navigation', { name: '这一集的步骤' });
const step = (page: Page, name: string) =>
  steps(page).getByRole('link', { name: new RegExp(`^${name}`) });
const scenes = (page: Page) => page.getByRole('navigation', { name: '这一集的各场' });
const title = (page: Page) => page.getByRole('heading', { level: 1 });

/** 再加几场，每一场一个镜头。最后一场没有人。 */
async function openEpisode(page: Page, name: string, places: readonly string[]) {
  const story = await openReadyShot(page, { name });
  const { create, change, episodeId, locationId, characterId, lookId } = story;
  const more: { sceneId: string; shotId: string }[] = [];
  for (const [index, time] of places.entries()) {
    const scene = await create(`/api/episodes/${episodeId}/scenes`, { locationId, time });
    const shot = await create(`/api/scenes/${scene.id}/shots`, {});
    const cast = index === places.length - 1 ? [] : [{ characterId, lookId }];
    await change(`/api/shots/${shot.id}`, 1, { action: '走过来', durationMs: 5000, cast });
    more.push({ sceneId: scene.id, shotId: shot.id });
  }
  await page.reload();
  return { ...story, more };
}
async function arrange(page: Page) {
  await page.getByRole('slider', { name: '阿栀的位置' }).focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await save(page);
}

test('顶栏的“舞台”：带着正在看的镜头去，记得上次是哪一场，去分镜时把镜头带回来；可以不摆', async ({
  page,
}) => {
  const { sceneId, shotId, workId, more } = await openEpisode(page, '舞台入口', ['清晨', '空镜']);
  const [second] = more;
  // 没有人的那一场不用摆，不算在里面。
  await expect(step(page, '舞台')).toContainText('0 / 2');
  await expect(step(page, '舞台')).toHaveAttribute('title', /可以不摆，直接做分镜/);
  await expect(step(page, '成片')).toBeVisible();
  await step(page, '舞台').click();
  await expect(page).toHaveURL(new RegExp(`/scenes/${sceneId}/stage\\?shot=${shotId}$`));
  await expect(step(page, '舞台')).toHaveAttribute('aria-current', 'step');
  await expect(step(page, '分镜')).not.toHaveAttribute('aria-current', 'step');
  await arrange(page);
  await expect(step(page, '舞台')).toContainText('1 / 2');
  await expect(scenes(page).getByRole('link', { name: /^第 1 场/ })).toContainText('摆过了');

  await scenes(page).getByRole('link', { name: '下一场：第 2 场' }).click();
  await expect(title(page)).toContainText('清晨的舞台');
  await step(page, '设定').click();
  await expect(page).toHaveURL(new RegExp(`/works/${workId}/settings`));
  await page.reload();
  // 读到是哪一集之前，顶栏的几步都先去“全部集”。
  await expect(step(page, '舞台')).toContainText('1 / 2');
  await step(page, '舞台').click();
  await expect(title(page)).toContainText('清晨的舞台');
  await arrange(page);
  await expect(step(page, '舞台')).toContainText('每一场都摆过了');
  await step(page, '分镜').click();
  await expect(page).toHaveURL(new RegExp(`/shots/${second?.shotId}`));
});

test('舞台页上换场：看得到摆没摆、选了几张；左右键走、回车打开；没保存时先问', async ({ page }) => {
  const { episodeId } = await openEpisode(page, '舞台换场', ['清晨', '正午', '空镜']);
  await changeAnswer<EpisodeProgress>(page, `**/api/episodes/${episodeId}/progress`, (body) => ({
    ...body,
    scenes: body.scenes.map((scene, index) =>
      index === 1 ? { ...scene, arranged: true, openings: 1 } : scene,
    ),
  }));
  await page.goto(`/episodes/${episodeId}/stage`);
  await expect(title(page)).toContainText('雨夜的舞台');
  const list = scenes(page).getByRole('listitem');
  await expect(list).toHaveCount(4);
  await expect(list.nth(0)).toContainText('还没摆');
  await expect(list.nth(1)).toContainText('1/1 选了开场图');
  await expect(list.nth(3)).toContainText('还没有人出场');
  await list.nth(0).getByRole('link').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(list.nth(1).getByRole('link')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(title(page)).toContainText('清晨的舞台');
  await expect(list.nth(1).getByRole('link')).toHaveAttribute('aria-current', 'page');
  // 打开之后焦点还在现在这一场，能接着走；点“下一场”也一样。
  await expect(list.nth(1).getByRole('link')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(title(page)).toContainText('正午的舞台');
  await expect(list.nth(2).getByRole('link')).toBeFocused();
  await scenes(page).getByRole('link', { name: '下一场：第 4 场' }).click();
  await expect(title(page)).toContainText('空镜的舞台');
  await expect(list.nth(3).getByRole('link')).toBeFocused();
  // 刷新的不抢焦点。
  await page.reload();
  await expect(list.nth(3).getByRole('link')).toHaveAttribute('aria-current', 'page');
  await expect(list.nth(3).getByRole('link')).not.toBeFocused();
  await list.nth(1).getByRole('link').click();
  await expect(title(page)).toContainText('清晨的舞台');
  await expect(page.getByText('镜头之间就接得上。可以跳过')).toBeInViewport();
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await checkAccessibility(theme)(page, `舞台换场，${theme}`);
  }
  // 往下滚，换场的一条还在。
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.locator('.workspace-main').evaluate((box) => box.scrollTo(0, box.scrollHeight));
  await expect(title(page)).not.toBeInViewport();
  await expect(list.nth(1)).toBeInViewport({ ratio: 1 });
  // 紧贴着最上面，没有滚的时候也不压住标题。
  const gaps = () =>
    page.evaluate(() => {
      const box = (name: string) => document.querySelector(name)?.getBoundingClientRect();
      const bar = box('.stand-scenes');
      return [
        (bar?.top ?? 0) - (box('.workspace-main')?.top ?? 0),
        (box('.workspace-main h1')?.top ?? 0) - (bar?.bottom ?? 0),
      ];
    });
  expect((await gaps())[0]).toBe(0);
  await page.locator('.workspace-main').evaluate((box) => box.scrollTo(0, 0));
  expect((await gaps())[0]).toBe(0);
  expect((await gaps())[1]).toBeGreaterThanOrEqual(0);
  await page.getByRole('slider', { name: '阿栀的位置' }).focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await scenes(page).getByRole('link', { name: '上一场：第 1 场' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
});

test('分镜页每一场一行、镜头页最上面、画布的框里都能去舞台；没有场时说明先做什么', async ({
  page,
}) => {
  const story = await openEpisode(page, '舞台别的入口', ['清晨', '空镜']);
  const { sceneId, shotId, episodeId, workId, create } = story;
  const row = shotList(page).getByRole('link', { name: '第 1 场的舞台' });
  await expect(row).toContainText('舞台：摆站位、出开场图');
  const entry = page.getByRole('link', { name: '这一场的舞台' });
  await expect(entry).toBeInViewport();
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await checkAccessibility(theme)(page, `镜头页去舞台，${theme}`);
  }
  await entry.click();
  await expect(page).toHaveURL(new RegExp(`/scenes/${sceneId}/stage\\?shot=${shotId}$`));
  await expect(row).toHaveAttribute('aria-current', 'page');
  await arrange(page);
  await expect(row).toContainText('摆过了，还没选开场图');

  await page.goto(`/episodes/${episodeId}`);
  await page.getByRole('link', { name: '第 1 场的舞台：摆过了，还没选开场图' }).click();
  await expect(title(page)).toContainText('雨夜的舞台');

  const empty = await create(`/api/works/${workId}/episodes`, { title: '空的' });
  await page.goto(`/episodes/${empty.id}/stage`);
  await expect(page.getByText('还没有场')).toHaveCount(2);
  await expect(step(page, '舞台')).toHaveAttribute('aria-current', 'step');
});

test('换了场，左边的列表跟着走，只有现在这一场是亮的；从成片页到正选着的镜头那一场', async ({
  page,
}) => {
  const times = ['清晨', '上午', '正午', '下午', '黄昏', '夜里', '空镜'];
  const { episodeId, more } = await openEpisode(page, '舞台跟着走', times);
  await page.setViewportSize({ width: 1280, height: 720 });
  const row = (number: number) =>
    shotList(page).getByRole('link', { name: `第 ${number} 场的舞台` });
  await row(1).click();
  await expect(title(page)).toContainText('雨夜的舞台');
  await expect(row(7)).not.toBeInViewport();
  await expect(row(8)).toContainText('还没有人出场');
  const colorOf = (number: number) =>
    row(number).evaluate((link) => getComputedStyle(link).backgroundColor);
  for (const number of [7, 1]) {
    await scenes(page)
      .getByRole('link', { name: new RegExp(`^第 ${number} 场`) })
      .click();
    await expect(row(number)).toHaveAttribute('aria-current', 'page');
    await expect(row(number)).toBeInViewport({ ratio: 1 });
    await expect(shotList(page).locator('.stage-entry[aria-current]')).toHaveCount(1);
    expect(await colorOf(number)).not.toBe(await colorOf(number === 1 ? 2 : 6));
  }

  // 上次看的是第 1 场；成片页选着第 4 场的镜头，就到第 4 场。
  const [, , picked] = more;
  await page.goto(`/episodes/${episodeId}/final`);
  const preview = page.getByRole('region', { name: '成片预览' });
  for (let count = 0; count < 3; count += 1) {
    await preview.getByRole('button', { name: '下一个镜头' }).click();
  }
  await expect(page.getByRole('tab', { name: '镜头 4' })).toBeVisible();
  await step(page, '舞台').click();
  await expect(page).toHaveURL(
    new RegExp(`/scenes/${picked?.sceneId}/stage\\?shot=${picked?.shotId}$`),
  );
});

test('窄的窗口：顶栏多了一步也不挤坏', async ({ page }) => {
  await openEpisode(page, '一部名字很长很长的作品，放不下也没有关系', ['清晨', '空镜']);
  await expect(step(page, '舞台')).toContainText('0 / 2');
  await expect(page.locator('.budget-pill')).toBeVisible();
  for (const width of [1080, 1200, 1280, 1440]) {
    await page.setViewportSize({ width, height: 720 });
    const boxes = await page.evaluate(() =>
      ['.crumbs', '.steps', '.topbar-end', '.topbar'].map((name) => {
        const box = document.querySelector(name)?.getBoundingClientRect();
        return [Math.round(box?.left ?? 0), Math.round(box?.right ?? 0)] as const;
      }),
    );
    const [crumbs, middle, end, bar] = boxes;
    if (!crumbs || !middle || !end || !bar) throw new Error('没有顶栏');
    expect(crumbs[1], `${width} 左边`).toBeLessThanOrEqual(middle[0]);
    expect(middle[1], `${width} 中间`).toBeLessThanOrEqual(end[0]);
    expect(end[1], `${width} 右边`).toBeLessThanOrEqual(Math.min(width, bar[1]));
    // 作品和集的名字还看得到一点。
    expect(crumbs[1] - crumbs[0], `${width} 名字`).toBeGreaterThan(90);
  }
});
