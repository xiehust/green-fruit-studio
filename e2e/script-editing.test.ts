/// <reference lib="dom" />
import {
  type Breakdown,
  type BreakdownOperation,
  type Home,
  SCRIPT_FILE_MAX_BYTES,
} from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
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
import { answer, signIn, stayBehind, workCard } from './support.ts';

/** 剧本页：写的字不会悄悄丢掉，也不会盖掉别处的。每一种都是评审时真的丢过的。 */

const notices = (page: Page) => page.locator('.script-notices');
const rewriteForm = (page: Page) => page.getByRole('form', { name: /^改写镜头/ });

/** 打开第几个镜头的改写，写几个字，不点“改好了”。 */
async function startRewriting(page: Page, number: number, action: string) {
  await card(page, number).click();
  await page.getByRole('button', { name: '改写' }).click();
  await rewriteForm(page).getByLabel('动作').fill(action);
}

/** 断开和接上保存拆分稿的网络，别的不受影响。 */
async function cutSaving(page: Page) {
  let isCut = true;
  await page.route('**/api/breakdowns/*', (route) => (isCut ? route.abort() : route.continue()));
  return () => {
    isCut = false;
  };
}

/** 整个中间栏滚到最下面。 */
const scrollDown = (page: Page) =>
  page.locator('.script-main').evaluate((pane) => pane.scrollTo(0, pane.scrollHeight));

test('改写到一半，点别的都先问，不会悄悄丢掉写的字', async ({ page }) => {
  await openScript(page, '写到一半', FISH);
  const action = rewriteForm(page).getByLabel('动作');
  const question = '镜头 2 还没有改完';
  const stay = async () => {
    await answer(page, question, '接着改写');
    await expect(action).toHaveValue('写了一半');
  };
  await startRewriting(page, 2, '写了一半');
  await card(page, 1).click();
  await page.getByRole('button', { name: '改写' }).click();
  await stay();
  await page.getByRole('button', { name: '和下一个合并' }).click();
  await stay();
  await page.getByRole('button', { name: '加镜头' }).first().click();
  await stay();
  await issues(page).getByRole('button', { name: '选别的角色' }).click();
  await page.getByRole('menuitem', { name: '打开这个镜头改写…' }).click();
  await stay();
  await page.getByRole('button', { name: '第 1 场的更多操作' }).click();
  await page.getByRole('menuitem', { name: '删除这一场' }).click();
  await stay();
  // 别的镜头的小修改不影响它，不用问。
  await page.getByRole('button', { name: '景别：', exact: false }).click();
  await page.getByRole('menuitem', { name: '特写', exact: true }).click();
  await expect(action).toHaveValue('写了一半');
  await page.getByRole('button', { name: /^撤销/ }).click();
  await stay();
  await confirmBlocked(page);

  // 同意不要了，就照做。
  await card(page, 1).click();
  await page.getByRole('button', { name: '和下一个合并' }).click();
  await answer(page, question, '不要写的了，继续');
  await expect(rewriteForm(page)).toHaveCount(0);
  await saved(page);
});

/** 还有镜头没改完时不能确认。 */
async function confirmBlocked(page: Page) {
  await issues(page).getByRole('button', { name: '是老周' }).click();
  await confirmButton(page).click();
  await expect(page.getByRole('region', { name: '确认一' }).getByRole('alert')).toContainText(
    '还有一个镜头正在改写',
  );
}

