/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { answer, choose, openReadyShot, openStep, openTab, save } from './support.ts';

const compare = (page: Page) => page.getByRole('region', { name: '候选', exact: true });
const tile = (page: Page, number: number) =>
  page.getByRole('article', { name: `候选 ${number}`, exact: true });
const list = (page: Page) => page.getByRole('navigation', { name: '这一集的镜头' });
const item = (page: Page, number: number) =>
  list(page).getByRole('link', { name: new RegExp(`^镜头 ${number} `) });
const heading = (page: Page) => page.getByRole('heading', { level: 1 });

/** 画面上各个视频现在的时间、有没有在放、有没有声音。 */
const videos = (page: Page) =>
  page.locator('.tile-picture video').evaluateAll((elements) =>
    (elements as HTMLVideoElement[]).map((video) => ({
      time: video.currentTime,
      paused: video.paused,
      muted: video.muted,
      ready: video.readyState >= 3 && !video.seeking,
    })),
  );
const untilReady = (page: Page, count: number) =>
  expect.poll(async () => (await videos(page)).filter(({ ready }) => ready).length).toBe(count);
const isPlaying = async (page: Page) => {
  const all = await videos(page);
  return all.length > 0 && all.every(({ paused }) => !paused);
};

test('三个候选同步播放：差不到一帧多，循环之后也一样；拖进度和逐帧时停在同一帧', async ({
  page,
}) => {
  test.slow();
  const { addCandidates } = await openReadyShot(page, { name: '同步播放' });
  await addCandidates(3);
  await page.reload();
  await untilReady(page, 3);
  await compare(page).getByRole('button', { name: '循环' }).click();
  await page.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLVideoElement>('.tile-picture video')];
    const samples: { at: number; spread: number }[] = [];
    Object.assign(window, { samples });
    let started = 0;
    const measure = () => {
      if (all.every((video) => !video.paused && !video.ended)) {
        started ||= performance.now();
        const times = all.map((video) => video.currentTime);
        const spread = (Math.max(...times) - Math.min(...times)) * 1000;
        samples.push({ at: performance.now() - started, spread });
      }
      requestAnimationFrame(measure);
    };
    measure();
  });
  await compare(page).getByRole('button', { name: '同步播放' }).click();
  // 5 秒的视频，会循环一次。
  await page.waitForTimeout(7500);
  const samples = await page.evaluate(
    () => (window as unknown as { samples: { at: number; spread: number }[] }).samples,
  );
  expect(samples.length).toBeGreaterThan(60);
  expect(samples.at(-1)?.at).toBeGreaterThan(5500);
  // 测试的机器很忙时，偶尔有一下不算；看得出来的是一直错开。
  const sorted = samples.map(({ spread }) => spread).sort((a, b) => a - b);
  expect(sorted[Math.floor(sorted.length * 0.95)]).toBeLessThanOrEqual(40);

  await compare(page).getByRole('button', { name: '暂停' }).click();
  const times = async () => (await videos(page)).map(({ time }) => Math.round(time * 1000));
  await untilReady(page, 3);
  expect(new Set(await times()).size).toBe(1);

  const scrubber = compare(page).getByRole('slider', { name: '进度' });
  await scrubber.fill('2');
  await untilReady(page, 3);
  expect(await times()).toEqual([2000, 2000, 2000]);
  // 每次正好一帧，停在一帧的中间。
  await compare(page).getByRole('button', { name: '前进一帧' }).click();
  await untilReady(page, 3);
  const frame = Math.round((49.5 / 24) * 1000);
  expect(await times()).toEqual([frame, frame, frame]);
  await compare(page).getByRole('button', { name: '后退一帧' }).click();
  await untilReady(page, 3);
  const before = Math.round((48.5 / 24) * 1000);
  expect(await times()).toEqual([before, before, before]);
});

