/// <reference lib="dom" />
import { SAMPLE_SCRIPT } from '@green-fruit/shared';
import { expect, test } from '@playwright/test';
import { makeDocx } from '../test/support/docx.ts';
import { checkAccessibility, THEMES } from './accessibility.ts';
import {
  card,
  confirmButton,
  count,
  FISH,
  heading,
  issues,
  openScript,
  SLOW,
  saved,
  source,
  steps,
} from './script.ts';
import {
  answer,
  approveButton,
  clickPaid,
  createWork,
  dropNextRequest,
  loseNextResponse,
  signIn,
  stayBehind,
} from './support.ts';

/** 剧本：导入、拆分、修改和确认一。用的是模拟的模型，不花钱。真实接口的失败和重试见 script-failure.test.ts。 */

test('导入示例剧本，拆开，处理问题，确认一，接着做设定', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: '导入剧本' }).click();
  const dialog = page.getByRole('dialog', { name: '导入剧本' });
  await expect(dialog.getByRole('button', { name: '新建作品并导入' })).toBeDisabled();
  await dialog.getByRole('button', { name: '用示例剧本试试' }).click();
  // 名称默认用文件或示例的名字，可以改。
  await expect(dialog.getByLabel('作品名称')).toHaveValue(SAMPLE_SCRIPT.name);
  await dialog.getByLabel('作品名称').fill('从剧本开始');
  await dialog.getByText('真人风格').click();
  await dialog.getByRole('button', { name: '新建作品并导入' }).click();

  // 先看分成几集，再开始拆；用的是模拟的，写明不花钱。
  await expect(dialog).toContainText('导入好了，这是一集');
  await expect(dialog).toContainText('重逢');
  await expect(dialog).toContainText('还没有设置语言模型，现在用的是模拟的');
  await expect(dialog).toContainText('不花钱');
  await dialog.getByRole('button', { name: '开始拆' }).click();

  // 正在拆的时候，后面的步骤锁着；离开再回来，接着看。
  await expect(page.getByRole('heading', { name: '正在拆这一集' })).toBeVisible();
  await expect(page.getByText('可以离开这一页，回来接着看')).toBeVisible();
  const locked = steps(page).getByRole('button', { name: /设定.*先在“剧本”里确认/ });
  await expect(locked).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('link', { name: '作品', exact: true }).click();
  await page.getByRole('link', { name: '从剧本开始', exact: true }).click();
  await steps(page).getByRole('link', { name: '剧本' }).click();
  await expect(heading(page)).toBeVisible(SLOW);

  // 原文、镜头和识别到的内容都在。
  await expect(source(page)).toContainText('陆沉：这么晚，还有车吗？');
  await expect(page.getByRole('region', { name: '第 1 场' })).toContainText('旧站台 · 夜 · 外景');
  await expect(page.getByRole('button', { name: /^阿栀/ })).toContainText('1 句心声');

  // 问题都有办法；别名处理掉之后就没有了。
  const alias = issues(page).getByRole('listitem').filter({ hasText: '“小栀”是不是阿栀？' });
  await alias.getByRole('button', { name: '是，记成别名' }).click();
  await expect(alias).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^阿栀/ })).toContainText('也叫小栀');

  const shots = await count(page);
  const bar = page.getByRole('region', { name: '确认一' });
  await expect(bar).toContainText(`会新建 1 集、3 场、${shots} 个镜头、2 个角色、3 个地点`);
  await expect(bar).toContainText('确认本身不花钱');
  await expect(bar).toContainText(/整集预计\s*约 \d+ 元/);
  await confirmButton(page).click();

  // 到了设定，写明哪些没有定稿；后面的步骤打开了，分镜里有全部镜头。
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByText(/还有 5 个没有定稿：/)).toContainText('阿栀 · 默认造型');
  await expect(steps(page).getByRole('link', { name: '剧本' })).toContainText('已经确认');
  await expect(steps(page).getByRole('link', { name: '分镜' })).toContainText(`0 / ${shots}`);

  // 确认过的只能看，可以从那里去看镜头。
  await steps(page).getByRole('link', { name: '剧本' }).click();
  await expect(page.getByRole('heading', { name: '已经确认，镜头建好了' })).toBeVisible();
  await expect(page.getByRole('button', { name: '改写' })).toHaveCount(0);
  await page.getByRole('link', { name: '去看镜头' }).click();
  await expect(page).toHaveURL(/\/episodes\/[^/]+$/);
  const script = page.getByRole('article', { name: '剧本' });
  await expect(script).toContainText('已确认');
  await expect(script).toContainText(`${shots} 个镜头`);
  await script.getByRole('link', { name: '剧本' }).click();
  await expect(page).toHaveURL(/\/script\?episode=/);
});