test('改写到一半换一集、按后退，都先问', async ({ page }) => {
  const { url, work, episodes } = await openScript(page, '换一集', FISH);
  // 从第 2 集换过来，后退就是同一个页面的另一集。
  await page.goto(`/works/${work.id}/script?episode=${episodes[1]?.id}`);
  await expect(source(page)).toContainText('你走吧。');
  await page.getByRole('button', { name: /换一集剧本$/ }).click();
  await page.getByRole('menuitem', { name: /第 1 集 · 鱼摊/ }).click();
  await expect(source(page)).toContainText('十二一斤');
  await startRewriting(page, 1, '写了一半');
  const stay = async () => {
    await answer(page, '有未保存的修改', '留在这里');
    await expect(rewriteForm(page).getByLabel('动作')).toHaveValue('写了一半');
    await expect(page).toHaveURL(url);
  };
  await page.getByRole('button', { name: /换一集剧本$/ }).click();
  await page.getByRole('menuitem', { name: /第 2 集 · 天台/ }).click();
  await stay();
  await page.evaluate(() => history.back());
  await stay();
  await page.evaluate(() => history.back());
  await answer(page, '有未保存的修改', '离开，不保存');
  await expect(source(page)).toContainText('你走吧。');
});

test('改写开着时处理同一个镜头的提醒，不会又改回去；同一个地方两边都改了，由主人选', async ({
  page,
}) => {
  await openScript(page, '改回去');
  await card(page, 1).click();
  await page.getByRole('button', { name: '改写' }).click();
  const form = rewriteForm(page);
  await form.getByLabel('时长（秒）').fill('9');
  await form.getByRole('button', { name: '改好了' }).click();
  await startRewriting(page, 1, '我写的动作');
  const long = issues(page).getByRole('listitem').filter({ hasText: '镜头 1 比较长' });
  await long.getByRole('button', { name: /^改成 \d/ }).click();
  await expect(long).toHaveCount(0);
  const duration = await form.getByLabel('时长（秒）').inputValue();
  expect(duration).not.toBe('9');
  await form.getByRole('button', { name: '改好了' }).click();
  await expect(card(page, 1)).toHaveAccessibleName('镜头 1：我写的动作');
  await expect(page.getByRole('button', { name: `时长：${duration} 秒` })).toBeVisible();

  // 改角色的称呼会改到动作，正好也在写它。
  await startRewriting(page, 1, '阿栀撑着伞');
  await form.getByRole('button', { name: '改好了' }).click();
  await startRewriting(page, 1, '阿栀收起伞');
  await page.getByRole('button', { name: /^阿栀/ }).click();
  const dialog = page.getByRole('dialog', { name: '改角色' });
  await dialog.getByLabel('称呼').fill('小满');
  await dialog.getByRole('button', { name: '改好了' }).click();
  await expect(form.getByRole('alert')).toContainText('你写的：阿栀收起伞');
  await expect(form.getByRole('alert')).toContainText('现在的：小满撑着伞');
  await form.getByRole('button', { name: '改好了' }).click();
  await expect(form).toBeVisible();
  await form.getByRole('button', { name: '用我写的' }).press('Enter');
  // 选完接着按回车就能存。
  await expect(form.getByRole('button', { name: '改好了' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(card(page, 1)).toHaveAccessibleName('镜头 1：阿栀收起伞');
});

for (const width of [1280, 1440, 1680]) {
  test(`${width} 宽、滚到下面时断网：看得到没有保存，接着点会说明原因，写的字还在`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await openScript(page, `断网 ${width}`);
    const before = await count(page);
    await saved(page);
    const connect = await cutSaving(page);
    await card(page, before).click();
    await scrollDown(page);
    await page.getByRole('button', { name: '删除', exact: true }).click();
    await expect(page.getByText('没有保存', { exact: true })).toBeInViewport();
    await expect(notices(page).getByText(/不确定刚才的修改有没有存上/)).toBeInViewport();
    // 接着改：说清楚为什么没有做，原来的提示不会没有。
    await startRewriting(page, before - 1, '断网时写的');
    await rewriteForm(page).getByRole('button', { name: '改好了' }).click();
    await expect(rewriteForm(page).getByRole('alert')).toContainText('前面的修改还没有存上');
    await expect(rewriteForm(page).getByRole('alert')).toBeInViewport();
    await expect(rewriteForm(page).getByLabel('动作')).toHaveValue('断网时写的');
    await expect(notices(page).getByText(/不确定刚才的修改有没有存上/)).toBeInViewport();
    connect();
    await notices(page).getByRole('button', { name: '再保存一次' }).click();
    await saved(page);
    await expect(notices(page)).toHaveCount(0);
    await expect(rewriteForm(page).getByRole('alert')).toHaveCount(0);
    await rewriteForm(page).getByRole('button', { name: '改好了' }).click();
    await expect(card(page, before - 1)).toHaveAccessibleName(/断网时写的$/);
    await saved(page);
    await expect(heading(page)).toContainText(`${before - 1} 个镜头`);
  });
}

test('别处刚改过：没存上的字写在看得见的地方，接着改别的也不会没有', async ({ page, context }) => {
  await stayBehind(page);
  const { url } = await openScript(page, '冲突');
  const last = await count(page);
  const other = await context.newPage();
  await other.goto(url);
  await startRewriting(page, last, '我写的一整句动作');
  await card(other, 1).click();
  await other.getByRole('button', { name: '改写' }).click();
  await rewriteForm(other).getByLabel('动作').fill('别处写的');
  await rewriteForm(other).getByRole('button', { name: '改好了' }).click();
  await saved(other);
  await card(other, last).click();
  await other.getByRole('button', { name: '删除', exact: true }).click();
  await saved(other);

  await scrollDown(page);
  await rewriteForm(page).getByRole('button', { name: '改好了' }).click();
  const mine = notices(page).getByText('我写的一整句动作');
  await expect(mine).toBeInViewport();
  // 那个镜头已经没有了，不能照样再做一次。
  await expect(notices(page).getByRole('button', { name: /再做一次/ })).toHaveCount(0);
  await card(page, 2).click();
  await page.getByRole('button', { name: '和下一个合并' }).click();
  await expect(heading(page)).toContainText(`${last - 2} 个镜头`);
  await scrollDown(page);
  await expect(mine).toBeInViewport();
  await expect(page.getByText('没有保存', { exact: true })).toBeInViewport();
  await notices(page).getByRole('button', { name: '知道了' }).click();
  await saved(page);
});

test('正在改写的镜头被别处删掉了：写的字留着给人看，之后能照常确认', async ({ page, context }) => {
  await stayBehind(page);
  const { url } = await openScript(page, '镜头没了');
  const other = await context.newPage();
  await other.goto(url);
  await card(other, 1).click();
  await other.getByRole('button', { name: '和下一个合并' }).click();
  await saved(other);
  await startRewriting(page, 2, '写给第二个镜头的');
  // 做一件别的事，才知道别处改过。
  await issues(page).getByRole('button', { name: '是，记成别名' }).click();
  await expect(rewriteForm(page)).toHaveCount(0);
  await expect(notices(page).getByText('镜头 2：动作“写给第二个镜头的”')).toBeInViewport();
  const buttons = notices(page).getByRole('button', { name: '知道了' });
  for (let left = await buttons.count(); left > 0; left -= 1) await buttons.first().click();
  await confirmButton(page).click();
  await expect(page).toHaveURL(/\/settings$/);
});

test('正在改写的镜头两次在别处被删：两次写的字都留着', async ({ page, context }) => {
  await stayBehind(page);
  const { url } = await openScript(page, '两次没了');
  const other = await context.newPage();
  await other.goto(url);
  for (const [number, text] of [
    [2, '第一次写的'],
    [3, '第二次写的'],
  ] as const) {
    await startRewriting(page, number, text);
    await other.reload();
    await card(other, number).click();
    await other.getByRole('button', { name: '删除', exact: true }).click();
    await saved(other);
    await page.getByRole('button', { name: '改这一集的标题' }).click();
    const dialog = page.getByRole('dialog', { name: '这一集的标题' });
    await dialog.getByLabel('标题').fill(text);
    await dialog.getByRole('button', { name: '改好了' }).click();
    await expect(rewriteForm(page)).toHaveCount(0);
  }
  for (const text of ['第一次写的', '第二次写的']) {
    await expect(notices(page).getByText(new RegExp(`动作“${text}”`))).toBeAttached();
  }
});

/** 不经过页面，直接在服务器上改。 */
async function editElsewhere(page: Page, make: (draft: Breakdown) => BreakdownOperation[]) {
  const workId = new URL(page.url()).pathname.split('/')[2];
  const { scripts } = await (await page.request.get(`/api/works/${workId}/scripts`)).json();
  const url = `/api/breakdowns/${scripts[0].episodes[0].breakdowns[0].id}`;
  const draft: Breakdown = await (await page.request.get(url)).json();
  const response = await page.request.patch(url, {
    headers: { origin: new URL(page.url()).origin },
    data: { version: draft.version, saveId: crypto.randomUUID(), operations: make(draft) },
  });
  expect(response.ok()).toBe(true);
}

test('对话框开着时别处改了：没碰过的不写回去，两边都改了的由主人选，删掉了的说清楚', async ({
  page,
}) => {
  await stayBehind(page);
  await openScript(page, '对话框和别处');
  const editScene = async () => {
    await page.getByRole('button', { name: '第 1 场的更多操作' }).click();
    await page.getByRole('menuitem', { name: '改地点和时间' }).click();
  };
  /** 上一步没存上，别处又改过；在对话框里再存一次，页面就换成了别处的。 */
  const change = async (title: string, make: (draft: Breakdown) => BreakdownOperation[]) => {
    const connect = await cutSaving(page);
    await page.getByRole('button', { name: '改这一集的标题' }).click();
    const first = page.getByRole('dialog', { name: '这一集的标题' });
    await first.getByLabel('标题').fill(title);
    await first.getByRole('button', { name: '改好了' }).click();
    await expect(notices(page).getByRole('button', { name: '再保存一次' })).toBeVisible();
    await editElsewhere(page, make);
    return async (submit: string) => {
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: submit }).click();
      connect();
      await dialog.getByRole('button', { name: '再保存一次' }).click();
      await expect(notices(page)).toContainText(title);
    };
  };
  const place = (location: string) => (draft: Breakdown) => [
    {
      type: 'edit_scene' as const,
      sceneId: draft.content.scenes[0]?.id ?? '',
      changes: { location },
    },
  ];
  const scene = page.getByRole('dialog', { name: '改地点和时间' });
  const region = page.getByRole('region', { name: '第 1 场' });

  const resend = await change('甲', place('别处改的地点'));
  await editScene();
  await scene.getByLabel('时间和光线').fill('凌晨');
  await resend('改好了');
  await expect(scene.getByLabel('地点', { exact: true })).toHaveValue('别处改的地点');
  await scene.getByRole('button', { name: '改好了' }).click();
  await expect(region).toContainText('别处改的地点 · 凌晨');
  await notices(page).getByRole('button', { name: '知道了' }).click();
  await saved(page);

  const again = await change('乙', place('别处又改了'));
  await editScene();
  await scene.getByLabel('地点', { exact: true }).fill('我改的地点');
  await again('改好了');
  await expect(scene.getByRole('alert')).toContainText('现在的：别处又改了');
  await scene.getByRole('button', { name: '改好了' }).click();
  await expect(scene.getByText('请先选用哪一个')).toBeVisible();
  await scene.getByRole('button', { name: '用现在的' }).click();
  await scene.getByRole('button', { name: '改好了' }).click();
  await expect(region).toContainText('别处又改了 · 凌晨');
  await notices(page).getByRole('button', { name: '知道了' }).click();

  const last = await change('丙', (draft) => [
    {
      type: 'remove_character',
      characterId: draft.content.characters.find((one) => one.name === '陆沉')?.id ?? '',
    },
  ]);
  await page.getByRole('button', { name: /^陆沉/ }).click();
  const character = page.getByRole('dialog', { name: '改角色' });
  await character.getByLabel('称呼').fill('沉哥');
  await last('改好了');
  await expect(character.getByRole('alert')).toContainText('这个角色在别处删掉了');
  await expect(character.getByRole('alert')).toContainText('称呼：沉哥');
  await expect(character.getByRole('button', { name: '加上' })).toHaveCount(0);
  await character.getByRole('button', { name: '知道了' }).click();
  await expect(character).toBeHidden();
  await expect(page.getByRole('button', { name: /^沉哥/ })).toHaveCount(0);
});

