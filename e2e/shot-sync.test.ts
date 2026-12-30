/// <reference lib="dom" />
import { expect, type Page, test } from '@playwright/test';
import { setStep } from './sand-ai.ts';
import {
  answer,
  choose,
  comeBack,
  fromShotMenu,
  listedShot,
  openReadyShot,
  openTab,
  save,
  shotList,
  stayBehind,
} from './support.ts';

/** 分镜页的左边、中间和右边要一起更新，不用换个镜头再回来。 */
const SLOW = { timeout: 45_000 };
const tile = (page: Page, number: number) =>
  page.getByRole('article', { name: `候选 ${number}`, exact: true });
const middle = (page: Page) => page.getByRole('region', { name: '候选', exact: true });
const records = (page: Page) => page.getByRole('tab', { name: /^记录/ });
const playable = (page: Page) =>
  page.locator('.tile-picture video').evaluateAll((all) =>
    (all as HTMLVideoElement[]).map(({ readyState, currentTime, paused }) => ({
      ready: readyState >= 3,
      time: currentTime,
      paused,
    })),
  );

test('在这一页补齐整集：做完之后，左边、中间和右边都有新的配音和候选', async ({ page }) => {
  test.slow();
  const { addShot } = await openReadyShot(page, { name: '一起更新', text: '你来了。' });
  await addShot({ action: '转身' });
  await page.reload();
  await expect(middle(page)).toContainText('还没有候选');
  const fill = async () => {
    await shotList(page).getByRole('button', { name: '补齐整集' }).click();
    const dialog = page.getByRole('dialog', { name: '补齐整集' });
    await dialog.locator('.batch-total').getByRole('button', { name: /^做/ }).click();
    await expect(dialog.getByRole('status')).toContainText('个任务');
    await dialog.getByRole('button', { name: '关闭' }).click();
  };
  await fill();
  const speech = page.getByRole('region', { name: '配音', exact: true });
  await expect(speech.getByText('自动用最新的')).toBeVisible(SLOW);
  await expect(listedShot(page, 1)).toContainText('没生成');
  await fill();
  await expect(middle(page)).toContainText('正在生成 1 个候选');
  await expect(tile(page, 1)).toBeVisible(SLOW);
  await expect(listedShot(page, 1)).toContainText('1 个候选，待选用');
  await expect(middle(page)).toContainText('1 个候选');
  await expect(records(page)).toContainText('2');
  // 每个镜头花了多少，列表里就看得到。
  await expect(listedShot(page, 1).locator('.side-spent')).toHaveText('模拟 2.51 元');
  await expect(listedShot(page, 2).locator('.side-spent')).toHaveText('模拟 2.50 元');
});

test('改这一场的时间，中间的标题跟着变；挪动镜头之后，右边前后的镜头也跟着变', async ({ page }) => {
  const { addShot } = await openReadyShot(page, { name: '标题跟着变' });
  await addShot();
  await page.reload();
  await choose(shotList(page).getByRole('button', { name: '第 1 场的更多操作' }), '改地点和时间…');
  const dialog = page.getByRole('dialog', { name: '改地点和时间' });
  await dialog.getByLabel('时间和光线').fill('正午');
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(dialog.getByRole('status')).toHaveText('已保存');
  await page.keyboard.press('Escape');
  await expect(middle(page)).toContainText('旧站台 · 正午');
  const box = page.getByRole('region', { name: '和谁一起生成' });
  await expect(box).toContainText('和后面的镜头 2 合成一段');
  await fromShotMenu(page, 1, '下移');
  await expect(box).toContainText('和前面的镜头 2 合成一段');
});

test('别的窗口改了内容、做了候选：回来就是最新的；写到一半的不动', async ({ page }) => {
  await stayBehind(page);
  test.slow();
  const { addCandidates, change, shotId } = await openReadyShot(page, { name: '别处改了' });
  const action = page.getByLabel('动作');
  await change(`/api/shots/${shotId}`, 2, { action: '别处写的' });
  await addCandidates(1);
  await expect(action).toHaveValue('抬起伞沿');
  await comeBack(page);
  await expect(action).toHaveValue('别处写的');
  await expect(tile(page, 1)).toBeVisible();
  await expect(listedShot(page, 1)).toContainText('别处写的');
  await expect(listedShot(page, 1)).toContainText('1 个候选，待选用');

  await action.fill('写到一半');
  await change(`/api/shots/${shotId}`, 3, { action: '又改了' });
  await comeBack(page);
  await expect(listedShot(page, 1)).toContainText('又改了');
  await expect(tile(page, 1)).toContainText('可能过期');
  await expect(action).toHaveValue('写到一半');
  await save(page);
  await expect(page.getByRole('alert')).toContainText('动作：又改了');
});

