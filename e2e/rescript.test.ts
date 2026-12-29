/// <reference lib="dom" />
import type { PartialQuote, Shot } from '@green-fruit/shared';
import { expect, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { bar, change, decide, NEW, OLD, openCompare, openConfirmed, produce } from './rescript.ts';
import { SLOW, steps } from './script.ts';
import { answer, dropNextRequest, loseNextResponse, stayBehind } from './support.ts';

/** 换剧本：逐处对照，由主人决定，一次改好，还能撤销。比较和写库的规则在单元和接口测试里。 */

test('从剧本页换剧本：逐处决定，看清楚会改什么，一次改好，再整个撤销', async ({ page }) => {
  const { work, url } = await openConfirmed(page, '换剧本');
  await openCompare(page);
  await expect(page).toHaveURL(/\/script\/compare\?of=.+&to=.+/);
  await expect(page.getByText('确认之前不会动任何镜头，也不花钱')).toBeVisible();
  await expect(steps(page).getByRole('link', { name: '剧本' })).toHaveAttribute(
    'aria-current',
    'step',
  );

  // 只改了字的台词和动作一次接受；删掉的默认保留镜头；其余没有替主人决定。
  await expect(bar(page)).toContainText('还有 3 处没有决定');
  await page.getByRole('button', { name: '只改了字的都照新的改（2）' }).click();
  await expect(change(page, /^镜头 1 台词/).getByRole('radio', { name: '照新的改' })).toBeChecked();
  const gone = change(page, /^镜头 3 /);
  await expect(gone.getByRole('radio', { name: '保留镜头' })).toBeChecked();
  await expect(gone).toContainText('这个镜头还没有花过钱');
  await decide(page, /^镜头 3 /, '删掉镜头');

  // 自己写动作，先填好建议的。
  await decide(page, /^镜头 5 动作/, '我自己来');
  const action = change(page, /^镜头 5 动作/).getByLabel('动作', { exact: true });
  await expect(action).toHaveValue('车厢里的灯闪了两下，又亮了起来。');
  await action.fill('车厢里的灯闪了两下，又亮了起来。阿栀睁开眼。');

  // 新加的一场，按标题先摆好；不认识的人由主人说是不是台词。
  const added = change(page, /^新加的/);
  await decide(page, /^新加的/, '做成新镜头');
  await expect(added.getByLabel('地点')).toHaveValue('医院天台');
  await added.getByRole('button', { name: '冒号后面是台词' }).click();
  await expect(added.getByLabel('新角色的称呼')).toHaveValue('护士');
  await expect(added.getByLabel('台词', { exact: true })).toHaveValue(
    '他昨天夜里就醒了，一直在等你。',
  );

  await expect(bar(page)).toContainText('都决定好了');
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  const dialog = page.getByRole('dialog', { name: '确认之前，看一遍会改什么' });
  await expect(dialog).toContainText('照新的改 2 处，自己写或者用模型拆的 2 处');
  await expect(dialog.getByRole('list', { name: '影响' })).toContainText('新建角色：护士');
  await expect(dialog.getByRole('list', { name: '改动' }).getByRole('listitem')).toHaveText([
    '新的一场 · 医院天台：新加',
    '镜头 1：改了台词',
    '镜头 5：改了动作',
    '镜头 6：新加',
    '镜头 7：新加',
    '镜头 3：删掉',
  ]);
  await dialog.getByRole('button', { name: '全部改好' }).click();

  // 改好之后看得到改了什么，镜头里也是新的。
  await expect(page.getByRole('button', { name: '撤销这一次' })).toBeVisible();
  await page.getByRole('link', { name: '镜头 5：改了动作' }).click();
  await expect(page.getByLabel('动作', { exact: true })).toHaveValue(/阿栀睁开眼/);
  await page.goBack();

  // 原来的剧本写明已经换过，还能换回去；新的不用再拆。
  await page.goto(url);
  await expect(page.getByText('后来换过剧本，镜头现在对应的不是这一份')).toBeVisible();
  await expect(page.getByRole('link', { name: '换回这一份' })).toBeVisible();
  await page.goto(`/works/${work.id}/script`);
  await expect(page.getByRole('heading', { name: '已经用它换过剧本' })).toBeVisible();
  await page.getByRole('link', { name: '看换了什么' }).click();

  await page.getByRole('button', { name: '撤销这一次' }).click();
  expect(await answer(page, '撤销这一次换剧本？', '撤销')).toContain('新加的 2 个镜头会删掉');
  await expect(page.getByText('已撤销', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '撤销这一次' })).toHaveCount(0);
  await expect(steps(page).getByRole('link', { name: '分镜' })).toContainText('0 / 5');
});