test('刚改完、还没存好就撤销：马上生效，连着按几次就退几步', async ({ page }) => {
  await openScript(page, '马上撤销');
  const before = await count(page);
  // 保存很慢。
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/breakdowns/*', async (route) => {
    await waiting;
    await route.continue();
  });
  await card(page, 1).click();
  for (const left of [before - 1, before - 2, before - 3]) {
    await page.getByRole('button', { name: '和下一个合并' }).click();
    await expect(heading(page)).toContainText(`${left} 个镜头`);
  }
  await page.locator('body').press('Control+z');
  await expect(heading(page)).toContainText(`${before - 2} 个镜头`);
  const undo = page.getByRole('button', { name: /^撤销/ });
  await undo.click();
  await undo.click();
  await expect(heading(page)).toContainText(`${before} 个镜头`);
  await expect(page.getByText('正在保存…')).toBeInViewport();
  release();
  await saved(page);
  await page.reload();
  await expect(heading(page)).toContainText(`${before} 个镜头`);
});

test('对话框：没做成时不关，写的字留着；写了一半按 Esc 先问；合并时写明别的不会保存', async ({
  page,
}) => {
  await openScript(page, '对话框');
  await page.getByRole('button', { name: /道具/ }).click();
  const props = page.getByRole('dialog', { name: '改道具' });
  const long = '很长的道具名称'.repeat(8);
  await props.getByRole('textbox').fill(`旧车票、${long}`);
  await props.getByRole('button', { name: '改好了' }).click();
  await expect(props.getByRole('alert')).toContainText('每个最多 50 个字');
  await expect(props.getByRole('textbox')).toHaveValue(`旧车票、${long}`);
  await page.keyboard.press('Escape');
  await answer(page, '填写的内容还没有保存', '接着填');
  await expect(props.getByRole('textbox')).toHaveValue(`旧车票、${long}`);

  // 前面的没存上时，对话框里也能再存一次。
  await props.getByRole('textbox').fill('旧车票');
  const connect = await cutSaving(page);
  await props.getByRole('button', { name: '改好了' }).click();
  await expect(props).toBeHidden();
  await expect(notices(page)).toBeVisible();
  await page.getByRole('button', { name: /^阿栀/ }).click();
  const character = page.getByRole('dialog', { name: '改角色' });
  await character.getByLabel('加一个别名').fill('栀子');
  await character.getByRole('button', { name: '改好了' }).click();
  await expect(character.getByRole('alert')).toContainText('前面的修改还没有存上');
  connect();
  await character.getByRole('button', { name: '再保存一次' }).click();
  await expect(character.getByRole('alert')).toHaveCount(0);
  await expect(notices(page)).toHaveCount(0);
  await character.getByRole('button', { name: '改好了' }).click();
  await expect(character).toBeHidden();
  await expect(page.getByRole('button', { name: /^阿栀/ })).toContainText('栀子');

  await page.getByRole('button', { name: /^陆沉/ }).click();
  await character.getByLabel('称呼').fill('沉哥');
  await character.getByRole('combobox', { name: '其实和另一个角色是同一个人' }).click();
  await page.getByRole('option', { name: '就是阿栀' }).click();
  await expect(character.getByLabel('称呼')).toBeDisabled();
  await expect(character).toContainText('上面改的不会保存');
  await page.keyboard.press('Escape');
  await answer(page, '填写的内容还没有保存', '不要了');
  await expect(character).toBeHidden();
  await saved(page);
});

test('改了剧本再导入，确认之前先问要不要再加一集', async ({ page }) => {
  const { work } = await openScript(page, '再导入');
  await confirmButton(page).click();
  await expect(page).toHaveURL(/\/settings$/);
  await steps(page).getByRole('link', { name: '剧本' }).click();
  await page.getByRole('button', { name: '换文件' }).click();
  const dialog = page.getByRole('dialog', { name: '导入剧本' });
  await dialog.getByRole('button', { name: '用示例剧本试试' }).click();
  await dialog.getByRole('button', { name: '导入', exact: true }).click();
  await dialog.getByRole('button', { name: '开始拆' }).click();
  await expect(heading(page)).toBeVisible(SLOW);
  // 焦点在标题上，不用从页面开头再走一遍。
  await expect(heading(page)).toBeFocused();
  await confirmButton(page).click();
  expect(await answer(page, '再加一集？', '取消')).toContain('第 1 集“重逢”已经确认过');
  const { episodes } = await (await page.request.get(`/api/works/${work.id}/episodes`)).json();
  expect(episodes).toHaveLength(1);
  await confirmButton(page).click();
  await answer(page, '再加一集？', '再加一集');
  await expect(page).toHaveURL(/\/settings$/);
});

test('选了读不了的文件：说明原因，不留下空的作品，也不会导入上一个；拖到框外也收', async ({
  page,
}) => {
  await signIn(page);
  await page.getByRole('button', { name: '导入剧本' }).click();
  const dialog = page.getByRole('dialog', { name: '导入剧本' });
  await expect(dialog.getByRole('button', { name: '选择文件' })).toBeFocused();
  const submit = dialog.getByRole('button', { name: '新建作品并导入' });
  const choose = (name: string, buffer: Buffer) =>
    dialog.getByLabel('剧本文件').setInputFiles({ name, mimeType: '', buffer });
  for (const [name, buffer, reason] of [
    ['照片.png', Buffer.from('图'), '请用 .docx、.txt 或 .md'],
    ['空的.txt', Buffer.alloc(0), '是空的'],
    ['空格.txt', Buffer.from('  \n\u3000\n'), '里没有文字'],
    ['坏的.docx', Buffer.from('不是文档'), '不是能读的 Word 文件'],
    ['太大.txt', Buffer.alloc(SCRIPT_FILE_MAX_BYTES + 1, 'a'), '太大'],
  ] as const) {
    await choose('好的.txt', Buffer.from(FISH));
    await expect(submit).toBeEnabled();
    await choose(name, buffer);
    await expect(dialog.getByRole('alert')).toContainText(reason);
    await expect(dialog).not.toContainText('好的.txt');
    await expect(submit).toBeDisabled();
  }

  // 放在对话框外面。
  const url = page.url();
  const transfer = await page.evaluateHandle((text) => {
    const data = new DataTransfer();
    data.items.add(new File([text], '拖进来的.txt'));
    return data;
  }, FISH);
  const prevented = await page.evaluate((dataTransfer) => {
    const init = { dataTransfer, bubbles: true, cancelable: true };
    const over = new DragEvent('dragover', init);
    document.body.dispatchEvent(over);
    const drop = new DragEvent('drop', init);
    document.body.dispatchEvent(drop);
    return [over.defaultPrevented, drop.defaultPrevented];
  }, transfer);
  expect(prevented).toEqual([true, true]);
  await expect(dialog).toContainText('拖进来的.txt');
  expect(page.url()).toBe(url);
  await expect(submit).toBeEnabled();
});

/** 打开首页的导入对话框。 */
async function openImport(page: Page) {
  await signIn(page);
  await page.getByRole('button', { name: '导入剧本' }).click();
  const dialog = page.getByRole('dialog', { name: '导入剧本' });
  const choose = (name: string, text = FISH) =>
    dialog.getByLabel('剧本文件').setInputFiles({ name, mimeType: '', buffer: Buffer.from(text) });
  return { dialog, choose };
}

test('粘贴了一半又选了文件：关掉前照样先问，粘贴的字还在', async ({ page }) => {
  const { dialog, choose } = await openImport(page);
  await dialog.getByRole('button', { name: '粘贴文字' }).click();
  await dialog.getByLabel('剧本', { exact: true }).fill(FISH);
  await dialog.getByRole('button', { name: '改用文件' }).click();
  await choose('别的.txt');
  await expect(dialog).toContainText('别的.txt');
  await page.keyboard.press('Escape');
  await answer(page, '粘贴的内容还没有导入', '接着填');
  await dialog.getByRole('button', { name: '粘贴文字' }).click();
  await expect(dialog.getByLabel('剧本', { exact: true })).toHaveValue(FISH);
});

test('连着选两个文件，前一个检查得慢，也以最后一个为准', async ({ page }) => {
  const { dialog, choose } = await openImport(page);
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = async function text() {
      if (this.name === '慢的.txt') await new Promise((resolve) => setTimeout(resolve, 600));
      const content = await read.call(this);
      document.body.dataset.checked = `${document.body.dataset.checked ?? ''}${this.name}`;
      return content;
    };
  });
  await choose('慢的.txt');
  await choose('最后的.txt');
  await expect(page.locator('body')).toHaveAttribute('data-checked', '最后的.txt慢的.txt');
  await expect(dialog).toContainText('最后的.txt');
  await expect(dialog.getByLabel('作品名称')).toHaveValue('最后的');
});