test('别的窗口合成了一段：付费的地方不会自己变，点了才换成新的分法', async ({ page }) => {
  const { addShot, send, shotId } = await openReadyShot(page, { name: '别处合成了' });
  const second = await addShot();
  await page.reload();
  await openTab(page, '生成');
  const generate = page.getByRole('button', { name: /^生成视频，预计 2\.50 元/ });
  await expect(generate).toBeEnabled();
  const first = await (await page.request.get(`/api/shots/${shotId}`)).json();
  await send('post', '/api/segments/regroup', {
    segments: [first.segment.id, second.segment.id],
    groups: [[first.id, second.id]],
  });
  await comeBack(page);
  const notice = page.getByText('镜头 1 的分法在别处改过了');
  await expect(notice).toBeInViewport();
  await expect(page.getByRole('button', { name: /^生成视频/ })).toBeDisabled();
  await page.getByRole('button', { name: '换成最新的' }).click();
  await expect(notice).toBeHidden();
  await expect(page.getByRole('button', { name: /^生成视频，预计 5\.00 元/ })).toBeEnabled();
});

test('站位写到一半时别处合成了一段：写的能带过去存上，也能放弃', async ({ page }) => {
  const { addShot, change, send, shotId } = await openReadyShot(page, { name: '站位带过去' });
  const second = await addShot();
  const { segment } = await (await page.request.get(`/api/shots/${shotId}`)).json();
  const blocking = '原来写好的站位';
  await change(`/api/segments/${segment.id}`, segment.version, { blocking });
  await page.reload();
  const text = page.getByLabel('开场站位', { exact: true });
  const action = page.getByLabel('动作');
  await text.fill('阿栀靠着柱子');
  await action.fill('写到一半');
  const read = async (id: string) =>
    (await (await page.request.get(`/api/shots/${id}`)).json()).segment;
  const regroup = async (groups: string[][]) => {
    const segments = new Set([(await read(shotId)).id, (await read(second.id)).id]);
    await send('post', '/api/segments/regroup', { segments: [...segments], groups });
    await comeBack(page);
  };
  await regroup([[shotId, second.id]]);
  const notice = page.getByText('镜头 1 的分法在别处改过了');
  await expect(notice).toBeInViewport();
  await page.getByRole('button', { name: '换成最新的，写的都留着' }).click();
  await expect(notice).toBeHidden();
  await expect(page.getByRole('region', { name: '和谁一起生成' })).toContainText('合成了一段');
  await expect(text).toHaveValue('阿栀靠着柱子');
  await expect(action).toHaveValue('写到一半');
  // 换成原来写的，还能再换回自己的。
  await page.getByRole('button', { name: '用原来写的' }).click();
  await expect(text).toHaveValue('原来写好的站位');
  await page.getByRole('button', { name: '改回自己写的' }).click();
  await expect(text).toHaveValue('阿栀靠着柱子');
  await expect(page.getByRole('button', { name: '用原来写的' })).toBeVisible();
  const form = page.locator('form').filter({ has: text });
  await form.getByRole('button', { name: '保存' }).click();
  await expect(form.getByRole('status')).toHaveText('已保存');
  expect((await read(shotId)).blocking).toBe('阿栀靠着柱子');
  await page.locator('#content').getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#content').getByRole('status')).toHaveText('已保存');

  await text.fill('不要了');
  await regroup([[shotId], [second.id]]);
  await page.getByRole('button', { name: '放弃没保存的，换成最新的' }).click();
  await expect(notice).toBeHidden();
  await expect(text).not.toHaveValue('不要了');
  // 换到别的镜头再回来，之前带过来的不会又冒出来。
  await listedShot(page, 2).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('镜头 2');
  await listedShot(page, 1).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('镜头 1');
  await expect(action).toHaveValue('写到一半');
  await expect(page.getByText('有未保存的修改')).toHaveCount(0);
});