test('场次标题变了：镜头换了场要问；中间加了标题能分成新的一场；空了的场写明去掉', async ({
  page,
}) => {
  const { url } = await openConfirmed(page, '标题变了');
  // 第二场的标题删掉，两场合成一场。
  await openCompare(page, OLD.replace('1-2 末班车厢 夜 内\n', ''));
  const moved = change(page, /^换了场：镜头 4、5/);
  await expect(moved).toContainText('场次标题变了，照新剧本应该在第 1 场');
  await expect(bar(page)).toContainText('还有 1 处没有决定');
  await decide(page, /^换了场/, '挪过去');
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  const dialog = page.getByRole('dialog', { name: '确认之前，看一遍会改什么' });
  await expect(dialog.getByRole('list', { name: '改动' })).toContainText(
    '第 2 场 · 末班车厢 · 夜，内景：标题删掉了，里面也没有镜头了，去掉',
  );
  await dialog.getByRole('button', { name: '全部改好' }).click();
  await expect(page.getByRole('button', { name: '撤销这一次' })).toBeVisible();

  // 换回原来的：又多了一个标题，后面的镜头分成新的一场。
  await page.goto(url);
  await page.getByRole('link', { name: '换回这一份' }).click();
  const parted = change(page, /^新的一场第 7 段/);
  await expect(parted).toContainText('后面的镜头 4、5也在这新的一场里');
  await expect(parted.getByRole('button', { name: '交给模型拆' })).toHaveCount(0);
  await decide(page, /^新的一场/, '我自己来');
  await expect(parted.getByLabel('地点')).toHaveValue('末班车厢');
  await parted.getByLabel('时间和光线').fill('深夜，内景');
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  await expect(dialog.getByRole('list', { name: '改动' })).toContainText(
    '新的一场 · 末班车厢：新加',
  );
  await dialog.getByRole('button', { name: '全部改好' }).click();
  await expect(page.getByRole('button', { name: '撤销这一次' })).toBeVisible();
});

test('一个镜头的动作有两处要改，一处自己写：看得到合起来的样子；合不起来时请主人写在一起', async ({
  page,
}) => {
  const script = `第 1 集 重逢
1-1 旧站台 夜 外
雨停了。
灯灭了。
阿栀：你怎么还站在这里，不进去躲一躲雨？`;
  await openConfirmed(page, '合起来的动作', { text: script, merged: true });
  await openCompare(page, script.replace('雨停了', '雪停了').replace('灯灭了', '灯亮了'));
  const cards = change(page, /^镜头 1 动作/);
  await expect(cards).toHaveCount(2);
  await cards.nth(1).getByText('照新的改', { exact: true }).click();
  await cards.nth(0).getByText('我自己来', { exact: true }).click();
  const action = cards.nth(0).getByLabel('动作', { exact: true });
  const before = await action.inputValue();
  await action.fill(before.replace('雪停了', '雪停了很久'));
  await expect(cards.nth(0).getByRole('status')).toContainText('雪停了很久');
  await expect(cards.nth(0).getByRole('status')).toContainText('灯亮了');

  await action.fill('全都重写了。');
  await expect(cards.nth(0).getByRole('alert')).toContainText('合不起来');
  await expect(cards.nth(0).getByRole('alert')).toContainText('灯亮了');
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  await expect(bar(page).getByRole('alert')).toContainText('请写在一起');
  await cards.nth(0).getByRole('button', { name: '都用我写的这一份' }).click();
  await expect(cards.nth(1).getByRole('radio', { name: '我自己来' })).toBeChecked();
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  await expect(
    page.getByRole('dialog').getByRole('region', { name: '合起来的动作' }),
  ).toContainText('全都重写了。');
});

