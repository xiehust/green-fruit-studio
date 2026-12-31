/// <reference lib="dom" />
import type { EpisodeTimeline } from '@green-fruit/shared';
import { expect, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { buildEpisode } from './episode.ts';
import {
  at,
  full,
  fullTrack,
  heading,
  list,
  pause,
  play,
  stills,
  strip,
  topButton,
  track,
} from './preview.ts';
import { answer, fromShotMenu, openStep } from './support.ts';

test('在窄条里选镜头，页面跟着换；在页面上选，窄条移过去；按得很快也对得上', async ({ page }) => {
  await buildEpisode(page, '互相跟着', stills(1, 1, 2, 3));
  await expect(strip(page)).toContainText('还没有视频，先用“旧站台”的定稿图');
  await track(page).focus();
  await page.keyboard.press('ArrowRight');
  await heading(page, 2);
  await at(page, 2);
  // 页面还没换过去就又按回来，最后停在按的地方。
  for (let round = 0; round < 3; round += 1) {
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
  }
  await page.waitForTimeout(500);
  await heading(page, 2);
  await at(page, 2);
  await list(page)
    .getByRole('link', { name: /^镜头 1 / })
    .click();
  await heading(page, 1);
  await at(page, 1);
});

test('播放时页面选中的镜头和付费按钮都不变，只标出正在放哪个；人点了才换，没保存的先问', async ({
  page,
}) => {
  const { shotIds } = await buildEpisode(page, '播放不换页', stills(4, 1, 3, 3));
  await page.getByRole('tab', { name: '生成' }).click();
  const generate = page.getByRole('button', { name: /^生成视频，/ });
  const seen = new Set<string>();
  page.on('framenavigated', (frame) => seen.add(new URL(frame.url()).pathname));
  const before = await generate.elementHandle();
  await play(page).click();
  await at(page, 3, 10_000);
  await expect(list(page).getByRole('link', { name: /正在放/ })).toHaveAttribute(
    'href',
    `/shots/${shotIds[2]}`,
  );
  await expect(strip(page).locator('[data-selected] b')).toHaveText('1');
  await expect(strip(page).locator('[data-head] b')).toHaveText('3');
  await expect(list(page).locator('[aria-current=page]')).toHaveAttribute(
    'href',
    `/shots/${shotIds[0]}`,
  );
  // 暂停也不换。
  await pause(page).click();
  await expect(list(page).getByText('正在放')).toHaveCount(0);
  await page.waitForTimeout(300);
  await heading(page, 1);
  expect([...seen]).toEqual([]);
  // 还是原来那个按钮，没有重新画过。
  expect(await before?.evaluate((button) => button.isConnected)).toBe(true);

  await page.getByRole('tab', { name: '画面和台词' }).click();
  await page.getByLabel('动作').fill('写到一半');
  const go = strip(page).getByRole('button', { name: '去这个镜头' });
  await go.click();
  await answer(page, '有未保存的修改', '留在这里');
  await heading(page, 1);
  await expect(page.getByLabel('动作')).toHaveValue('写到一半');
  // 留下之后，再点还是会问。
  await go.click();
  await answer(page, '有未保存的修改', '离开，不保存');
  await heading(page, 3);
  await at(page, 3);
  await expect(go).toHaveCount(0);
});

test('循环这一场：到了结尾回到这一场的开头，移到别的场就不再循环', async ({ page }) => {
  await buildEpisode(page, '循环一场', stills(1, 1, 5));
  const loop = strip(page).getByRole('button', { name: '循环这一场' });
  await loop.click();
  await expect(loop).toHaveAttribute('aria-pressed', 'true');
  await play(page).click();
  await at(page, 2);
  await at(page, 1);
  await at(page, 2);
  await track(page).focus();
  await page.keyboard.press('End');
  await at(page, 3);
  await expect(loop).toHaveAttribute('aria-pressed', 'false');
  await expect(pause(page)).toBeVisible();
});

test('有一段视频读不到时写明并跳过，接着放后面的；再读一次就好了', async ({ page }) => {
  test.slow();
  const { timeline, shotIds } = await buildEpisode(page, '读不到', [
    { seconds: 2, video: 'none' },
    { seconds: 4, video: 'latest' },
    { seconds: 3, video: 'none' },
  ]);
  const picture = timeline.shots[1]?.picture;
  const broken = `**/api/media/${picture?.kind === 'video' ? picture.mediaId : ''}`;
  await page.route(broken, (route) => route.abort());
  await page.goto(`/shots/${shotIds[0]}`);
  await play(page).click();
  await expect(strip(page).getByRole('status')).toContainText('镜头 2 的视频没有读到，会跳过');
  await at(page, 3);
  await expect(play(page)).toBeVisible({ timeout: 10_000 });

  await page.unroute(broken);
  await strip(page).getByRole('button', { name: '再读一次' }).click();
  await expect(strip(page).getByRole('status')).toBeHidden();
  await track(page).focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await at(page, 2);
  await expect(strip(page).locator('.preview-slot.front')).toHaveAttribute('data-kind', 'video');
});

test('有一句配音读不到时写明，照样往下放；拖动时间条停在放开的地方，途中页面不跟着换', async ({
  page,
}) => {
  test.slow();
  const { timeline, shotIds } = await buildEpisode(page, '配音读不到', [
    { seconds: 3, text: '你来了。', video: 'none' },
    { seconds: 20, video: 'none' },
    { seconds: 20, video: 'none' },
  ]);
  const { speech } = timeline.shots[0]?.lines[0] ?? {};
  await page.route(`**/api/media/${speech?.mediaId}`, (route) => route.abort());
  await page.goto(`/shots/${shotIds[0]}`);
  await play(page).click();
  await expect(strip(page).getByRole('status')).toContainText('镜头 1 的配音没有读到');
  await at(page, 2);

  await heading(page, 1);
  const box = await track(page).boundingBox();
  if (!box) throw new Error('没有时间条');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 5, y);
  await page.mouse.down();
  await at(page, 1);
  await page.mouse.move(box.x + box.width * 0.4, y, { steps: 5 });
  await page.mouse.move(box.x + box.width * 0.9, y, { steps: 5 });
  await at(page, 3);
  await page.waitForTimeout(400);
  await heading(page, 1);
  await page.mouse.up();
  await heading(page, 3);
  await expect(pause(page)).toBeVisible();
});