test('确认之后的通知不挡住确认定稿；下一集写明用上了已有的角色和地点', async ({ page }) => {
  const text = `第1集 等车
1-1 旧站台 夜 外
阿栀：末班车还没来。
第2集 又等车
2-1 旧站台 夜 外
阿栀：末班车又没来。`;
  const { work, episodes } = await openScript(page, '两集同一个地方', text);
  const bar = page.getByRole('region', { name: '确认一' });
  await expect(bar).toContainText('会新建 1 集、1 场、1 个镜头、1 个角色、1 个地点。');
  await confirmButton(page).click();

  // 鼠标停在通知上时它不会消失，用键盘打开造型，才来得及量。
  const notice = page.getByRole('region', { name: '通知' }).getByRole('dialog');
  await notice.hover();
  await page.getByRole('link', { name: /默认造型/ }).press('Enter');
  await expect(approveButton(page)).toBeInViewport();
  await expect(notice).toBeInViewport();
  const button = await approveButton(page).boundingBox();
  const covering = await notice.boundingBox();
  if (!button || !covering) throw new Error('按钮或通知不在页面上');
  expect(covering.y + covering.height).toBeLessThanOrEqual(button.y);

  await page.goto(`/works/${work.id}/script?episode=${episodes[1]?.id}`);
  await expect(bar).toContainText(
    '会新建 1 集、1 场、1 个镜头，用上已有的 1 个角色、1 个地点。确认本身不花钱',
  );
});

test('手工建的作品没有剧本，后面的步骤不锁；可以从空的剧本页导入文件', async ({ page }) => {
  await signIn(page);
  await createWork(page, '手工建的');
  await expect(steps(page).getByRole('link', { name: '设定' })).toBeVisible();
  await expect(steps(page).getByRole('link', { name: '分镜' })).toBeVisible();
  await steps(page).getByRole('link', { name: '剧本' }).click();
  await expect(page.getByText(/^还没有剧本/)).toBeVisible();
  await page.getByRole('button', { name: '导入剧本' }).click();
  const dialog = page.getByRole('dialog', { name: '导入剧本' });
  // 已经在作品里，不用再填名称。
  await expect(dialog.getByLabel('作品名称')).toHaveCount(0);

  // 读不出来的文件说清原因，内容还能换。
  const choose = (name: string, buffer: Buffer) =>
    dialog.getByLabel('剧本文件').setInputFiles({ name, mimeType: '', buffer });
  await choose('坏的.docx', Buffer.from('PK，但不是文档'));
  await dialog.getByRole('button', { name: '导入', exact: true }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await choose('鱼摊.docx', makeDocx(FISH));
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByRole('button', { name: '导入', exact: true }).click();
  await expect(dialog).toContainText('分成 2 集');
  await dialog.getByRole('button', { name: '先看原文' }).click();

  // 还没拆：能先看原文，也能从这里开始拆。
  await expect(source(page)).toContainText('清晨的菜市场');
  await expect(page.getByRole('heading', { name: '还没有拆成镜头' })).toBeVisible();
  await page.getByRole('button', { name: '开始拆' }).click();
  await expect(heading(page)).toBeVisible(SLOW);
});

test('粘贴了一半关掉时先问；不小心点掉不会丢', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: '导入剧本' }).click();
  const dialog = page.getByRole('dialog', { name: '导入剧本' });
  await dialog.getByRole('button', { name: '粘贴文字' }).click();
  await dialog.getByLabel('剧本', { exact: true }).fill(FISH);
  await page.keyboard.press('Escape');
  await answer(page, '粘贴的内容还没有导入', '接着填');
  await expect(dialog.getByLabel('剧本', { exact: true })).toHaveValue(FISH);
  await dialog.getByRole('button', { name: '关闭' }).click();
  await answer(page, '粘贴的内容还没有导入', '不要了');
  await expect(dialog).toBeHidden();
});