test('一段里几个人的话分不清：不给照新的改，把新旧两边都摆出来，由主人自己写', async ({ page }) => {
  const script = `第 1 集 重逢
1-1 旧站台 夜 外
阿栀：“走吧，车要开了。”陆沉：“我再等一会儿。”`;
  const text = '阿栀：走吧，车要开了。她看着远处说：再等一会儿。';
  await openConfirmed(page, '分不清', { text: script });
  await openCompare(page, script.replace(/阿栀：.+$/, text));
  const line = change(page, /^镜头 1 台词/).first();
  await expect(line).toContainText('这一段里几个人的话分不清，请自己改');
  await expect(line).toContainText(text);
  await expect(line).toContainText('陆沉：“我再等一会儿。”');
  await expect(line.getByRole('radio')).toHaveCount(2);
  await line.getByText('我自己来', { exact: true }).click();
  await expect(line.getByLabel('台词', { exact: true })).toHaveValue('走吧，车要开了。');
});

test('已经配好音、选用过的：写明几个会过期、重做大约多少钱、删掉的花过多少', async ({ page }) => {
  test.setTimeout(60_000);
  const { work, episode } = await openConfirmed(page, '花过钱的');
  await produce(page, work.id, episode);
  await openCompare(page);
  const line = change(page, /^镜头 1 台词/);
  await expect(line).toContainText(
    '1 次配音、1 个视频候选会变成可能过期（1 个正在选用），各重做一次约',
  );
  await expect(line).toContainText('模拟，没有花钱');
  await expect(change(page, /^镜头 3 /)).toContainText(/这个镜头已经花费 \d+\.\d\d 元/);
  await page.getByRole('button', { name: /^只改了字的都/ }).click();
  await page.getByRole('button', { name: /^其余的都保持原样/ }).click();
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  const dialog = page.getByRole('dialog', { name: '确认之前，看一遍会改什么' });
  await expect(dialog).toContainText('1 次配音、1 个视频候选会变成可能过期（1 个正在选用）');
  await dialog.getByRole('button', { name: '全部改好' }).click();
  await page.getByRole('link', { name: '镜头 1：改了台词' }).click();
  await expect(page.getByText('可能过期').first()).toBeVisible();
});