test('正在导入时关掉对话框：做完后首页自己更新；没有导入成的写在首页上', async ({ page }) => {
  const { dialog, choose } = await openImport(page);
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/scripts/file?*', async (route) => {
    await waiting;
    await route.continue();
  });
  const close = async (name: string) => {
    await choose(`${name}.txt`);
    const sent = page.waitForRequest('**/scripts/file?*');
    await dialog.getByRole('button', { name: '新建作品并导入' }).click();
    await sent;
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  };
  await close('关掉也会导入');
  await expect(workCard(page, '关掉也会导入')).toContainText('还没有剧本');
  release();
  await expect(workCard(page, '关掉也会导入')).toContainText('剧本已导入，还没有拆');

  await page.unroute('**/scripts/file?*');
  let fail = () => {};
  const broken = new Promise<void>((resolve) => {
    fail = resolve;
  });
  await page.route('**/scripts/file?*', async (route) => {
    await broken;
    await route.fulfill({ status: 400, json: { error: 'unreadable_file', message: '读不出来' } });
  });
  await page.getByRole('button', { name: '导入剧本' }).click();
  await close('关掉之后失败');
  fail();
  const problem = page.getByRole('main').getByRole('alert');
  await expect(problem).toContainText('“关掉之后失败.txt”没有导入：读不出来');
  await expect(problem).toBeInViewport();
});

