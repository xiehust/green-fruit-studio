import { expect, type Page, test } from '@playwright/test';
import { openReadyShot } from './support.ts';

/** “舞台”去掉了（ADR 0037）。书签和以前记下的链接还会打开它。 */
const steps = (page: Page) => page.getByRole('navigation', { name: '这一集的步骤' });

test('顶栏、镜头页和画布都没有舞台；旧链接转到分镜，写着哪个镜头就去那一个', async ({ page }) => {
  const { sceneId, shotId, episodeId, addShot } = await openReadyShot(page, { name: '旧链接' });
  const { id: second } = await addShot({ action: '转身' });
  for (const path of [`/shots/${shotId}`, `/episodes/${episodeId}`]) {
    await page.goto(path);
    await expect(steps(page).getByRole('link')).toHaveText([
      ...[/画布/, /剧本/, /设定/, /分镜/, /成片/],
    ]);
    await expect(page.getByText('舞台')).toHaveCount(0);
  }
  for (const [from, to] of [
    [`/scenes/${sceneId}/stage`, `/shots/${shotId}`],
    [`/scenes/${sceneId}/stage?shot=${second}`, `/shots/${second}`],
    [`/episodes/${episodeId}/stage?shot=${second}`, `/shots/${second}`],
    [`/episodes/${episodeId}/stage`, `/shots/${shotId}`],
  ] as const) {
    await page.goto(from);
    await expect(page, from).toHaveURL(new RegExp(`${to}$`));
    await expect(page.getByRole('heading', { level: 1 })).toContainText('镜头');
  }
  await page.goto(`/scenes/${crypto.randomUUID()}/stage`);
  await expect(page.getByText('没有这一场')).toBeVisible();
});