test('有一句配音一直没有回答：等 15 秒，写明没有声音，接着往下放', async ({ page }) => {
  test.slow();
  const { timeline, shotIds } = await buildEpisode(page, '配音没有回答', [
    { seconds: 3, text: '你来了。', video: 'none' },
    { seconds: 5, video: 'none' },
  ]);
  const { speech } = timeline.shots[0]?.lines[0] ?? {};
  await page.route(`**/api/media/${speech?.mediaId}`, () => {});
  await page.goto(`/shots/${shotIds[0]}`);
  await play(page).click();
  await expect(strip(page).getByText('正在读取…')).toBeVisible();
  await expect(strip(page).getByRole('status')).toContainText('镜头 1 的配音没有读到', {
    timeout: 20_000,
  });
  await at(page, 2);
});

test('看的时候有镜头刚生成好：不打断，提示一下，点了才换上；停着时自动换上', async ({ page }) => {
  test.slow();
  const { shotIds, submitVideo } = await buildEpisode(page, '刚生成好', [
    { seconds: 30, video: 'none' },
    { seconds: 4, video: 'none' },
    { seconds: 4, video: 'none' },
  ]);
  const [first = '', second = '', third = ''] = shotIds;
  await submitVideo(second);
  await page.goto(`/shots/${first}`);
  await play(page).click();
  const message = strip(page).getByRole('status');
  await expect(message).toContainText('镜头 2 有更新，现在放的还是原来的', { timeout: 30_000 });
  await expect(pause(page)).toBeVisible();
  await message.getByRole('button', { name: '换上新的' }).click();
  await expect(message).toBeHidden();
  await expect(pause(page)).toBeVisible();
  await at(page, 1);
  // 按钮没了，快捷键照样能用，不用先点一下别处。
  await page.keyboard.press('ArrowRight');
  await expect(strip(page)).toContainText('最新的视频，还没选用');
  await expect(strip(page).locator('.preview-slot.front')).toHaveAttribute('data-kind', 'video');

  await page.keyboard.press('Space');
  await submitVideo(third);
  await page.goto(`/shots/${third}`);
  await expect(strip(page)).toContainText('还没有视频');
  await expect(strip(page)).toContainText('最新的视频，还没选用', { timeout: 30_000 });
  await expect(message).toBeHidden();
});

test('正在放的这个镜头自己有了更新：换上新的，接着放，不会停在“正在读取”', async ({ page }) => {
  test.slow();
  const { shotIds, submitVideo } = await buildEpisode(page, '换掉眼前的', [
    { seconds: 15, video: 'none' },
    { seconds: 4, video: 'latest' },
    { seconds: 4, video: 'latest' },
  ]);
  const [first = ''] = shotIds;
  await submitVideo(first);
  await page.goto(`/shots/${first}`);
  await play(page).click();
  const message = strip(page).getByRole('status');
  await expect(message).toContainText('镜头 1 有更新', { timeout: 14_000 });
  await message.getByRole('button', { name: '换上新的' }).click();
  await expect(strip(page).locator('.preview-slot.front')).toHaveAttribute('data-kind', 'video');
  await expect(strip(page).getByText('正在读取…')).toHaveCount(0);
  await expect(pause(page)).toBeVisible();
  // 一直放到最后，后面的也照样换得上。
  await at(page, 3, 25_000);
  await expect(play(page)).toBeVisible({ timeout: 10_000 });
});