/** 让导入停在半路，由测试决定什么时候失败。 */
async function holdImport(page: Page, url: string) {
  let fail = () => {};
  const waiting = new Promise<void>((resolve) => {
    fail = resolve;
  });
  await page.route(url, async (route) => {
    await waiting;
    await route.fulfill({ status: 400, json: { error: 'unreadable_file', message: '读不出来' } });
  });
  return fail;
}

test('关掉导入之后去了别的页面才失败：先说一声，回到首页写明原因，看过才收起', async ({ page }) => {
  const { dialog, choose } = await openImport(page);
  const fail = await holdImport(page, '**/scripts/file?*');
  await choose('走开之后.txt');
  const sent = page.waitForRequest('**/scripts/file?*');
  await dialog.getByRole('button', { name: '新建作品并导入' }).click();
  await sent;
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: '成员', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '成员' })).toBeVisible();
  fail();
  await expect(page.getByRole('region', { name: '通知' })).toContainText(
    '刚才的剧本可能没有导入，回到首页看原因',
  );
  await page.getByRole('link', { name: '作品', exact: true }).click();
  const problem = page.getByRole('main').getByRole('alert');
  await expect(problem).toContainText('“走开之后.txt”没有导入：读不出来');
  await expect(problem).toBeInViewport();
  await problem.getByRole('button', { name: '知道了' }).click();
  await expect(problem).toHaveCount(0);
});

