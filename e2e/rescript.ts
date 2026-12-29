import type {
  Breakdown,
  Episode,
  Reference,
  SegmentPreview,
  Shot,
  ShotJobs,
  WorkSettings,
} from '@green-fruit/shared';
import { expect, type Page } from '@playwright/test';
import { makeImage } from '../test/support/images.ts';
import { openScript, SLOW } from './script.ts';

/** 换剧本的几个测试共用的。 */

export const OLD = `第 1 集 重逢
1-1 旧站台 夜 外
雨水顺着生锈的站牌往下淌，灯光忽明忽暗。
阿栀：你怎么还站在这里，不进去躲一躲雨？
陆沉：我在等最后一班车，它还没有来。
远处传来汽笛声，两个人同时抬起头。
1-2 末班车厢 夜 内
阿栀靠着车窗坐下，慢慢闭上了眼睛。
陆沉：你睡一会儿吧，到了站我会叫醒你的。
车厢里的灯闪了两下，忽然全灭了。`;

/** 改一句台词、改一段叙述、删一段、加一场。 */
export const NEW = `第 1 集 重逢
1-1 旧站台 夜 外
雨水顺着生锈的站牌往下淌，灯光忽明忽暗。
阿栀：你怎么还站在雨里，不进去躲一躲？
陆沉：我在等最后一班车，它还没有来。
1-2 末班车厢 夜 内
阿栀靠着车窗坐下，慢慢闭上了眼睛。
陆沉：你睡一会儿吧，到了站我会叫醒你的。
车厢里的灯闪了两下，又亮了起来。
1-3 医院天台 清晨 外
护士推开铁门，风把床单吹得鼓起来。
护士：他昨天夜里就醒了，一直在等你。`;

