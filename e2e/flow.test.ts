import { expect, type Page, test } from '@playwright/test';
import {
  approveButton,
  choose,
  createItem,
  openEpisode,
  openStep,
  openTab,
  save,
  signIn,
  uploadImage,
  uploadLookImages,
} from './support.ts';

/** 第 1 步的整条流程：全部在界面上操作，从建作品到选用，再改一句台词。 */
interface Story {
  work: string;
  ratio: '竖屏 9:16' | '横屏 16:9';
  size: [number, number];
  style: '动漫' | '真人风格';
  description: string;
  place: string;
  people: { name: string; look: string; voice: string }[];
  /** 对白，依次由两个人说。 */
  dialogue: string[];
  /** 第二个镜头，只有第一个人，没有台词。 */
  second: string;
  changed: string;
}

const STORIES: Story[] = [
  {
    work: '雨夜站台',
    ratio: '竖屏 9:16',
    size: [768, 1366],
    style: '动漫',
    description: '二维赛璐璐，青灰夜色配暖黄站灯',
    place: '旧站台',
    people: [
      { name: '阿栀', look: '校服', voice: '青年女声·沉静' },
      { name: '陆沉', look: '风衣', voice: '青年男声·冷峻' },
    ],
    dialogue: ['你说过会等我的。', '我等了，整整三年。'],
    second: '阿栀转身走进雨里',
    changed: '你骗了我。',
  },
  {
    work: '码头清晨',
    ratio: '横屏 16:9',
    size: [1366, 768],
    style: '真人风格',
    description: '阴天冷白自然光，轻微手持晃动',
    place: '货运码头',
    people: [
      { name: '林岚', look: '工装', voice: '青年女声·明亮' },
      { name: '老周', look: '旧雨衣', voice: '老年声' },
    ],
    dialogue: ['最后一班船几点开？', '早就开走了。'],
    second: '林岚追上滑走的推车',
    changed: '下一班船几点开？',
  },
];

const SLOW = { timeout: 40_000 };
/** 没打开的标签里的也找得到。 */
const region = (page: Page, name: string) =>
  page.getByRole('region', { name, exact: true, includeHidden: true });
const back = (page: Page, name: string) =>
  page.getByRole('link', { name: `← ${name}`, exact: true }).click();

async function approve(page: Page) {
  await approveButton(page).click();
  await expect(page.getByText('当前内容就是第 1 版定稿')).toBeVisible();
}
/** 生成一个候选，等它出现。 */
async function generate(page: Page, count: number) {
  await openTab(page, '生成');
  await region(page, '生成视频')
    .getByRole('button', { name: /^生成视频，预计 .*（模拟，没有花钱）$/ })
    .click();
  await expect(
    page.getByRole('region', { name: '候选' }).getByRole('article', { name: `候选 ${count}` }),
  ).toBeVisible(SLOW);
}
const candidate = (page: Page, number: number) =>
  page.getByRole('article', { name: `候选 ${number}`, exact: true });

