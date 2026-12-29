/// <reference lib="dom" />
import { SAMPLE_SCRIPT, type Work, type WorkScripts } from '@green-fruit/shared';
import { expect, type Page } from '@playwright/test';
import { signIn } from './support.ts';

/** 剧本页的几个测试文件共用的。 */

export const SLOW = { timeout: 30_000 };
export const FISH = `第1集 鱼摊
1-1 菜市场 日 外
人物：阿梅、老周
清晨的菜市场，人声鼎沸。
阿梅：鱼怎么卖？
老周低头刮鳞。
老周：十二一斤，不还价。
“走吧。”他转身离开。
第2集 天台
2-1 天台 夜 外
阿梅：你走吧。`;

export const heading = (page: Page) =>
  page.getByRole('heading', { name: /^拆成 \d+ 场、\d+ 个镜头$/ });
export const steps = (page: Page) => page.getByRole('navigation', { name: '这一集的步骤' });
export const cards = (page: Page) => page.getByRole('region', { name: /^第 \d+ 场$/ });
export const card = (page: Page, number: number) =>
  cards(page).getByRole('button', { name: new RegExp(`^镜头 ${number}：`) });
export const source = (page: Page) => page.getByRole('region', { name: '原文' });
export const issues = (page: Page) => page.getByRole('region', { name: '要你看一眼' });
export const confirmButton = (page: Page) => page.getByRole('button', { name: '确认，去做设定' });
export const count = async (page: Page) =>
  Number(/(\d+) 个镜头/.exec(await heading(page).innerText())?.[1]);
/** 等手上的修改都存好。 */
export const saved = (page: Page) =>
  expect(page.getByText('已保存', { exact: true })).toBeInViewport();

/** 直接用接口建作品、导入并拆好，停在剧本页。界面上怎么一步步做，由第一条测。 */
export async function openScript(
  page: Page,
  name: string,
  text: string = SAMPLE_SCRIPT.text,
  order = 1,
) {
  await signIn(page);
  const send = async <T>(url: string, data: object): Promise<T> => {
    const headers = { origin: new URL(page.url()).origin };
    const response = await page.request.post(url, { headers, data });
    expect([url, response.ok()]).toEqual([url, true]);
    return response.json();
  };
  const read = async (id: string): Promise<WorkScripts> =>
    (await page.request.get(`/api/works/${id}/scripts`)).json();
  const id = () => crypto.randomUUID();
  const work = await send<Work>('/api/works', {
    requestId: id(),
    name,
    aspectRatio: '9:16',
    styleType: 'anime',
    styleDescription: '',
  });
  await send(`/api/works/${work.id}/scripts`, { requestId: id(), name: '', text });
  const { model, scripts } = await read(work.id);
  const episodes = scripts[0]?.episodes ?? [];
  await send(`/api/works/${work.id}/breakdowns`, {
    requestId: id(),
    fingerprint: model.fingerprint,
    scriptEpisodes: episodes.map(({ id: one }) => ({ id: one, lastJobId: null })),
  });
  await expect
    .poll(async () => {
      const { scripts: all } = await read(work.id);
      return all[0]?.episodes.every((episode) => episode.breakdowns.length > 0);
    }, SLOW)
    .toBe(true);
  const url = `/works/${work.id}/script?episode=${episodes[order - 1]?.id}`;
  await page.goto(url);
  await expect(heading(page)).toBeVisible();
  return { work, url, episodes };
}