test('顶栏的“整集预演”哪一页都能打开，选中了别的镜头也从头放；键盘能做完全部操作', async ({
  page,
}) => {
  await buildEpisode(page, '顶栏预演', stills(20, 20, 20));
  await openStep(page, '设定');
  await topButton(page).click();
  await expect(full(page).getByRole('button', { name: '暂停' })).toBeFocused();
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 1，/);
  await page.keyboard.press('Escape');
  await expect(full(page)).toBeHidden();
  await expect(topButton(page)).toBeFocused();

  await openStep(page, '分镜');
  await page.getByRole('link', { name: '镜头 2' }).click();
  await heading(page, 2);
  await topButton(page).press('Enter');
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 1，/);
  await page.keyboard.press('ArrowRight');
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 2 /);
  await page.keyboard.press('Space');
  await expect(full(page).getByRole('button', { name: '播放' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 3 /);
  // 占满屏幕，再按一次退出来，预演还开着。
  await page.keyboard.press('f');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
  // 放着不动，按钮收起来；一按键又出现。
  const footer = full(page).locator('.preview-footer');
  await page.keyboard.press('Space');
  await expect(footer).toHaveCSS('opacity', '0');
  await page.keyboard.press('Space');
  await expect(footer).toHaveCSS('opacity', '1');
  await page.keyboard.press('f');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(false);
  await full(page).getByRole('link', { name: '打开镜头 3' }).click();
  await expect(full(page)).toBeHidden();
  await heading(page, 3);
});

test('画布上选中了镜头：顶栏的从头放，抽屉放大时从它开始', async ({ page }) => {
  const { shotIds, episodeId } = await buildEpisode(page, '画布到全屏', stills(5, 5));
  await page.goto(`/episodes/${episodeId}?shot=${shotIds[1]}`);
  await topButton(page).click();
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 1，/);
  await full(page).getByRole('button', { name: '关闭' }).click();
  await expect(full(page)).toBeHidden();
  const tabs = page.getByRole('group', { name: '下面显示什么' });
  await tabs.getByRole('button', { name: '整集预演' }).click();
  await at(page, 2);
  await strip(page).getByRole('button', { name: '全屏看' }).click();
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 2 /);
});

test('页面里的候选出声时，预演停下来；预演开始放时，候选停下来', async ({ page }) => {
  test.slow();
  const { shotIds } = await buildEpisode(page, '不一起出声', [
    { seconds: 5, video: 'latest' },
    { seconds: 20, video: 'none' },
  ]);
  await page.goto(`/shots/${shotIds[0]}`);
  const candidates = page.getByRole('region', { name: '候选', exact: true });
  const candidate = candidates.locator('video').first();
  await play(page).click();
  await expect(pause(page)).toBeVisible();
  await candidates.getByRole('button', { name: '播放', exact: true }).click();
  await expect(play(page)).toBeVisible();
  await expect(candidate).toHaveJSProperty('paused', false);
  await play(page).click();
  await expect(candidate).toHaveJSProperty('paused', true);
  await expect(candidates.getByRole('button', { name: '播放', exact: true })).toBeVisible();
  await expect(pause(page)).toBeVisible();
});