test('决定到一半，离开前先问；没有决定的带主人过去，全部能用键盘做', async ({ page }) => {
  await openConfirmed(page, '决定到一半');
  await openCompare(page);
  await bar(page).getByRole('button', { name: '去看下一处' }).press('Enter');
  const first = change(page, /^镜头 1 台词/);
  await expect(first).toBeFocused();
  await expect(first).toBeInViewport();
  // 先到镜头的链接，再到选项。单选没有选过时，方向键选中。
  await page.keyboard.press('Tab');
  await expect(first.getByRole('link', { name: /镜头 1/ })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowRight');
  await expect(first.getByRole('radio', { name: '保持原样' })).toBeChecked();
  await expect(bar(page)).toContainText('还有 2 处没有决定');

  await page.getByRole('link', { name: '作品', exact: true }).click();
  await answer(page, '有未保存的修改', '留在这里');
  await expect(first.getByRole('radio', { name: '保持原样' })).toBeChecked();

  // 写得不完整时，说清楚差什么，并停在那一处。
  await page.getByRole('button', { name: /^其余的都保持原样/ }).click();
  await decide(page, /^新加的/, '做成新镜头');
  await change(page, /^新加的/)
    .getByLabel('地点')
    .fill('');
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  await expect(bar(page).getByRole('alert')).toHaveText('请填写新的一场在哪里');
  await expect(change(page, /^新加的/)).toBeFocused();
  // 只滚动对照的内容，顶栏一直在。
  await expect(steps(page)).toBeInViewport({ ratio: 1 });
});

test('确认之前别处改了镜头：一处都不改，写明原因，决定和写过的都还在', async ({ page }) => {
  await stayBehind(page);
  const { episode, send } = await openConfirmed(page, '别处改过');
  await openCompare(page);
  await page.getByRole('button', { name: /^只改了字的都/ }).click();
  await decide(page, /^镜头 5 动作/, '我自己来');
  const action = change(page, /^镜头 5 动作/).getByLabel('动作', { exact: true });
  await action.fill('我写的动作');
  await page.getByRole('button', { name: /^其余的都保持原样/ }).click();
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  const confirm = page.getByRole('button', { name: '全部改好' });
  await expect(confirm).toBeEnabled();

  const scene = episode.scenes[0]?.id;
  await send(`/api/scenes/${scene}/shots`, { requestId: crypto.randomUUID() });
  await confirm.click();
  await expect(bar(page).getByRole('alert')).toContainText('一处都没有改');
  await expect(bar(page).getByRole('alert')).toBeInViewport();
  await expect(action).toHaveValue('我写的动作');
  await expect(bar(page)).toContainText('都决定好了');

  // 看过最新的，再确认就好。
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  await confirm.click();
  await expect(page.getByRole('button', { name: '撤销这一次' })).toBeVisible();
});

test('对照开着时，别处刚存好的台词不会被盖掉：只有那一处要重新决定；没碰到的改动不用再来一遍', async ({
  page,
}) => {
  await stayBehind(page);
  const { episode, send } = await openConfirmed(page, '两边同时改');
  await openCompare(page);
  await page.getByRole('button', { name: /^只改了字的都/ }).click();
  await decide(page, /^镜头 5 动作/, '我自己来');
  const action = change(page, /^镜头 5 动作/).getByLabel('动作', { exact: true });
  await action.fill('我写的动作');
  await page.getByRole('button', { name: /^其余的都保持原样/ }).click();

  const shots = episode.scenes.flatMap((scene) => scene.shots);
  const read = async (shotId: string): Promise<Shot> =>
    (await page.request.get(`/api/shots/${shotId}`)).json();
  const all = await Promise.all(shots.map((shot) => read(shot.id)));
  const spoken = all.find(({ lines }) => lines[0]?.text.startsWith('你怎么还站在这里'));
  const save = async (shot: Shot | undefined, changes: object) => {
    const response = await page.request.patch(`/api/shots/${shot?.id}`, {
      headers: { origin: new URL(page.url()).origin },
      data: { version: shot?.version, saveId: crypto.randomUUID(), ...changes },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  const lines = spoken?.lines.map((line) => ({ ...line, text: '另一个人刚写的。' }));
  await save(spoken, { lines });

  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  await expect(bar(page).getByRole('alert')).toContainText('一处都没有改');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(bar(page)).toContainText('还有 1 处没有决定');
  const line = change(page, /^镜头 1 台词/);
  await expect(line).toContainText('刚在别处变过，请重新决定');
  await expect(line).toContainText('另一个人刚写的。');
  await expect(action).toHaveValue('我写的动作');
  expect((await read(spoken?.id ?? '')).lines[0]?.text).toBe('另一个人刚写的。');

  await decide(page, /^镜头 1 台词/, '保持原样');
  // 又在别处改了没有要决定的地方：重新读一遍就接着算，不用主人再来一次。
  await send(`/api/scenes/${episode.scenes[0]?.id}/shots`, { requestId: crypto.randomUUID() });
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  await page.getByRole('button', { name: '全部改好' }).click();
  await expect(page.getByRole('button', { name: '撤销这一次' })).toBeVisible();
  expect((await read(spoken?.id ?? '')).lines[0]?.text).toBe('另一个人刚写的。');
});

test('要删掉的镜头刚在别处改过：不会照着以前的决定删掉', async ({ page }) => {
  await stayBehind(page);
  const { episode } = await openConfirmed(page, '要删的又改过');
  await openCompare(page);
  await decide(page, /^镜头 3 /, '删掉镜头');
  await page.getByRole('button', { name: /^其余的都保持原样/ }).click();
  const shot = episode.scenes[0]?.shots[2];
  const url = `/api/shots/${shot?.id}`;
  const { version }: Shot = await (await page.request.get(url)).json();
  const response = await page.request.patch(url, {
    headers: { origin: new URL(page.url()).origin },
    data: { version, saveId: crypto.randomUUID(), action: '刚写了很久的动作。' },
  });
  expect(response.ok()).toBe(true);
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  await expect(change(page, /^镜头 3 /)).toContainText('刚写了很久的动作。');
  await expect(change(page, /^镜头 3 /).getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(bar(page)).toContainText('还有 1 处没有决定');
  // 知道了之后，也不会退回到默认的办法。
  await page.getByRole('button', { name: '知道了' }).click();
  await expect(page.getByText(/刚在别处变过，请重新看/)).toHaveCount(0);
  await expect(bar(page)).toContainText('还有 1 处没有决定');
});

test('自己写过的，换成别的之前先问；没有写过的不问', async ({ page }) => {
  await openConfirmed(page, '换掉写过的');
  await openCompare(page);
  await decide(page, /^镜头 5 动作/, '我自己来');
  const card = change(page, /^镜头 5 动作/);
  const action = card.getByLabel('动作', { exact: true });
  await card.getByRole('button', { name: '换成新剧本的这一段' }).click();
  await expect(action).toHaveValue('车厢里的灯闪了两下，又亮了起来。');
  await action.fill('我写了很久的动作。');
  await card.getByRole('button', { name: '换成新剧本的这一段' }).click();
  await answer(page, '你在这里写过的动作会没有', '留着我写的');
  await expect(action).toHaveValue('我写了很久的动作。');

  const added = change(page, /^新加的/);
  await added.getByRole('button', { name: '交给模型拆' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '开始拆' }).click();
  await expect(added).toContainText('模型拆成了', SLOW);
  await decide(page, /^新加的/, '做成新镜头');
  const written = added.getByLabel('动作', { exact: true }).first();
  await written.fill('我写的新镜头。');
  await added.getByRole('button', { name: '用模型拆的' }).click();
  await answer(page, '你在这里写过的会没有', '留着我写的');
  await expect(written).toHaveValue('我写的新镜头。');
  await added.getByRole('button', { name: '用模型拆的' }).click();
  await answer(page, '你在这里写过的会没有', '换成模型拆的');
  await expect(written).not.toHaveValue('我写的新镜头。');
});

test('确认前列出保持原样的有哪几处，能直接去看；断网没有算出来，网好了能再算', async ({ page }) => {
  await openConfirmed(page, '保持原样的');
  await openCompare(page);
  await page.getByRole('button', { name: /^只改了字的都/ }).click();
  await decide(page, /^新加的/, '不用拍');
  await dropNextRequest(page, '**/rescript/preview');
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  const dialog = page.getByRole('dialog', { name: '确认之前，看一遍会改什么' });
  await expect(dialog.getByRole('alert')).toContainText('没有算出来');
  await dialog.getByRole('button', { name: '再算一次' }).click();
  const kept = dialog.getByRole('region', { name: '保持原样的' });
  await expect(kept.getByRole('listitem')).toHaveCount(2);
  await expect(kept).toContainText('镜头 3 剧本里删掉了，保留镜头：远处传来汽笛声');
  await kept.getByRole('button', { name: /^去看：镜头 3/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(change(page, /^镜头 3 /)).toBeFocused();
  await expect(change(page, /^镜头 3 /)).toBeInViewport();
});

test('改动有很多处时，确认前先看到不照着改的几处，不用滚也看得到确认按钮', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const lines = (say: string) =>
    Array.from({ length: 40 }, (_, at) => `阿栀：第 ${at + 1} 句话，${say}说完了就一直等着。`);
  const head = ['第 1 集 重逢', '1-1 旧站台 夜 外', '雨水顺着生锈的站牌往下淌，灯光忽明忽暗。'];
  await openConfirmed(page, '改动很多', { text: [...head, ...lines('')].join('\n') });
  await openCompare(page, [head[0], head[1], ...lines('慢慢地')].join('\n'));
  await page.getByRole('button', { name: '只改了字的都照新的改（40）' }).click();
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  const dialog = page.getByRole('dialog', { name: '确认之前，看一遍会改什么' });
  await expect(dialog.getByRole('button', { name: '全部改好' })).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('region', { name: '保持原样的' })).toBeInViewport({ ratio: 1 });
  const last = dialog.getByRole('list', { name: '改动' }).getByRole('listitem').last();
  await expect(last).not.toBeInViewport();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('button', { name: '全部改好' })).toBeInViewport({ ratio: 1 });
});

test('被停着的视频挡住时，能直接点过去处理，决定还在；不能撤销时也有', async ({
  page,
  context,
}) => {
  const { work } = await openConfirmed(page, '停着的视频');
  await openCompare(page);
  await page.getByRole('button', { name: /^其余的都保持原样/ }).click();
  // 停下来要余额真的不足，由接口测试负责，这里只看页面怎么写。
  const message = '镜头 1、2 合成了一段，有视频因为余额不足停着，先取消它，再改';
  const json = { error: 'not_ready', message, place: 'held' };
  await page.route('**/rescript/preview', (route) => route.fulfill({ status: 409, json }), {
    times: 1,
  });
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  const refusal = bar(page).getByRole('alert');
  await expect(refusal).toContainText('余额不足停着');
  await expect(refusal).toBeInViewport({ ratio: 1 });
  const opened = context.waitForEvent('page');
  await refusal.getByRole('link', { name: /^去处理停下的视频/ }).click();
  await expect(await opened).toHaveURL(new RegExp(`/works/${work.id}/jobs#held$`));
  // 决定到一半的没有丢，处理好就能接着换。
  await expect(bar(page)).toContainText('都决定好了');
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  await page.getByRole('button', { name: '全部改好' }).click();
  await expect(page.getByRole('button', { name: '撤销这一次' })).toBeVisible();

  let undo: object = { can: true, why: '', place: null, turnsReal: ['撤销之后会真的花钱'] };
  await page.route('**/rescripts', async (route) => {
    const response = await route.fetch();
    const { records, ...rest } = await response.json();
    await route.fulfill({
      response,
      json: { ...rest, records: records.map((one: object) => ({ ...one, undo })) },
    });
  });
  await page.reload();
  // 从不花钱变成真的花钱的，撤销之前先写明。
  await page.getByRole('button', { name: '撤销这一次' }).click();
  expect(await answer(page, '撤销这一次换剧本？', '取消')).toContain('撤销之后会真的花钱。');
  undo = {
    ...{ can: false, why: '镜头 6 有视频因为余额不足停着', place: 'held', turnsReal: [] },
  };
  await page.reload();
  await expect(page.getByText('不能撤销：镜头 6 有视频因为余额不足停着')).toBeVisible();
  await page.getByRole('link', { name: '去处理停下的视频' }).click();
  await expect(page).toHaveURL(/\/jobs#held$/);
});

test('确认时没收到回答，回去再看：写明已经换好了，不说还不能确认', async ({ page }) => {
  await stayBehind(page);
  const { episode } = await openConfirmed(page, '其实换好了');
  await openCompare(page);
  await page.getByRole('button', { name: /^只改了字的都/ }).click();
  await page.getByRole('button', { name: /^其余的都保持原样/ }).click();
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  const dialog = page.getByRole('dialog', { name: '确认之前，看一遍会改什么' });
  await loseNextResponse(page, `**/api/episodes/${episode.id}/rescript`, 'POST');
  await dialog.getByRole('button', { name: '全部改好' }).click();
  await expect(dialog.getByRole('alert')).toContainText('不确定有没有改好');
  await dialog.getByRole('button', { name: '回去再看看' }).click();
  await expect(page.getByRole('status')).toContainText('这一集已经换成');
  await expect(page.getByText(/还不能确认|刚在别处变过/)).toHaveCount(0);
  // 没有要留着的决定了，离开时不用问。
  await page.getByRole('link', { name: '看改了什么' }).click();
  await expect(page.getByRole('button', { name: '撤销这一次' })).toHaveCount(1);
});

test('确认时没收到回答：说不确定，再点一次不会改两遍', async ({ page }) => {
  await stayBehind(page);
  const { episode } = await openConfirmed(page, '没收到回答');
  await openCompare(page);
  await page.getByRole('button', { name: /^其余的都保持原样/ }).click();
  await bar(page).getByRole('button', { name: '看看会改什么' }).click();
  const dialog = page.getByRole('dialog', { name: '确认之前，看一遍会改什么' });
  await expect(dialog).toContainText('没有镜头要改，只是把这一集对应的剧本换成新的');
  await loseNextResponse(page, `**/api/episodes/${episode.id}/rescript`, 'POST');
  await dialog.getByRole('button', { name: '全部改好' }).click();
  await expect(dialog.getByRole('alert')).toContainText('不确定有没有改好');
  await dialog.getByRole('button', { name: '全部改好' }).click();
  await expect(page.getByRole('button', { name: '撤销这一次' })).toHaveCount(1);
});

test('交给模型只拆新加的几段：先写明不花钱，拆好给主人看，用上之后还能改', async ({ page }) => {
  await openConfirmed(page, '只拆几段');
  await openCompare(page);
  const added = change(page, /^新加的/);
  await added.getByRole('button', { name: '交给模型拆' }).click();
  const dialog = page.getByRole('dialog', { name: '交给模型拆新加的几段' });
  await expect(dialog).toContainText('拆 3 段，不花钱');
  await dialog.getByRole('button', { name: '开始拆' }).click();
  await expect(dialog).toHaveCount(0);

  await expect(added).toContainText('模型拆成了', SLOW);
  await added.getByRole('button', { name: '用模型拆的' }).click();
  await expect(added.getByRole('radio', { name: '做成新镜头' })).toBeChecked();
  await expect(added.getByLabel('台词', { exact: true })).toHaveValue(
    '他昨天夜里就醒了，一直在等你。',
  );
  // 生成记录里写明只拆了几段。
  await page.getByRole('button', { name: /^其余的都保持原样/ }).click();
  await expect(bar(page)).toContainText('都决定好了');
});

test('拆几段要花钱时，价格刚刚变了：先停住，看过现在的价格才能交', async ({ page }) => {
  await openConfirmed(page, '拆几段的价格');
  await openCompare(page);
  let cents = 120;
  await page.route('**/partial-quote', async (route) => {
    const response = await route.fetch();
    const quote: PartialQuote = await response.json();
    const model = { ...quote.model, simulated: false, priced: true, modelLabel: '语言模型甲' };
    const fingerprint = String(cents).padStart(64, '0');
    const json = { ...quote, model, estimatedCents: cents, maxCents: cents * 2, fingerprint };
    await route.fulfill({ response, json });
  });
  let sent = 0;
  await page.route('**/partial-split', (route) => {
    sent += 1;
    cents = 250;
    return route.fulfill({
      status: 409,
      json: { error: 'quote_changed', message: '单价刚刚变了，没有提交。请看过最新的再确认' },
    });
  });
  await change(page, /^新加的/)
    .getByRole('button', { name: '交给模型拆' })
    .click();
  const dialog = page.getByRole('dialog', { name: '交给模型拆新加的几段' });
  await dialog.getByRole('button', { name: '拆，约 1.20 元' }).click();
  await expect(dialog.getByRole('alert')).toContainText('单价刚刚变了，没有提交');
  const pay = dialog.getByRole('button', { name: '拆，约 2.50 元' });
  await expect(pay).toBeDisabled();
  await expect(dialog).toContainText('价格或要做的内容刚刚变了');
  await dialog.getByRole('button', { name: '按现在的价格' }).click();
  await expect(pay).toBeEnabled();
  expect(sent).toBe(1);
});

test('改过的剧本照常导入时，提醒可以和原来的对照', async ({ page }) => {
  const { work, send } = await openConfirmed(page, '照常导入');
  await send(`/api/works/${work.id}/scripts`, {
    requestId: crypto.randomUUID(),
    name: '第二稿',
    text: NEW,
  });
  await page.goto(`/works/${work.id}/script`);
  await expect(page.getByRole('heading', { name: '还没有拆成镜头' })).toBeVisible();
  await page.getByRole('link', { name: '和原来的对照' }).click();
  await expect(change(page, /^镜头 1 台词/)).toBeVisible();
});

for (const color of THEMES) {
  test.describe(`${color === 'dark' ? '深色' : '浅色'}下的换剧本`, () => {
    test.use({ colorScheme: color });
    test('无障碍检查，1280 宽不用左右滚', async ({ page }) => {
      const check = checkAccessibility(color);
      await page.addInitScript((value) => localStorage.setItem('theme', value), color);
      await page.setViewportSize({ width: 1280, height: 800 });
      await openConfirmed(page, `换剧本 ${color}`);
      await openCompare(page);
      await decide(page, /^新加的/, '做成新镜头');
      await decide(page, /^镜头 1 台词/, '我自己来');
      await check(page, '对照');
      const overflow = await page.evaluate(() => {
        const { scrollWidth, clientWidth } = document.documentElement;
        const inside = [...document.querySelectorAll('.page-scroll')].some(
          (one) => one.scrollWidth > one.clientWidth,
        );
        return scrollWidth > clientWidth || inside;
      });
      expect(overflow).toBe(false);
      await page.getByRole('button', { name: /^其余的都保持原样/ }).click();
      await bar(page).getByRole('button', { name: '看看会改什么' }).click();
      const dialog = page.getByRole('dialog', { name: '确认之前，看一遍会改什么' });
      await expect(dialog.getByRole('button', { name: '全部改好' })).toBeEnabled();
      await check(page, '预览', { popup: true });
      await dialog.getByRole('button', { name: '全部改好' }).click();
      await expect(page.getByRole('button', { name: '撤销这一次' })).toBeVisible();
      await check(page, '记录');
    });
  });
}