test('声音只放一个，可以换；换镜头再回来，声音和循环的选择还在', async ({ page }) => {
  test.slow();
  const { addCandidates, addShot } = await openReadyShot(page, { name: '只放一个声音' });
  await addCandidates(2);
  await addShot();
  await page.reload();
  await untilReady(page, 2);
  const muted = async () => (await videos(page)).map((video) => video.muted);
  expect((await muted()).filter((one) => !one)).toHaveLength(1);
  await tile(page, 2).getByRole('button', { name: '放候选 2的声音' }).click();
  expect(await muted()).toEqual([true, false]);
  await tile(page, 1).getByRole('button', { name: '放候选 1的声音' }).click();
  expect(await muted()).toEqual([false, true]);
  await tile(page, 2).getByRole('button', { name: '放候选 2的声音' }).click();
  await tile(page, 2).getByRole('button', { name: '关掉候选 2的声音' }).click();
  expect(await muted()).toEqual([true, true]);
  await compare(page).getByRole('button', { name: '循环' }).click();
  await item(page, 2).click();
  await expect(heading(page)).toHaveText('镜头 2');
  await item(page, 1).click();
  await expect(heading(page)).toHaveText('镜头 1');
  await expect(compare(page).getByRole('button', { name: '循环' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(await muted()).toEqual([true, true]);
});

test('只用键盘：空格播放，左右逐帧，数字选用；写字时不起作用；用鼠标点过选用之后，空格还是播放', async ({
  page,
}) => {
  test.slow();
  const { addCandidates, addShot } = await openReadyShot(page, { name: '快捷键' });
  await addCandidates(2);
  const second = await addShot();
  await addCandidates(1, second);
  await page.reload();
  await untilReady(page, 2);
  await page.keyboard.press('Space');
  await expect.poll(() => isPlaying(page)).toBe(true);
  await page.keyboard.press('Space');
  await expect.poll(() => isPlaying(page)).toBe(false);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('2');
  await expect(tile(page, 2)).toContainText('已选用');
  // 停在原地，给出下一个要处理的。
  await expect(heading(page)).toHaveText('镜头 1');
  await expect(
    compare(page).getByRole('link', { name: '下一个要处理的：镜头 2（1 个候选，待选用）' }),
  ).toBeInViewport({ ratio: 1 });
  await expect(compare(page)).toContainText('用的是候选 2，随时可以换');
  await page.keyboard.press('1');
  await expect(tile(page, 1)).toContainText('已选用');
  await expect(tile(page, 2)).not.toContainText('已选用');

  // 写字时，数字和空格就是字。
  const action = page.getByLabel('动作');
  await action.fill('');
  await action.pressSequentially('看 2 眼');
  await expect(action).toHaveValue('看 2 眼');
  expect(await isPlaying(page)).toBe(false);
  await expect(tile(page, 1)).toContainText('已选用');
  await action.fill('抬起伞沿');

  // 鼠标点过的按钮上还有焦点，空格不能又按一次变成取消。
  await tile(page, 2).getByRole('button', { name: '选用候选 2' }).click();
  await expect(tile(page, 2)).toContainText('已选用');
  await page.keyboard.press('Space');
  await expect.poll(() => isPlaying(page)).toBe(true);
  await expect(tile(page, 2)).toContainText('已选用');
  await page.keyboard.press('Space');
  // 用键盘走到的按钮，空格是按下。
  await compare(page).getByRole('button', { name: '循环' }).focus();
  await page.keyboard.press('Space');
  await expect(compare(page).getByRole('button', { name: '循环' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await compare(page)
    .getByRole('link', { name: /^下一个要处理的/ })
    .click();
  await expect(heading(page)).toHaveText('镜头 2');
  await page.keyboard.press('1');
  await expect(compare(page)).toContainText('这一集的镜头都选好了');

  // 选用之后又改了，就还没有处理完。
  await page.getByLabel('动作', { exact: true }).fill('选用之后又改了');
  await save(page);
  await expect(compare(page)).toContainText('这一个可能过期，还要看一下');
  await expect(compare(page)).not.toContainText('都选好了');
  await compare(page).getByRole('button', { name: '没影响，继续用' }).click();
  await expect(compare(page)).toContainText('这一集的镜头都选好了');
});

test('候选多于 3 个：先放选用的和新的，其余点一下换进来；没放上来的，按数字先放上来看', async ({
  page,
}) => {
  test.slow();
  const { addCandidates } = await openReadyShot(page, { name: '很多候选' });
  await addCandidates(5);
  await page.reload();
  const strip = page.getByRole('group', { name: '看哪几个候选' });
  await expect(strip.getByRole('button')).toHaveCount(5);
  const shown = () => page.locator('.candidate-tile .tile-number').allTextContents();
  expect(await shown()).toEqual(['3', '4', '5']);
  await page.keyboard.press('1');
  await expect.poll(shown).toHaveLength(3);
  expect(await shown()).toContain('1');
  await expect(tile(page, 1)).not.toContainText('已选用');
  await page.keyboard.press('1');
  await expect(tile(page, 1)).toContainText('已选用');
  await strip.getByRole('button', { name: '看候选 1，已选用' }).click();
  await expect.poll(shown).toHaveLength(2);
  await page.getByRole('radio', { name: '单个' }).check();
  await expect.poll(shown).toHaveLength(1);
  // 刷新之后先放选用的。
  await page.reload();
  await expect(tile(page, 1)).toBeVisible();
  expect(await shown()).toEqual(['1', '4', '5']);
});

test('重叠对比拖中间的线；放大对照时候选一起放大、一起移动；字幕跟着台词，可以关', async ({
  page,
}) => {
  test.slow();
  const { addCandidates } = await openReadyShot(page, { name: '放大对照', text: '你来了。' });
  await page.getByRole('button', { name: /^生成 1 句/ }).click();
  await expect(page.getByText('自动用最新的')).toBeVisible({ timeout: 30_000 });
  await addCandidates(2);
  await page.reload();
  await untilReady(page, 2);
  const captions = page.locator('.tile-caption');
  await expect(captions).toHaveCount(0);
  await compare(page).getByRole('slider', { name: '进度' }).fill('0.5');
  await expect(captions).toHaveText(['你来了。', '你来了。']);
  await compare(page).getByRole('button', { name: '字幕' }).click();
  await expect(captions).toHaveCount(0);

  await page.getByRole('radio', { name: '重叠对比' }).check();
  const line = page.getByRole('slider', { name: /^分界线/ });
  await expect(line).toHaveValue('50');
  await line.focus();
  await page.keyboard.press('ArrowRight');
  await expect(line).toHaveValue('51');
  await expect(tile(page, 1)).toContainText('左边：候选 1');
  await expect(tile(page, 2)).toContainText('右边：候选 2');
  await tile(page, 2).getByRole('button', { name: '选用候选 2' }).click();
  await expect(tile(page, 2)).toContainText('已选用');

  await page.getByRole('radio', { name: '并排' }).check();
  await page.getByRole('button', { name: '放大阿栀的脸部特写，和候选对照' }).click();
  const zoom = page.getByRole('dialog', { name: '镜头 1：和定稿对照' });
  await expect(zoom.getByRole('img', { name: '阿栀 · 脸部特写' })).toBeVisible();
  const placed = (name: string) =>
    zoom
      .getByRole('region', { name, exact: true })
      .locator('.zoom-picture')
      .evaluate((element: HTMLElement) => element.style.transform);
  const view = zoom.getByRole('application', { name: /^候选 1/ });
  const first = await placed('候选 1');
  await view.focus();
  await page.keyboard.press('+');
  await page.keyboard.press('ArrowLeft');
  expect(await placed('候选 1')).not.toBe(first);
  expect(await placed('候选 2')).toBe(await placed('候选 1'));
  // 定稿的构图不一样，不跟着动。
  expect(await placed('定稿：阿栀 · 脸部特写')).toContain('scale(1)');
  await zoom.getByRole('button', { name: '旧站台 · 全景' }).click();
  await expect(zoom.getByRole('img', { name: '旧站台 · 全景' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(zoom).toBeHidden();
});

test('列表：上下键换镜头，只看待处理；选用之后还留在眼前；没保存时换镜头先问', async ({ page }) => {
  test.slow();
  const { addCandidates, addShot } = await openReadyShot(page, { name: '镜头列表' });
  await addCandidates(1);
  await addShot({ action: '放下伞' });
  await addCandidates(1, await addShot({ action: '回头' }));
  await page.reload();
  await item(page, 1).focus();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 2)).toBeFocused();
  await expect(heading(page)).toHaveText('镜头 2');
  await expect(page.getByLabel('动作')).toHaveValue('放下伞');
  await page.keyboard.press('End');
  await expect(heading(page)).toHaveText('镜头 3');
  await page.keyboard.press('Home');
  await expect(heading(page)).toHaveText('镜头 1');

  await page.getByRole('button', { name: '只看待处理' }).click();
  await expect(list(page).locator('[data-shot]')).toHaveCount(2);
  await page.keyboard.press('1');
  await expect(tile(page, 1)).toContainText('已选用');
  await expect(item(page, 1)).toContainText('已选用');
  await expect(list(page).locator('[data-shot]')).toHaveCount(2);
  await item(page, 3).click();
  await expect(heading(page)).toHaveText('镜头 3');
  await expect(list(page).locator('[data-shot]')).toHaveCount(1);
  await page.getByRole('button', { name: '只看待处理' }).click();

  await page.getByLabel('动作').fill('写到一半');
  await item(page, 1).click();
  await answer(page, '有未保存的修改', '留在这里');
  await expect(heading(page)).toHaveText('镜头 3');
  await expect(page.getByLabel('动作')).toHaveValue('写到一半');
});

test('在列表里新建、挪动、删除镜头和场，改场的地点和集的标题；关掉写到一半的对话框先问', async ({
  page,
}) => {
  const { addShot } = await openReadyShot(page, { name: '列表里改' });
  await addShot({ action: '放下伞' });
  await page.reload();
  const numbers = () =>
    list(page)
      .locator('[data-shot] .side-name')
      .evaluateAll((names) => names.map((name) => name.textContent?.replace('镜头 ', '')));
  await expect.poll(numbers).toEqual(['1', '2']);
  await item(page, 2).hover();
  await list(page).getByRole('button', { name: '镜头 2的更多操作' }).click();
  await page.getByRole('menuitem', { name: '上移镜头 2' }).click();
  await expect.poll(numbers).toEqual(['2', '1']);

  await list(page).getByRole('button', { name: '新建一场' }).click();
  const create = page.getByRole('dialog', { name: '新建一场' });
  await choose(create.getByLabel('地点'), 1);
  await create.getByLabel('时间和光线').fill('清晨');
  await page.keyboard.press('Escape');
  await answer(page, '关掉后会丢失', '留在这里');
  await expect(create.getByLabel('时间和光线')).toHaveValue('清晨');
  await create.getByRole('button', { name: '新建' }).click();
  await expect(create).toBeHidden();
  const scene = list(page).getByRole('region', { name: '第 2 场 · 旧站台 · 清晨' });
  await expect(scene).toContainText('还没有镜头');
  await scene.getByRole('button', { name: '在第 2 场新建镜头' }).click();
  await expect(heading(page)).toHaveText('镜头 3');
  await expect.poll(numbers).toEqual(['2', '1', '3']);
  await scene.getByRole('button', { name: '在第 2 场新建镜头' }).click();
  await expect(heading(page)).toHaveText('镜头 4');

  await scene.getByRole('button', { name: '第 2 场的更多操作' }).click();
  await page.getByRole('menuitem', { name: '改地点和时间…' }).click();
  const change = page.getByRole('dialog', { name: '改地点和时间' });
  await change.getByLabel('时间和光线').fill('正午');
  await change.getByRole('button', { name: '保存' }).click();
  await expect(change.getByRole('status')).toHaveText('已保存');
  await page.keyboard.press('Escape');
  const noon = list(page).getByRole('region', { name: '第 2 场 · 旧站台 · 正午' });
  await noon.getByRole('button', { name: '第 2 场的更多操作' }).click();
  await page.getByRole('menuitem', { name: '上移第 2 场' }).click();
  await expect(list(page).getByRole('region', { name: '第 1 场 · 旧站台 · 正午' })).toBeVisible();
  await expect.poll(numbers).toEqual(['3', '4', '2', '1']);

  // 删掉正在看的，去旁边的一个。
  await item(page, 4).hover();
  await list(page).getByRole('button', { name: '镜头 4的更多操作' }).click();
  await page.getByRole('menuitem', { name: '删除镜头 4' }).click();
  await answer(page, '删除镜头 4？它的台词也会一起删除', '删除');
  await expect(heading(page)).toHaveText('镜头 2');
  await expect.poll(numbers).toEqual(['3', '2', '1']);
  await list(page).getByRole('button', { name: '第 1 场的更多操作' }).click();
  await page.getByRole('menuitem', { name: '删除第 1 场' }).click();
  await answer(page, '里面还有镜头时不能删除', '删除');
  await expect(list(page).getByRole('alert')).toContainText('这一场里还有镜头，请先删除它们');
  await expect(list(page).getByRole('alert')).toBeInViewport();

  await list(page).getByRole('button', { name: '这一集的更多操作' }).click();
  await page.getByRole('menuitem', { name: '改这一集的标题…' }).click();
  const title = page.getByRole('dialog', { name: '第 1 集 · 重逢' });
  await title.getByLabel('标题').fill('再见');
  await title.getByRole('button', { name: '保存' }).click();
  await expect(page.getByRole('banner')).toContainText('第 1 集 · 再见');
});

test('选几个镜头一起生成：打开批量报价，只包括选中的', async ({ page }) => {
  const { addShot } = await openReadyShot(page, { name: '选几个' });
  await addShot({ action: '放下伞' });
  await addShot({ action: '回头' });
  await page.reload();
  await list(page).getByRole('button', { name: '选几个镜头一起生成' }).click();
  const bar = list(page).getByRole('region', { name: '选中的镜头' });
  await expect(bar.getByRole('button', { name: '一起生成…' })).toBeDisabled();
  for (const number of [1, 3]) {
    await list(page)
      .getByRole('button', { name: new RegExp(`^镜头 ${number} `) })
      .click();
  }
  await expect(bar).toContainText('选了 2 个镜头');
  await bar.getByRole('button', { name: '一起生成…' }).click();
  const dialog = page.getByRole('dialog', { name: '给选中的 2 个镜头生成' });
  await expect(dialog).toContainText('镜头 1');
  await expect(dialog).toContainText('镜头 3');
  await expect(dialog).not.toContainText('镜头 2');
  await page.keyboard.press('Escape');
  await bar.getByRole('button', { name: '不选了' }).click();
  await expect(item(page, 1)).toBeVisible();
});

test('从“分镜”进来直接打开要处理的；一集还没有场和镜头时，说明从哪里开始', async ({ page }) => {
  test.slow();
  const { addCandidates, addShot, episodeId, workId, send } = await openReadyShot(page, {
    name: '直接到',
  });
  await addShot();
  await addCandidates(1, await addShot());
  await page.goto(`/episodes/${episodeId}/shots`);
  await expect(heading(page)).toHaveText('镜头 3');
  await page.keyboard.press('1');
  await expect(tile(page, 1)).toContainText('已选用');
  await page.getByLabel('动作').fill('转过身');
  await save(page);
  await expect(item(page, 3)).toContainText('可能过期：动作改了');
  // 过期的直接到怎么处理的那几步。
  await item(page, 1).click();
  await expect(heading(page)).toHaveText('镜头 1');
  await openStep(page, '分镜');
  await expect(heading(page)).toHaveText('镜头 3');
  await expect(page.getByRole('region', { name: '下一步' })).toBeFocused();

  const empty = await send('post', `/api/works/${workId}/episodes`, {
    requestId: crypto.randomUUID(),
    title: '空的',
  });
  await page.goto(`/episodes/${empty.id}/shots`);
  await expect(page.getByText('还没有场。在左边点“新建一场”')).toBeVisible();
});

test('开场站位：拖动和方向键都会写成文字，存下来还能读回图上；自己写的可以改回去', async ({
  page,
}) => {
  await openReadyShot(page, { name: '站位' });
  await page.getByText('开场站位（可以留空').click();
  const text = page.getByLabel('开场站位', { exact: true });
  const person = page.getByRole('slider', { name: '阿栀的位置' });
  await person.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(text).toHaveValue('阿栀在左侧，面向镜头。');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(text).toHaveValue('阿栀在左侧靠后，背对镜头。');
  const form = page.locator('form').filter({ has: text });
  // 图不发给模型。有没有写那句话，说法不一样。
  await expect(form).toContainText('图只给你看，不会发给模型。下面写了话，才会告诉它谁站哪里。');
  const stage = page.locator('.blocking-stage');
  await stage.scrollIntoViewIfNeeded();
  const box = await stage.boundingBox();
  const from = await person.boundingBox();
  if (!box || !from) throw new Error('没有显示');
  await page.mouse.move(from.x + from.width / 2, from.y + 15);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.86, box.y + box.height * 0.6, { steps: 6 });
  await page.mouse.up();
  await expect(text).toHaveValue('阿栀在最右边，背对镜头。');
  await form.getByRole('button', { name: '保存' }).click();
  await expect(form.getByRole('status')).toHaveText('已保存');
  await expect(form).toContainText('图只给你看，不会发给模型。发给它的是下面这句话。');
  await page.reload();
  await expect(person).toHaveAttribute('aria-valuetext', '最右边，背对镜头');

  await text.fill('阿栀靠着柱子');
  await expect(page.getByText('现在的站位是自己写的')).toBeVisible();
  await person.focus();
  await page.keyboard.press('ArrowRight');
  await expect(text).toHaveValue('阿栀在右侧，面向镜头。');
  await page.getByRole('button', { name: '改回自己写的' }).click();
  await expect(text).toHaveValue('阿栀靠着柱子');
});

test('配音就在台词旁边：波形、试听，同时只放一句', async ({ page }) => {
  test.slow();
  await openReadyShot(page, { name: '波形', text: '你来了。' });
  await page.getByRole('button', { name: '加一句台词' }).click();
  await page.getByLabel('台词原文').last().fill('我等了很久很久，你终于来了。');
  await expect(page.getByText('保存之后才能配音')).toBeVisible();
  await save(page);
  await page.getByRole('button', { name: /^生成 2 句配音/ }).click();
  const speech = page.getByRole('region', { name: '配音', exact: true });
  await expect(speech.locator('.wave svg[data-ready=true]')).toHaveCount(2, { timeout: 30_000 });
  const playing = () =>
    speech
      .locator('audio')
      .evaluateAll((all) => (all as HTMLAudioElement[]).map((audio) => !audio.paused));
  await speech.getByRole('button', { name: /^播放配音候选 1：我等了/ }).click();
  await expect.poll(playing).toEqual([false, true]);
  await speech.getByRole('button', { name: /^播放配音候选 1：你来了/ }).click();
  await expect.poll(async () => (await playing())[1]).toBe(false);
});

for (const color of THEMES) {
  const check = checkAccessibility(color);
  test(`${color === 'dark' ? '深色' : '浅色'}下的无障碍检查：候选对比、放大、列表和对话框`, async ({
    page,
  }) => {
    test.slow();
    await page.addInitScript((value) => localStorage.setItem('theme', value), color);
    await page.setViewportSize({ width: 1440, height: 900 });
    const { addCandidates, addShot } = await openReadyShot(page, {
      name: `检查对比 ${color}`,
      text: '你来了。',
    });
    await page.getByRole('button', { name: /^生成 1 句/ }).click();
    await expect(page.getByText('自动用最新的')).toBeVisible({ timeout: 30_000 });
    await addCandidates(4);
    await addShot();
    await page.reload();
    await untilReady(page, 3);
    await compare(page).getByRole('slider', { name: '进度' }).fill('0.5');
    await check(page, '并排，四个候选');
    await page.keyboard.press('4');
    await expect(tile(page, 4)).toContainText('已选用');
    await page.getByRole('radio', { name: '重叠对比' }).check();
    await check(page, '重叠对比，已选用');
    await page.getByRole('button', { name: '放大阿栀的脸部特写，和候选对照' }).click();
    await expect(page.getByRole('dialog', { name: /和定稿对照/ })).toBeVisible();
    await check(page, '放大对照', { popup: true });
    await page.keyboard.press('Escape');
    await page.getByRole('radio', { name: '并排' }).check();
    await page.getByRole('button', { name: '候选 4生成时的内容和提示词' }).click();
    await expect(page.getByRole('dialog', { name: '候选 4生成时的内容' })).toBeVisible();
    await check(page, '生成时的内容', { popup: true });
    await page.keyboard.press('Escape');
    await page.getByText('开场站位（可以留空').click();
    await check(page, '开场站位');
    await list(page).getByRole('button', { name: '选几个镜头一起生成' }).click();
    await list(page)
      .getByRole('button', { name: /^镜头 2 / })
      .click();
    await check(page, '选几个镜头');
    await list(page).getByRole('button', { name: '不选了' }).last().click();
    await list(page).getByRole('button', { name: '第 1 场的更多操作' }).click();
    await expect(page.getByRole('menuitem', { name: '改地点和时间…' })).toBeVisible();
    await check(page, '场的菜单', { popup: true });
    await page.getByRole('menuitem', { name: '改地点和时间…' }).click();
    await expect(page.getByRole('dialog', { name: '改地点和时间' })).toBeVisible();
    await check(page, '改地点和时间', { popup: true });
    await page.keyboard.press('Escape');
    await openTab(page, '生成');
    const overflows = () =>
      page.evaluate(() =>
        ['.shot-list', '.workspace-main', '.inspector'].filter((selector) => {
          const element = document.querySelector(selector);
          return element && element.scrollWidth > element.clientWidth;
        }),
      );
    // 再窄一些也放得下，不会有东西跑到外面。
    for (const [width, height] of [
      [1680, 1050],
      [1440, 900],
      [1280, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      for (const tab of ['画面和台词', '记录', '生成'] as const) {
        await openTab(page, tab);
        await expect.poll(overflows, `${width} 宽，${tab}`).toEqual([]);
      }
    }
    await check(page, '1280 宽');
  });
}