test('镜头页有没保存的内容时，从全屏点“打开镜头”先问；留下就接着看，写的还在', async ({ page }) => {
  await buildEpisode(page, '全屏里先问', stills(20, 20));
  await page.getByLabel('动作').fill('写到一半');
  await topButton(page).click();
  await expect(full(page).getByRole('button', { name: '暂停' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await full(page).getByRole('link', { name: '打开镜头 2' }).click();
  await answer(page, '有未保存的修改', '留在这里');
  await expect(full(page)).toBeVisible();
  await full(page).getByRole('button', { name: '关闭' }).click();
  await heading(page, 1);
  await expect(page.getByLabel('动作')).toHaveValue('写到一半');
});

test('一集还没有镜头时，顶栏没有“整集预演”', async ({ page }) => {
  await buildEpisode(page, '删光镜头', stills(2));
  await expect(topButton(page)).toBeVisible();
  await fromShotMenu(page, 1, '删除');
  await answer(page, '删除镜头 1？', '删除');
  await expect(topButton(page)).toBeHidden();
});

test('从窄条打开全屏，接着原来的地方放；关掉后窄条停在看到的地方，页面选中的不变', async ({
  page,
}) => {
  await buildEpisode(page, '窄条到全屏', stills(3, 30));
  await play(page).click();
  await at(page, 2);
  await strip(page).getByRole('button', { name: '全屏看' }).click();
  await expect(fullTrack(page)).toHaveAttribute('aria-valuetext', /^镜头 2 /);
  // 只有一处在放。
  await expect(page.locator('.preview-strip .preview-play')).toHaveAttribute('aria-label', '播放');
  await expect(full(page).getByRole('button', { name: '暂停' })).toBeVisible();
  await full(page).getByRole('button', { name: '关闭' }).click();
  await expect(play(page)).toBeVisible();
  await at(page, 2);
  await heading(page, 1);
  const { left } = await page.evaluate(() => {
    const now = document.querySelector('.timeline-track')?.getAttribute('aria-valuenow');
    return { left: Number(now) };
  });
  expect(left).toBeGreaterThanOrEqual(3);
});

test('合成一段的两个镜头接着放同一个视频，不换画面也不重新定位', async ({ page }) => {
  test.slow();
  const { timeline, shotIds } = await buildEpisode(page, '合成一段', [
    { seconds: 4, video: 'latest' },
    { seconds: 4, video: 'none' },
  ]);
  // 把第一个镜头的视频分给两个镜头，和真的合成一段时返回的一样。
  const [first, second] = timeline.shots;
  if (first?.picture.kind !== 'video' || !second) throw new Error('没有准备好');
  const merged: EpisodeTimeline = {
    ...timeline,
    durationMs: 4000,
    shots: [
      { ...first, endMs: 2000, picture: { ...first.picture, toMs: 2000 } },
      {
        ...second,
        startMs: 2000,
        endMs: 4000,
        picture: { ...first.picture, fromMs: 2000, toMs: 4000 },
      },
    ],
  };
  await page.route('**/api/episodes/*/timeline', (route) => route.fulfill({ json: merged }));
  await page.goto(`/shots/${shotIds[0]}`);
  await page.evaluate(() => {
    const seen = { slots: new Set<Element>(), seeks: 0 };
    Object.assign(window, { seen });
    document.addEventListener(
      'seeking',
      () => {
        seen.seeks += 1;
      },
      true,
    );
    const look = () => {
      const front = document.querySelector('.preview-slot.front');
      if (front) seen.slots.add(front);
      requestAnimationFrame(look);
    };
    look();
  });
  await expect(strip(page)).toContainText('最新的视频');
  await play(page).click();
  await at(page, 2);
  await expect(play(page)).toBeVisible({ timeout: 10_000 });
  const seen = await page.evaluate(() => {
    const { slots, seeks } = (window as unknown as { seen: { slots: Set<Element>; seeks: number } })
      .seen;
    return { slots: slots.size, seeks };
  });
  expect(seen.slots).toBe(1);
});

for (const color of THEMES) {
  test(`窄条和全屏通过无障碍检查：${color}`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem('theme', value), color);
    await buildEpisode(page, `窄条 ${color}`, [
      { seconds: 4, text: '你来了。', video: 'none' },
      { seconds: 4, video: 'none' },
    ]);
    // 页面刚刷新过。窄条、左边的列表和镜头各读各的，都显示出来了才检查，不然查到的是一张空的页面。
    await heading(page, 1);
    await expect(list(page).getByRole('link', { name: / 秒/ })).toHaveCount(2);
    await at(page, 1);
    await expect(play(page)).toBeEnabled();
    const check = checkAccessibility(color);
    await check(page, '镜头页下面的窄条');
    await topButton(page).click();
    await full(page).getByRole('button', { name: '暂停' }).click();
    await check(page, '全屏的预演', { popup: true });
  });
}

test('窗口窄时，顶栏的步骤、预算和“整集预演”也不叠在一起', async ({ page }) => {
  await buildEpisode(page, '一个名字比较长的作品，看看顶栏放不放得下', stills(4));
  await expect(topButton(page)).toBeVisible();
  for (const width of [1440, 1280, 1180, 1080]) {
    await page.setViewportSize({ width, height: 720 });
    const parts = await page
      .locator('.crumbs, .steps, .budget-pill, .topbar-end > button:last-child')
      .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON()));
    expect(parts).toHaveLength(4);
    for (const [index, { right }] of parts.entries()) {
      const next = parts[index + 1]?.left ?? width;
      expect(right, `${width} 宽时第 ${index + 1} 块`).toBeLessThanOrEqual(next);
    }
  }
});