for (const story of STORIES) {
  test(`${story.ratio}${story.style}双人对白：从建作品到选用，改一句台词后只有它过期`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const [first, second] = story.people as [Story['people'][0], Story['people'][0]];
    await signIn(page);

    await page.getByRole('link', { name: '新建空白作品' }).click();
    await expect(page.getByRole('heading', { name: '新建作品' })).toBeVisible();
    await page.getByLabel('名称').fill(story.work);
    await page.getByLabel(story.ratio).check();
    await page.getByLabel(story.style).check();
    await page.getByLabel('画风描述').fill(story.description);
    await page.getByLabel(/预算上限/).fill('300');
    await page.getByRole('button', { name: '新建' }).click();
    await expect(page.getByRole('heading', { name: story.work })).toBeVisible();

    await openStep(page, '设定');
    for (const { name, look, voice } of story.people) {
      await createItem(page, '新建角色', name, `${name}的外貌`);
      await choose(page.getByLabel('音色'), `［模拟］${voice}`);
      await save(page);
      await expect(page.getByRole('status')).toHaveText('已保存');
      await createItem(page, '新建造型', look, `${look}的样子`);
      await uploadLookImages(page);
      await approve(page);
      await back(page, name);
      await back(page, `${story.work}：角色和地点`);
    }
    await createItem(page, '新建地点', story.place, `${story.place}的样子`);
    await uploadImage(page, '上传全景');
    await approve(page);
    await back(page, `${story.work}：角色和地点`);
    await expect(page.getByText('使用中的角色和地点都已定稿')).toBeVisible();

    await openStep(page, '分镜');
    await page.getByLabel('标题（可以不填）').fill('第一夜');
    await page.getByRole('button', { name: '新建' }).click();
    const form = page.locator('form').filter({ hasText: '新建一场' });
    await choose(form.getByLabel('地点'), story.place);
    await form.getByRole('button', { name: '新建' }).click();

    // 镜头 1：双人对白。
    await page.getByRole('button', { name: '新建镜头' }).click();
    await page.getByLabel('时长（秒）').fill('6');
    await page.getByLabel('动作').fill(`${first.name}看向${second.name}`);
    for (const { name, look } of story.people) {
      await choose(page.getByRole('button', { name: '添加出场角色' }), `${name} · ${look}`);
    }
    for (const text of story.dialogue) {
      await page.getByRole('button', { name: '加一句台词' }).click();
      await page.getByLabel('台词原文').last().fill(text);
    }
    await page.getByRole('button', { name: '保存' }).first().click();
    const speech = region(page, '配音');
    await speech.getByRole('button', { name: /^生成 2 句配音，预计/ }).click();
    await expect(speech.locator('audio')).toHaveCount(2, SLOW);
    // 两个人的声音不同。
    await expect(speech).toContainText(first.voice);
    await expect(speech).toContainText(second.voice);

    await expect(region(page, '生成视频')).toContainText('内容齐全，提示词检查通过');
    await generate(page, 1);
    await generate(page, 2);
    for (const number of [1, 2]) {
      const video = candidate(page, number).locator('video');
      await expect(video).toHaveJSProperty('videoWidth', story.size[0]);
      await expect(video).toHaveJSProperty('videoHeight', story.size[1]);
    }
    /** 打开“生成时的内容”，看完关掉。 */
    const basisOf = async (number: number) => {
      await page.getByRole('button', { name: `候选 ${number}生成时的内容和提示词` }).click();
      const dialog = page.getByRole('dialog', { name: `候选 ${number}生成时的内容` });
      const text = await dialog.innerText();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      return text;
    };
    expect(await basisOf(1)).toContain(
      `${first.name}·${first.look} 第 1 版；${second.name}·${second.look} 第 1 版；${story.place} 第 1 版`,
    );
    await expect(page.locator('.candidate').getByText('已选用')).toHaveCount(0);
    await page.getByRole('button', { name: '选用候选 1' }).click();
    await expect(candidate(page, 1)).toContainText('已选用');
    expect(await basisOf(1)).toMatch(/admin 于 .* 选用/);
    // 再生成一个，不会替换。
    await generate(page, 3);
    await expect(candidate(page, 1)).toContainText('已选用');
    // 换成候选 2，三个都还在。
    await page.getByRole('button', { name: '选用候选 2' }).click();
    await expect(candidate(page, 2)).toContainText('已选用');
    await expect(candidate(page, 1)).not.toContainText('已选用');
    await expect(page.locator('.candidate-tile')).toHaveCount(3);
    await openEpisode(page);

    // 镜头 2：没有台词。
    await page.getByRole('button', { name: '新建镜头' }).click();
    await page.getByLabel('动作').fill(story.second);
    await choose(
      page.getByRole('button', { name: '添加出场角色' }),
      `${first.name} · ${first.look}`,
    );
    await page.getByRole('button', { name: '保存' }).first().click();
    await expect(region(page, '生成视频')).toContainText('内容齐全，提示词检查通过');
    await generate(page, 1);
    await page.getByRole('button', { name: '选用候选 1' }).click();
    await expect(candidate(page, 1)).toContainText('已选用');
    await openEpisode(page);

    const row = (number: number) => page.getByRole('row', { name: new RegExp(`镜头 ${number} `) });
    const progress = page.getByRole('region', { name: '这一集的进展' });
    await expect(progress).toContainText('已选用 2');

    // 改镜头 1 的一句台词，只有它过期。
    await page.getByRole('link', { name: '镜头 1' }).click();
    await openTab(page, '画面和台词');
    await page.getByLabel('台词原文').first().fill(story.changed);
    await page.getByRole('button', { name: '保存' }).first().click();
    const selected = candidate(page, 2);
    await expect(selected).toContainText('可能过期：台词改了');
    await expect(selected).toContainText('已选用');
    await selected.getByText('看改动前后').click();
    await expect(selected.locator('.change')).toContainText(
      `生成时${story.dialogue[0]}现在${story.changed}`,
    );
    // 当时的内容还看得到。
    expect(await basisOf(2)).toContain(`开口说：“${story.dialogue[0]}”`);
    await expect(speech).toContainText('可能过期：台词改了');
    await openEpisode(page);
    await expect(row(1)).toContainText('可能过期');
    await expect(row(1)).toContainText('台词改了');
    await expect(row(2)).toContainText('已选用');
    await expect(row(2)).not.toContainText('可能过期');
    await expect(progress).toContainText('已选用 1');
    await expect(progress).toContainText('可能过期 1');
  });
}