test('合成一段的，列表里只写一次整段的花费，下一个写明一起算', async ({ page }) => {
  test.slow();
  const { addCandidates, addShot, send, shotId } = await openReadyShot(page, { name: '一起算' });
  const second = await addShot();
  const first = await (await page.request.get(`/api/shots/${shotId}`)).json();
  const { segments } = await send('post', '/api/segments/regroup', {
    segments: [first.segment.id, second.segment.id],
    groups: [[shotId, second.id]],
  });
  await addCandidates(1, { id: shotId, segment: { id: segments[0].id } });
  await page.reload();
  await expect(listedShot(page, 1).locator('.side-spent')).toHaveText('模拟 5.00 元');
  await expect(listedShot(page, 2).locator('.side-spent')).toHaveText('和上面的一起算');
  await expect(shotList(page)).toContainText('花费 5.00 元（模拟，没有花钱）');
});

test('别的窗口新建了角色，又加进这个镜头：回来后出场角色和站位图上都有', async ({ page }) => {
  const story = await openReadyShot(page, { name: '新来的人' });
  await page.getByText('开场站位（可以留空').click();
  const { cast } = await addPeople(story, ['小雨']);
  await story.change(`/api/shots/${story.shotId}`, 2, { cast });
  await comeBack(page);
  await expect(page.getByRole('button', { name: '移除小雨 · 常服' })).toBeVisible();
  await expect(page.getByRole('slider', { name: '小雨的位置' })).toBeVisible();
  await expect(page.getByText('未知角色')).toHaveCount(0);
});

test('在这一页做了别的事，刚好发现价格在别处变了：付费按钮先停住，不会直接按成新的价格', async ({
  page,
}) => {
  await stayBehind(page);
  const action = '抬起伞沿，挪动时发现变了';
  await setStep(action, 'pending');
  const { addShot, change, shotId } = await openReadyShot(page, { name: '挪动时发现', action });
  await addShot();
  await page.reload();
  await openTab(page, '生成');
  const panel = page.getByRole('region', { name: '生成视频', exact: true });
  await choose(panel.getByLabel('视频模型'), 'MAGI-2');
  await answer(page, 'MAGI-2 会真的花钱，要用它吗？', '用 MAGI-2');
  const pay = panel.getByRole('button', { name: /^花 .* 生成视频/ });
  await expect(pay).toHaveText('花 1.50 元 生成视频（批量）');
  await expect(pay).toBeEnabled();
  await change(`/api/shots/${shotId}`, 2, { durationMs: 20_000 });
  await fromShotMenu(page, 2, '上移');
  await expect(pay).toHaveText('花 6.00 元 生成视频（批量）');
  await expect(pay).toBeDisabled();
  await expect(panel).toContainText('刚才是 MAGI-2（批量），1.50 元');
});

test('并排的有一个读不出来：写明是哪个，其余的照样一起放、可以选用；重试之后三个一起放', async ({
  page,
}) => {
  test.slow();
  const { addCandidates, shotId } = await openReadyShot(page, { name: '有一个读不出来' });
  await addCandidates(3);
  const { candidates } = await (await page.request.get(`/api/shots/${shotId}/jobs`)).json();
  const url = `**/api/media/${candidates[1].result.mediaId}`;
  await page.route(url, (route) => route.fulfill({ status: 500, body: '' }));
  await page.reload();
  const broken = tile(page, 2).getByRole('alert');
  await expect(broken).toContainText('候选 2的视频没有读到');
  await page.getByRole('button', { name: '同步播放' }).click();
  await expect
    .poll(async () => (await playable(page)).map(({ time }) => time > 0.5))
    .toEqual([true, false, true]);
  await page.getByRole('button', { name: '暂停' }).first().click();
  const [first, , third] = await playable(page);
  expect(first?.time).toBe(third?.time);
  await expect(middle(page)).not.toContainText(/[a-z]{4,} [a-z]{3,}/);

  await page.unroute(url);
  await broken.getByRole('button', { name: '重试' }).click();
  await expect(broken).toBeHidden();
  await expect
    .poll(async () => new Set((await playable(page)).map(({ time }) => time)).size)
    .toBe(1);
  await page.getByRole('button', { name: '同步播放' }).click();
  await expect
    .poll(async () => (await playable(page)).filter(({ paused }) => !paused).length)
    .toBe(3);
});