/** 确认好的一集，停在剧本页。merged：确认之前先把头两个镜头合并。 */
export async function openConfirmed(
  page: Page,
  name: string,
  { text = OLD, merged = false }: { text?: string; merged?: boolean } = {},
) {
  const { work, url, episodes } = await openScript(page, name, text);
  const send = async <T>(path: string, data: object): Promise<T> => {
    const headers = { origin: new URL(page.url()).origin };
    const response = await page.request.post(path, { headers, data });
    expect([path, response.status(), await response.text()]).toEqual([
      path,
      expect.any(Number),
      expect.not.stringContaining('"error"'),
    ]);
    return response.json();
  };
  const read = async (id: string) => (await page.request.get(`/api/script-episodes/${id}`)).json();
  const { breakdowns } = await read(episodes[0]?.id ?? '');
  const draft = `/api/breakdowns/${breakdowns[0].id}`;
  if (merged) {
    const { version, content }: Breakdown = await (await page.request.get(draft)).json();
    const operations = [{ type: 'merge_shot', shotId: content.scenes[0]?.shots[0]?.id }];
    const response = await page.request.patch(draft, {
      headers: { origin: new URL(page.url()).origin },
      data: { version, saveId: crypto.randomUUID(), operations },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  const episode = await send<Episode>(`${draft}/confirm`, {
    requestId: crypto.randomUUID(),
    version: breakdowns[0].version + (merged ? 1 : 0),
  });
  await page.goto(url);
  await expect(page.getByRole('heading', { name: '已经确认，镜头建好了' })).toBeVisible();
  return { work, episode, url, send };
}

/** 从剧本页点“换剧本”，粘贴新的，停在对照页。 */
export async function openCompare(page: Page, text = NEW) {
  await page.getByRole('button', { name: '换剧本' }).click();
  await importNew(page, text);
}
/** 换剧本的框已经打开了，粘贴新的，停在对照页。 */
export async function importNew(page: Page, text = NEW) {
  const dialog = page.getByRole('dialog', { name: /^换剧本/ });
  await dialog.getByRole('button', { name: '粘贴文字' }).click();
  await dialog.getByLabel('剧本', { exact: true }).fill(text);
  await dialog.getByRole('button', { name: '导入并对照' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^换剧本/ })).toBeVisible();
}

export const change = (page: Page, name: string | RegExp) =>
  page.locator('.rescript-cards').getByRole('region', { name });
export const bar = (page: Page) => page.getByRole('region', { name: '确认换剧本' });
/** 中间的几处都决定好，每处给一个办法。 */
export const decide = (page: Page, name: string | RegExp, choice: string) =>
  change(page, name).getByText(choice, { exact: true }).click();

/** 给第 1、3 个镜头做好视频并选用，第 1 个的台词配好音。直接用接口，界面上怎么做由别的测试负责。 */
export async function produce(page: Page, workId: string, episode: Episode) {
  const headers = { origin: new URL(page.url()).origin };
  const send = async <T>(method: 'post' | 'patch', path: string, data: object | Buffer) => {
    const type = Buffer.isBuffer(data) ? { 'content-type': 'application/octet-stream' } : {};
    const response = await page.request[method](path, { headers: { ...headers, ...type }, data });
    expect(response.ok(), `${path} ${await response.text()}`).toBe(true);
    return (response.status() === 204 ? null : await response.json()) as T;
  };
  const read = async <T>(path: string): Promise<T> => (await page.request.get(path)).json();
  const id = () => crypto.randomUUID();
  const change = (version: number, changes: object) => ({ version, saveId: id(), ...changes });

  const { version } = await read<{ version: number }>(`/api/works/${workId}`);
  await send('patch', `/api/works/${workId}`, change(version, { budgetLimitCents: 100_000 }));
  const { characters, locations } = await read<WorkSettings>(`/api/works/${workId}/settings`);
  const approve = async (path: string, purposes: string[]) => {
    for (const purpose of purposes) {
      const query = new URLSearchParams({ requestId: id(), purpose });
      await send('post', `${path}/images?${query}`, await makeImage());
    }
    const { images, version: seen, character } = await read<Reference>(path);
    await send('post', `${path}/approvals`, {
      version: seen,
      imageIds: images.map((image) => image.id),
      ...(character ? { characterVersion: character.version } : {}),
    });
  };
  for (const character of characters) {
    await send(
      'patch',
      `/api/characters/${character.id}`,
      change(character.version, { voiceId: 'simulated:young-woman-calm' }),
    );
    for (const look of character.looks) {
      await approve(`/api/looks/${look.id}`, ['front', 'side', 'face']);
    }
  }
  for (const location of locations) await approve(`/api/locations/${location.id}`, ['wide']);

  const all = episode.scenes.flatMap((scene) => scene.shots);
  for (const { id: shotId } of [all[0], all[2]].filter((one) => one !== undefined)) {
    const shot = await read<Shot>(`/api/shots/${shotId}`);
    await send('patch', `/api/shots/${shotId}`, change(shot.version, { durationMs: 7000 }));
    const jobs = () => read<ShotJobs>(`/api/shots/${shotId}/jobs`);
    const { lines } = await jobs();
    if (lines.length > 0) {
      await send('post', `/api/shots/${shotId}/speech`, {
        requestId: id(),
        lines: lines.map(({ lineId, fingerprint }) => ({ lineId, fingerprint })),
        scenario: 'success',
      });
      await expect.poll(async () => (await jobs()).lines[0]?.takes.length, SLOW).toBe(1);
    }
    const segment = `/api/segments/${shot.segment.id}`;
    const { quote } = await read<SegmentPreview>(`${segment}/preview`);
    await send('post', `${segment}/videos`, {
      requestId: id(),
      fingerprint: quote?.fingerprint,
      scenario: 'success',
    });
    await expect.poll(async () => (await jobs()).candidates.length, SLOW).toBe(1);
    const { candidates } = await jobs();
    await send('post', `${segment}/selection`, { jobId: candidates[0]?.jobId, replaces: null });
  }
}