test('有必须处理的问题时不能确认，说明差什么；处理完就能确认；几集之间可以切换', async ({
  page,
}) => {
  await openScript(page, '鱼摊', FISH);
  const bar = page.getByRole('region', { name: '确认一' });
  await expect(bar).toContainText('还差 1 处必须处理：这句台词是谁说的？');
  await expect(confirmButton(page)).toHaveCount(0);
  await bar.getByRole('button', { name: '去处理' }).click();
  const issue = issues(page).getByRole('listitem').filter({ hasText: '这句台词是谁说的？' });
  await expect(issue.getByRole('button', { name: '这句台词是谁说的？' })).toHaveAttribute(
    'aria-current',
    'true',
  );
  // 选别的角色：打开那个镜头的表单，焦点在这一句的“谁说的”上。
  await issue.getByRole('button', { name: '选别的角色' }).click();
  await expect(page.getByRole('menuitem', { name: '阿梅' })).toBeVisible();
  await page.getByRole('menuitem', { name: '打开这个镜头改写…' }).click();
  const form = page.getByRole('form', { name: /^改写镜头/ });
  await expect(form.getByRole('combobox', { name: '谁说的' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
  await issue.getByRole('button', { name: '是老周' }).click();
  await expect(confirmButton(page)).toBeVisible();

  await page.getByRole('button', { name: /换一集剧本$/ }).click();
  await expect(page.getByRole('menuitem', { name: /第 1 集 · 鱼摊/ })).toContainText('等你确认');
  await page.getByRole('menuitem', { name: /第 2 集 · 天台/ }).click();
  await expect(source(page)).toContainText('你走吧。');
  await confirmButton(page).click();
  await expect(page).toHaveURL(/\/settings$/);
  // 第一集还没确认，另一集已经建好的不受影响。
  await expect(steps(page).getByRole('link', { name: '分镜' })).toBeVisible();
});

test('改写、拆开、合并、删除，每一步都能撤销和重做；刷新后还在，也能退回以前的版本', async ({
  page,
}) => {
  await openScript(page, '修改');
  const before = await count(page);
  const undo = page.getByRole('button', { name: /^撤销/ });
  const redo = page.getByRole('button', { name: /^重做/ });
  await expect(undo).toBeDisabled();

  await card(page, 1).click();
  await page.getByRole('button', { name: '改写' }).click();
  const form = page.getByRole('form', { name: '改写镜头 1' });
  await expect(form.getByLabel('动作')).toBeFocused();
  await form.getByLabel('动作').fill('雨夜的站台，阿栀撑着伞');
  await form.getByLabel('时长（秒）').fill('6');
  await form.getByRole('button', { name: '改好了' }).click();
  await expect(card(page, 1)).toHaveAccessibleName('镜头 1：雨夜的站台，阿栀撑着伞');
  await expect(card(page, 1)).toBeFocused();
  // 超过建议的时长，马上提醒。
  await expect(issues(page)).toContainText('镜头 1 比较长');

  await page.getByRole('button', { name: '和下一个合并' }).click();
  await expect(heading(page)).toContainText(`${before - 1} 个镜头`);
  await expect(card(page, 1)).toHaveAccessibleName(/阿栀撑着伞；广播里传来/);
  await page.getByRole('button', { name: '拆开…' }).click();
  const split = page.getByRole('dialog', { name: '从哪里拆开？' });
  await split.getByRole('button', { name: /^广播里/ }).click();
  await expect(split).toBeHidden();
  await expect(heading(page)).toContainText(`${before} 个镜头`);
  await page.getByRole('button', { name: '删除', exact: true }).click();
  await expect(heading(page)).toContainText(`${before - 1} 个镜头`);
  // 删掉的原文没有镜头了，两边都标出来。
  await expect(issues(page)).toContainText('有一段原文没有镜头');
  await saved(page);

  for (const shots of [before, before - 1, before]) {
    await undo.click();
    await expect(heading(page)).toContainText(`${shots} 个镜头`);
  }
  await page.locator('body').press('Control+z');
  await expect(card(page, 1)).toHaveAccessibleName(/一盏昏黄的站灯/);
  await expect(undo).toBeDisabled();
  await page.locator('body').press('Control+Shift+Z');
  await expect(card(page, 1)).toHaveAccessibleName('镜头 1：雨夜的站台，阿栀撑着伞');
  await redo.click();
  await expect(heading(page)).toContainText(`${before - 1} 个镜头`);
  await saved(page);

  await page.reload();
  await expect(heading(page)).toContainText(`${before - 1} 个镜头`);
  await page.getByRole('button', { name: '以前的版本' }).click();
  await page.getByRole('menuitem', { name: '拆好时的样子' }).click();
  await expect(heading(page)).toContainText(`${before} 个镜头`);
  await expect(card(page, 1)).toHaveAccessibleName(/一盏昏黄的站灯/);
});

test('合并两个以句号结尾的镜头，动作里不会多出分号', async ({ page }) => {
  await openScript(page, '合并');
  await card(page, 1).click();
  await page.getByRole('button', { name: '和下一个合并' }).click();
  await expect(card(page, 1)).toHaveAccessibleName(/站在黄线后面。广播里传来/);
});

test('三栏互相定位：点原文、镜头和问题，另外两栏跟着标出来', async ({ page }) => {
  await openScript(page, '定位');
  const last = source(page).locator('.source-text').last();
  await last.click();
  const selected = page.locator('.script-shot.selected');
  await expect(selected).toBeInViewport();
  await expect(last).toHaveAttribute('aria-current', 'true');

  await card(page, 1).click();
  await expect(source(page).getByRole('button', { name: /^镜头 1：/ })).toBeInViewport();
  await expect(source(page).locator('.source-row.selected')).toHaveCount(1);

  await issues(page).getByRole('button', { name: '“小栀”是不是阿栀？' }).click();
  const paragraph = source(page).getByRole('button', { name: /小栀低下头/ });
  await expect(paragraph).toHaveAttribute('aria-current', 'true');
  await expect(paragraph).toBeInViewport();
});

test('没有镜头的原文标出来，可以放回镜头里；台词可以重新标', async ({ page }) => {
  await openScript(page, '原文');
  await source(page)
    .getByRole('button', { name: /这么晚，还有车吗/ })
    .click();
  await source(page)
    .getByRole('button', { name: /段的更多操作$/ })
    .click();
  await page.getByRole('menuitem', { name: /里拿出来$/ }).click();
  const line = source(page).getByRole('button', { name: /这么晚，还有车吗/ });
  await expect(line).toHaveAccessibleName(/^没有镜头：/);
  await expect(source(page)).toContainText('没有对应镜头的原文');
  await issues(page)
    .getByRole('button', { name: /^放进镜头 \d+$/ })
    .click();
  await expect(line).toHaveAccessibleName(/^镜头 \d+：/);

  // 把一段叙述里的几个字标成台词。
  await source(page)
    .getByRole('button', { name: /广播里传来沙沙的电流声/ })
    .click();
  await source(page)
    .getByRole('button', { name: /段的更多操作$/ })
    .click();
  await page.getByRole('menuitem', { name: '标出里面的台词…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/在原文里选中/).press('Home');
  for (let step = 0; step < 3; step += 1) await page.keyboard.press('Shift+ArrowRight');
  await expect(dialog).toContainText('选中了：“广播里”');
  await dialog.getByRole('button', { name: '这是台词' }).click();
  await expect(page.locator('.script-shot.selected')).toContainText('“广播里”');
  await expect(issues(page)).toContainText('这句台词是谁说的？');
});

test('模型认为不用拍的合成一条，点原文就能看到是哪一段、为什么，可以单独放进镜头', async ({
  page,
}) => {
  await openScript(page, '不用拍', `${FISH.split('第2集')[0]}《鱼摊》\n主演：待定\n`);
  const issue = issues(page)
    .getByRole('listitem')
    .filter({ hasText: '模型认为有 1 段不用拍，对吗？' });
  await expect(issue.getByText('第 9 段，集名或剧名')).toHaveCount(0);
  await source(page)
    .getByRole('button', { name: /《鱼摊》/ })
    .click();
  await expect(issue.getByText('第 9 段，集名或剧名')).toBeVisible();
  await issue.getByRole('button', { name: '第 9 段：单独做一个镜头' }).click();
  await expect(issue).toHaveCount(0);
  await expect(source(page).getByRole('button', { name: /《鱼摊》/ })).toHaveAccessibleName(
    /^镜头 \d+：/,
  );
});

test('模型说不是台词的字也看得到，可以单独加成台词，再选是谁说的', async ({ page }) => {
  await openScript(page, '不是台词', FISH.replace('老周低头刮鳞。', '特写：老周的手。'));
  const issue = issues(page)
    .getByRole('listitem')
    .filter({ hasText: '模型认为这几个字不是台词，对吗？' });
  await expect(issue).toContainText('“老周的手。”');
  await issue.getByRole('button', { name: '看是哪些' }).click();
  await issue.getByRole('button', { name: /^第 6 段：加进镜头 \d+$/ }).click();
  await expect(issue).toHaveCount(0);
  await expect(issues(page).getByText('这句台词是谁说的？')).toHaveCount(2);
});

test('没有设置语言模型时，可以去设置，再回到剧本的这一集', async ({ page }) => {
  const { episodes } = await openScript(page, '去设置', FISH, 2);
  await page.getByRole('link', { name: '去设置语言模型' }).click();
  await expect(page).toHaveURL(/\/models\/text\?from=/);
  await page
    .getByRole('link', { name: /回到剧本/ })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`/script\\?episode=${episodes[1]?.id}$`));
  await expect(source(page)).toContainText('你走吧。');
});

test('只用键盘：在镜头之间走、调换先后、改写，走到问题和确认', async ({ page }) => {
  await openScript(page, '键盘');
  await card(page, 1).focus();
  await page.keyboard.press('ArrowDown');
  await expect(card(page, 2)).toBeFocused();
  await expect(card(page, 2)).toHaveAttribute('aria-current', 'true');
  const name = (await card(page, 2).getAttribute('aria-label'))?.replace('镜头 2：', '') ?? '';
  await page.keyboard.press('Alt+ArrowUp');
  const moved = page.getByRole('button', { name: `镜头 1：${name}` });
  await expect(moved).toBeFocused();
  await expect(issues(page)).toContainText('先后和原文不同');
  await page.keyboard.press('Control+z');
  await expect(card(page, 2)).toHaveAccessibleName(`镜头 2：${name}`);

  await card(page, 2).focus();
  // 景别、时长，然后是改写。
  for (let step = 0; step < 3; step += 1) await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: '改写' })).toBeFocused();
  await page.keyboard.press('Enter');
  const form = page.getByRole('form', { name: '改写镜头 2' });
  await expect(form.getByLabel('动作')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(card(page, 2)).toBeFocused();
  // 改了一半时，误按 Esc 不会丢。
  await page.getByRole('button', { name: '改写' }).press('Enter');
  await form.getByLabel('动作').pressSequentially('，灯闪了一下');
  await page.keyboard.press('Escape');
  await expect(form).toBeVisible();
  await form.getByRole('button', { name: '改好了' }).press('Enter');
  await expect(card(page, 2)).toHaveAccessibleName(/，灯闪了一下$/);

  // 原文也用方向键走，整栏只占一个 Tab。
  const paragraphs = source(page).locator('.source-text');
  await source(page).locator('.source-text[tabindex="0"]').focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await expect(source(page).locator('.source-text:focus')).toHaveCount(1);
  await expect(paragraphs.and(page.locator('[tabindex="0"]'))).toHaveCount(1);

  await issues(page).getByRole('button', { name: '是，记成别名' }).press('Enter');
  await expect(issues(page)).not.toContainText('小栀');
  await confirmButton(page).press('Enter');
  await expect(page).toHaveURL(/\/settings$/);
});

test('两个页面同时改：后存的不会盖掉先存的，可以在最新的上面再做一次', async ({
  page,
  context,
}) => {
  await stayBehind(page);
  const { url } = await openScript(page, '同时改');
  const before = await count(page);
  const other = await context.newPage();
  await other.goto(url);
  await expect(heading(other)).toBeVisible();

  await card(page, 1).click();
  await page.getByRole('button', { name: '和下一个合并' }).click();
  await saved(page);

  await issues(other).getByRole('button', { name: '是，记成别名' }).click();
  const alert = other.getByRole('alert');
  await expect(alert).toContainText('这份拆分稿刚在别处改过');
  await expect(alert).toContainText('没有存上');
  await expect(alert.getByRole('listitem')).toHaveText(['“小栀”是“阿栀”的别名']);
  // 已经显示别处改好的内容。
  await expect(heading(other)).toContainText(`${before - 1} 个镜头`);
  await expect(issues(other)).toContainText('“小栀”是不是阿栀？');
  await alert.getByRole('button', { name: '在最新的上面再做一次' }).click();
  await expect(issues(other)).not.toContainText('小栀');
  await saved(other);
  await other.reload();
  await expect(heading(other)).toContainText(`${before - 1} 个镜头`);
  await expect(issues(other)).not.toContainText('小栀');

  // 在一个页面确认之后，另一个页面不能再改。
  await confirmButton(other).click();
  await expect(other).toHaveURL(/\/settings$/);
  await card(page, 1).click();
  await page.getByRole('button', { name: '和下一个合并' }).click();
  await expect(page.getByRole('heading', { name: '已经确认，镜头建好了' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('镜头 1和下一个合并');
});

test('没收到保存的回答时说清楚，再存一次不会做两遍；确认也一样', async ({ page }) => {
  await stayBehind(page);
  await openScript(page, '没有回答');
  const before = await count(page);
  // 存好了、只是没收到回答：页面自己查清楚，不用人管。
  await loseNextResponse(page, '**/api/breakdowns/*', 'PATCH');
  await card(page, 1).click();
  await page.getByRole('button', { name: '和下一个合并' }).click();
  await saved(page);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(heading(page)).toContainText(`${before - 1} 个镜头`);

  await loseNextResponse(page, '**/api/breakdowns/*/confirm', 'POST');
  await confirmButton(page).click();
  await expect(page.getByRole('alert')).toContainText('不确定有没有建好');
  await confirmButton(page).click();
  await expect(page).toHaveURL(/\/settings$/);
  await steps(page).getByRole('link', { name: '分镜' }).click();
  await page.getByRole('button', { name: /换一集$/ }).click();
  await expect(page.getByRole('menuitem', { name: /第 \d+ 集/ })).toHaveCount(1);
});

test('重新拆得到新的一份，不打断正在改的；旧的还在，能换回来', async ({ page }) => {
  await openScript(page, '重新拆');
  const before = await count(page);
  await card(page, 1).click();
  await page.getByRole('button', { name: '和下一个合并' }).click();
  await saved(page);
  await page.getByRole('button', { name: '重新拆' }).click();
  const text = await answer(page, '重新拆这一集？', '重新拆');
  expect(text).toContain('现在这份和改过的内容都还在');
  expect(text).toContain('不花钱');
  await expect(page.getByText('正在重新拆')).toBeVisible();
  await expect(page.getByText(/有更新的一份拆分稿/)).toBeVisible(SLOW);
  await expect(heading(page)).toContainText(`${before - 1} 个镜头`);
  await page.getByRole('button', { name: '看新的一份' }).click();
  await expect(heading(page)).toContainText(`${before} 个镜头`);
  await page.getByRole('button', { name: '第 2 份，共 2 份' }).click();
  await page.getByRole('menuitem', { name: /^第 1 份/ }).click();
  await expect(heading(page)).toContainText(`${before - 1} 个镜头`);
  // 点的就是正在看的这一份时，不离开，也不用问。
  await card(page, 1).click();
  await page.getByRole('button', { name: '改写' }).click();
  await page.getByRole('form', { name: '改写镜头 1' }).getByLabel('动作').fill('写了一半');
  await page.getByRole('button', { name: '第 1 份，共 2 份' }).click();
  await page.getByRole('menuitem', { name: /^第 1 份/ }).click();
  await expect(page.getByRole('menuitem')).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

for (const color of THEMES) {
  const check = checkAccessibility(color);
  const label = color === 'dark' ? '深色' : '浅色';
  test(`${label}下的无障碍检查：导入、正在拆、拆分稿、改写、对话框、确认之后`, async ({ page }) => {
    test.slow();
    await page.addInitScript((value) => localStorage.setItem('theme', value), color);
    await signIn(page);
    await page.getByRole('button', { name: '导入剧本' }).click();
    const dialog = page.getByRole('dialog', { name: '导入剧本' });
    await expect(dialog).toBeVisible();
    await check(page, '导入，还没选', { popup: true });
    await dialog.getByRole('button', { name: '粘贴文字' }).click();
    await dialog.getByLabel('剧本', { exact: true }).fill(FISH);
    await dialog.getByLabel('作品名称').fill(`剧本检查${label}`);
    await check(page, '导入，粘贴', { popup: true });
    await dialog.getByRole('button', { name: '新建作品并导入' }).click();
    await expect(dialog).toContainText('分成 2 集');
    await expect(dialog.getByRole('button', { name: '开始拆这 2 集' })).toBeEnabled();
    await check(page, '导入好了', { popup: true });
    await dialog.getByRole('button', { name: '先看原文' }).click();
    await expect(page.getByRole('heading', { name: '还没有拆成镜头' })).toBeVisible();
    await check(page, '还没有拆');
    await page.getByRole('button', { name: '开始拆' }).click();
    await expect(page.getByRole('heading', { name: '正在拆这一集' })).toBeVisible();
    await check(page, '正在拆');
    await expect(heading(page)).toBeVisible(SLOW);

    await check(page, '拆分稿，有必须处理的');
    await card(page, 2).click();
    await source(page)
      .getByRole('button', { name: /段的更多操作$/ })
      .click();
    await page.getByRole('menuitem', { name: /里拿出来$/ }).click();
    await expect(source(page)).toContainText('没有对应镜头的原文');
    await check(page, '选中镜头，有原文没有镜头');
    await page.getByRole('button', { name: '改写' }).click();
    await expect(page.getByRole('form', { name: '改写镜头 2' })).toBeVisible();
    await check(page, '改写镜头');
    await page.getByRole('button', { name: '取消' }).click();
    await page.getByRole('button', { name: /^阿梅/ }).click();
    await expect(page.getByRole('dialog', { name: '改角色' })).toBeVisible();
    await check(page, '改角色', { popup: true });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^整集预计/ }).click();
    await expect(page.getByRole('dialog', { name: '整集大约要花多少' })).toBeVisible();
    await check(page, '整集预计', { popup: true });
    await page.keyboard.press('Escape');

    await issues(page).getByRole('button', { name: '是老周' }).click();
    await confirmButton(page).click();
    await expect(page).toHaveURL(/\/settings$/);
    await steps(page).getByRole('link', { name: '剧本' }).click();
    await expect(page.getByRole('heading', { name: '已经确认，镜头建好了' })).toBeVisible();
    await check(page, '已经确认');
  });
}

test('作品默认用 MAGI-2 时：一次最多多少秒、整集预计都按它算，确认之后不变', async ({ page }) => {
  // 窄的时候这句话收起来。
  await page.setViewportSize({ width: 1680, height: 1000 });
  const { work, url } = await openScript(page, '剧本用 MAGI-2');
  await expect(page.getByText('一次最多生成 15 秒')).toBeVisible();
  const estimate = page.getByRole('button', { name: /^整集预计/ });
  const before = await estimate.innerText();
  const { version } = await (await page.request.get(`/api/works/${work.id}`)).json();
  const changed = await page.request.patch(`/api/works/${work.id}`, {
    headers: { origin: new URL(page.url()).origin },
    data: { version, saveId: crypto.randomUUID(), videoModel: 'magi-2', videoMode: 'batch' },
  });
  expect(changed.ok(), await changed.text()).toBe(true);
  await page.goto(url);
  await expect(page.getByText('一次最多生成 30 秒')).toBeVisible();
  const yuan = async () => Number(/约 (\d+) 元/.exec(await estimate.innerText())?.[1]);
  // 批量每秒 0.3 元，也不用再生成 2K 版，所以比默认的便宜。
  expect(await yuan()).toBeLessThan(Number(/约 (\d+) 元/.exec(before)?.[1]));
  const shown = await yuan();
  await estimate.click();
  await expect(page.getByText('视频候选，MAGI-2（批量），平均每段 3 个')).toBeVisible();
  await expect(page.getByText('选用后的 2K 版')).toHaveCount(0);
  await page.keyboard.press('Escape');

  const confirmed = page.waitForResponse('**/api/breakdowns/*/confirm');
  await confirmButton(page).click();
  const id = (await confirmed).url().split('/').at(-2);
  await expect(page).toHaveURL(/\/settings$/);
  const after = await (await page.request.get(`/api/breakdowns/${id}`)).json();
  expect(Math.round(after.estimate.cents / 100)).toBe(shown);
});

test('开始拆没收到回答：弄清之前不能再点；没有读到就不能当成没有提交', async ({ page }) => {
  await signIn(page);
  await createWork(page, '拆的时候断网');
  const { origin, pathname } = new URL(page.url());
  const imported = await page.request.post(`/api${pathname}/scripts`, {
    headers: { origin },
    data: { requestId: crypto.randomUUID(), name: '', text: FISH },
  });
  expect(imported.ok(), await imported.text()).toBe(true);
  await page.goto(`${pathname}/script`);
  const start = page.getByRole('button', { name: '开始拆' });
  const unclear = page.getByRole('region', { name: '弄清上次的提交' });
  await dropNextRequest(page, '**/api/works/*/breakdowns');
  await start.click();
  await expect(unclear).toContainText('不确定上次有没有提交成功：拆第 1 集，不花钱');
  await expect(start).toBeDisabled();
  let offline = true;
  await page.route('**/api/script-episodes/*', (route) =>
    offline ? route.abort() : route.fallback(),
  );
  await unclear.getByRole('button', { name: '不要那一份了' }).click();
  await expect(unclear).toContainText('没有查到上次的结果');
  await expect(start).toBeDisabled();
  offline = false;
  await clickPaid(unclear.getByRole('button', { name: /^再试上次那一份/ }));
  await expect(heading(page)).toBeVisible(SLOW);
});