test('问要不要关掉的时候就失败了：收起问题，写明原因，粘贴的字还在', async ({ page }) => {
  const { dialog } = await openImport(page);
  const fail = await holdImport(page, '**/api/works/*/scripts');
  await dialog.getByRole('button', { name: '粘贴文字' }).click();
  await dialog.getByLabel('剧本', { exact: true }).fill(FISH);
  await dialog.getByLabel('作品名称').fill('问的时候失败');
  const sent = page.waitForRequest(/\/works\/[^/]+\/scripts$/);
  await dialog.getByRole('button', { name: '新建作品并导入' }).click();
  await sent;
  await page.keyboard.press('Escape');
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('正在导入，要关掉吗？');
  fail();
  await expect(question).toBeHidden();
  await expect(dialog.getByRole('alert')).toContainText('剧本还没有导入：读不出来');
  await expect(dialog.getByLabel('剧本', { exact: true })).toHaveValue(FISH);
});

test('网络慢时点作品，马上写明正在读取', async ({ page }) => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/assets/ScriptPage-*.js', async (route) => {
    await waiting;
    await route.continue();
  });
  const { dialog, choose } = await openImport(page);
  await choose('很慢的网络.txt');
  await dialog.getByRole('button', { name: '新建作品并导入' }).click();
  await dialog.getByRole('button', { name: '关闭' }).click();
  await page.getByRole('link', { name: '很慢的网络', exact: true }).click();
  await expect(page.getByRole('main').getByText('正在读取…')).toBeVisible();
  await expect(page.getByRole('region', { name: '全部作品' })).toHaveCount(0);
  release();
  await expect(source(page)).toContainText('十二一斤');
});