test('并排的有一个一直没有回答：很快就放别的，进度照样走；它读到之后自己跟上', async ({ page }) => {
  test.slow();
  const { addCandidates, shotId } = await openReadyShot(page, { name: '一直没有回答' });
  await addCandidates(3);
  const { candidates } = await (await page.request.get(`/api/shots/${shotId}/jobs`)).json();
  const release = Promise.withResolvers<void>();
  // 列表是新的在前：第 3 个，默认放的就是它的声音。
  await page.route(`**/api/media/${candidates[0].result.mediaId}`, async (route) => {
    await release.promise;
    await route.fallback();
  });
  await page.reload();
  await expect.poll(async () => (await playable(page)).filter(({ ready }) => ready).length).toBe(2);
  await page.getByRole('button', { name: '同步播放' }).click();
  const at = page.getByRole('region', { name: '候选', exact: true }).getByLabel('进度');
  await expect
    .poll(async () => Number(await at.inputValue()), { timeout: 3500 })
    .toBeGreaterThan(0.5);
  await expect(tile(page, 3).getByRole('alert')).toContainText('候选 3还没有读到');
  await page.getByRole('button', { name: '循环', exact: true }).click();
  release.resolve();
  await expect(tile(page, 3).getByRole('alert')).toBeHidden();
  await expect
    .poll(async () => (await playable(page)).filter(({ paused }) => !paused).length)
    .toBe(3);
});