test('作品卡片上写明哪些是占用的', async ({ page }) => {
  await openScript(page, '占用的金额', FISH);
  await page.route('**/api/home?*', async (route) => {
    const response = await route.fetch();
    const home: Home = await response.json();
    const work = home.works.find((one) => one.name === '占用的金额');
    if (work) work.spending.real = { reservedCents: 250, settledCents: 0 };
    await route.fulfill({ response, json: home });
  });
  await page.goto('/works');
  await expect(workCard(page, '占用的金额')).toContainText('占用 2.50 元');
  // 首页随时会再读一次，正好在读时结束，算出错。
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('标台词之后，还没有问清楚的字留在动作里，答不用念也不会少', async ({ page }) => {
  await openScript(page, '标台词', '1-1 屋里 夜 内\n林晚推门说走吧。\n灯灭了。');
  await source(page)
    .getByRole('button', { name: /林晚推门说走吧/ })
    .click();
  await source(page)
    .getByRole('button', { name: /段的更多操作$/ })
    .click();
  await page.getByRole('menuitem', { name: '标出里面的台词…' }).click();
  const dialog = page.getByRole('dialog', { name: '标出台词' });
  const text = dialog.getByLabel(/在原文里选中/);
  await text.press('Home');
  for (let step = 0; step < 5; step += 1) await page.keyboard.press('ArrowRight');
  for (let step = 0; step < 2; step += 1) await page.keyboard.press('Shift+ArrowRight');
  await expect(dialog).toContainText('选中了：“走吧”');
  await dialog.getByRole('button', { name: '这是台词' }).click();
  await expect(card(page, 1)).toHaveAccessibleName(/林晚推门说/);
  await issues(page).getByRole('button', { name: '对，不用念' }).click();
  await expect(card(page, 1)).toHaveAccessibleName(/林晚推门说/);
  await expect(card(page, 1)).not.toHaveAccessibleName(/走吧/);
});

test('地点名很长时，镜头卡片不会比中间一栏宽', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openScript(
    page,
    '长名字',
    FISH.replaceAll('菜市场 日', `${'很长的地点名称'.repeat(7)} 日`),
  );
  const overflow = await page
    .locator('.script-main')
    .evaluate((pane) => pane.scrollWidth - pane.clientWidth);
  expect(overflow).toBe(0);
});