test('带着写的换过去时正好没读到：再点别的镜头先问，留下来重新读到之后写的还在', async ({
  page,
}) => {
  const { addShot, send, shotId } = await openReadyShot(page, { name: '没读到也要问' });
  const second = await addShot();
  await page.reload();
  const action = page.getByLabel('动作');
  await action.fill('写到一半');
  const first = await (await page.request.get(`/api/shots/${shotId}`)).json();
  await send('post', '/api/segments/regroup', {
    segments: [first.segment.id, second.segment.id],
    groups: [[shotId, second.id]],
  });
  await comeBack(page);
  const url = `**/api/shots/${shotId}`;
  await expect(page.getByText('镜头 1 的分法在别处改过了')).toBeVisible();
  await page.route(url, (route) => route.abort());
  await page.getByRole('button', { name: '换成最新的，写的都留着' }).click();
  await expect(action).toBeHidden();
  await listedShot(page, 2).click();
  const question = page.getByRole('alertdialog', { name: '有未保存的修改' });
  await question.getByRole('button', { name: '留在这里' }).click();
  await page.unroute(url);
  await page.getByRole('main').getByRole('button', { name: '重试' }).click();
  await expect(action).toHaveValue('写到一半');

  // 说了不要，就不再问，也不会又冒出来。
  await listedShot(page, 2).click();
  await question.getByRole('button', { name: '离开，不保存' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('镜头 2');
  await listedShot(page, 1).click();
  await expect(action).toHaveValue('抬起伞沿');
});

test('视频半分钟没有回答：给出“重试”，重新请求；只有这一个候选时也一样', async ({ page }) => {
  test.slow();
  const { addShot, addCandidates, shotId } = await openReadyShot(page, { name: '半分钟没有回答' });
  const single = await addShot();
  await Promise.all([addCandidates(2), addCandidates(1, single)]);
  const alone = await page.context().newPage();
  for (const [one, id] of [
    [page, shotId],
    [alone, single.id],
  ] as const) {
    const { candidates } = await (await page.request.get(`/api/shots/${id}/jobs`)).json();
    // 先离开原来的页面：候选刚做好，它自己也会去读，那样挂着的就是它的那一次。
    await one.goto('about:blank');
    let asked = 0;
    await one.route(`**/api/media/${candidates[0].result.mediaId}`, async (route) => {
      asked += 1;
      // 第一次一直挂着。
      if (asked > 1) await route.fallback();
    });
    await one.goto(`/shots/${id}`);
  }
  await expect.poll(async () => (await playable(page)).filter(({ ready }) => ready).length).toBe(1);
  await page.getByRole('button', { name: '同步播放' }).click();
  await alone.getByRole('button', { name: '播放', exact: true }).first().click();
  await expect(tile(page, 2).getByRole('alert')).toContainText('候选 2还没有读到');
  for (const [one, number] of [
    [page, 2],
    [alone, 1],
  ] as const) {
    const problem = tile(one, number).getByRole('alert');
    await expect(problem).toContainText(`候选 ${number}的视频没有读到`, SLOW);
    await problem.getByRole('button', { name: '重试' }).click();
    await expect(problem).toBeHidden();
    await expect.poll(async () => (await playable(one)).every(({ ready }) => ready)).toBe(true);
  }
  const play = middle(alone).getByRole('button', { name: '播放', exact: true });
  await play.click();
  await expect.poll(async () => (await playable(alone))[0]?.paused).toBe(false);
});

test('名字很长、窗口只有 1280 宽时，定稿不盖住中间，花费的字不挤到旁边', async ({ page }) => {
  test.slow();
  await page.setViewportSize({ width: 1280, height: 800 });
  const story = await openReadyShot(page, { name: '放得下' });
  await story.addCandidates(3);
  const { cast } = await addPeople(story, ['名字特别特别长的一位老站长先生', '陆沉']);
  await story.change(`/api/shots/${story.shotId}`, 2, { cast });
  await page.reload();
  await expect(tile(page, 3)).toBeVisible();
  await expect(
    page.getByRole('button', { name: '名字特别特别长的一位老站长先生', exact: true }),
  ).toBeVisible();
  const outside = () =>
    page.evaluate(() => {
      const problems: string[] = [];
      const check = (inner: Element, outer: Element, what: string) => {
        const [a, b] = [inner.getBoundingClientRect(), outer.getBoundingClientRect()];
        if (a.right > b.right + 1) problems.push(`${what}：${a.right} > ${b.right}`);
      };
      const column = document.querySelector('.compare-references');
      for (const one of document.querySelectorAll('.compare-references *')) {
        if (column) check(one, column, `定稿 ${one.className}`);
      }
      const stage = document.querySelector('.tiles');
      if (
        column &&
        stage &&
        column.getBoundingClientRect().right > stage.getBoundingClientRect().left
      )
        problems.push('定稿盖住了中间');
      for (const one of document.querySelectorAll('.candidate-tile')) {
        for (const text of one.querySelectorAll('.tile-info, .tile-info *')) {
          check(text, one, `候选 ${text.className}`);
        }
      }
      return problems;
    });
  await expect.poll(outside).toEqual([]);
});

test('拖好站位之后又加人、去掉人：摆好的都不动；可以照图上的写进去', async ({ page }) => {
  const story = await openReadyShot(page, { name: '站位加人' });
  const { cast } = await addPeople(story, ['陆沉', '小雨']);
  await story.change(`/api/shots/${story.shotId}`, 2, { cast: cast.slice(0, 2) });
  await page.reload();
  const person = (name: string) => page.getByRole('slider', { name: `${name}的位置` });
  const text = page.getByLabel('开场站位', { exact: true });
  await person('阿栀').focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowUp');
  await person('陆沉').focus();
  await page.keyboard.press('ArrowLeft');
  const placed = '阿栀在最左边靠后，朝右；陆沉在中间，朝左。阿栀和陆沉相隔两步。';
  await expect(text).toHaveValue(placed);

  await choose(page.getByRole('button', { name: '添加出场角色' }), '小雨 · 常服');
  await expect(person('阿栀')).toHaveAttribute('aria-valuetext', '最左边靠后，朝右');
  await expect(person('陆沉')).toHaveAttribute('aria-valuetext', '中间，朝左');
  await expect(person('小雨')).toBeVisible();
  await expect(page.getByText('现在的站位是自己写的')).toHaveCount(0);
  await expect(page.getByText('小雨还没有写进站位')).toBeVisible();
  // 没有拖之前，文字不会自己变。
  await expect(text).toHaveValue(placed);
  await person('小雨').focus();
  await page.keyboard.press('ArrowDown');
  await expect(text).toHaveValue(/^阿栀在最左边靠后，朝右；小雨在左侧，朝右；陆沉在中间，朝左。/);

  await page.getByRole('button', { name: /^去掉陆沉|^移除陆沉|陆沉.*(移除|去掉|删除)/ }).click();
  await expect(page.getByText('站位里还写着陆沉')).toBeVisible();
  await page.getByRole('button', { name: '照图上的写' }).click();
  await expect(text).toHaveValue('阿栀在最左边靠后，朝右；小雨在左侧，朝右。阿栀和小雨相隔一步。');
});

/** 再建几个角色，每人一个还没定稿的造型。返回和原来的阿栀一起出场的写法。 */
async function addPeople(
  { workId, characterId, lookId, create }: Awaited<ReturnType<typeof openReadyShot>>,
  names: string[],
) {
  const cast = [{ characterId, lookId }];
  for (const name of names) {
    const character = await create(`/api/works/${workId}/characters`, { name, appearance: '' });
    const look = await create(`/api/characters/${character.id}/looks`, {
      name: '常服',
      description: '',
    });
    cast.push({ characterId: character.id, lookId: look.id });
  }
  return { cast };
}
