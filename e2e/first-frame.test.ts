import type { FinalView, OpenedSegmentPreview, OpeningPreview } from '@green-fruit/shared';
import { expect, type Page, test } from '@playwright/test';
import { checkAccessibility, THEMES } from './accessibility.ts';
import { changeAnswer, choose, openReadyShot, openTab } from './support.ts';

/**
 * 以前选好的开场图，见 ADR 0035。现在不再出新的（ADR 0037），这里没有旧数据，所以改接口的回答；真的从它开始拍，在
 * apps/worker/test/first-frame.test.ts 里。
 */
const panel = (page: Page) => page.getByRole('region', { name: '生成视频', exact: true });

test('生成那一栏看得到从哪张开始，能改成照老办法，带不带空景也能改；不提去舞台', async ({
  page,
}) => {
  const { shotId } = await openReadyShot(page, { name: '开场图怎么用' });
  await openTab(page, '生成');
  await expect(panel(page).getByLabel('从哪里开始拍')).toHaveCount(0);

  // 怎么用存在镜头上，是真的接口；选过哪张是改的回答。
  let use = { fromOpening: true, withPlate: null as boolean | null };
  page.on('response', async (response) => {
    if (response.url().endsWith('/opening-use') && response.ok()) use = await response.json();
  });
  await changeAnswer(page, '**/api/segments/*/preview', (body: OpenedSegmentPreview) => {
    const [image] = body.references[0]?.images ?? [];
    const opening: OpeningPreview = {
      ...{ sceneId: shotId, shotId, jobId: shotId, number: 1, mediaId: image?.id ?? '', use },
      ...{ isUsed: use.fromOpening, why: '' },
      plate: { mediaId: image?.id ?? '', isSent: use.withPlate ?? true, isOwn: false },
    };
    return { ...body, opening };
  });
  await page.reload();
  await openTab(page, '生成');
  const from = panel(page).getByLabel('从哪里开始拍');
  await expect(from).toContainText('从选好的开场图开始（第 1 张）');
  await expect(panel(page)).toContainText('现在不再出新的开场图');
  await expect(panel(page)).not.toContainText('舞台');
  const plate = panel(page).getByLabel('一起带着空景');
  await expect(plate).toContainText('照景别自动：这次带');
  await choose(plate, '不带');
  await expect(plate).toContainText('不带');
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await checkAccessibility(theme)(page, `从开场图开始拍，${theme}`);
  }
  await choose(from, '照老办法拍，不用开场图');
  await expect(plate).toHaveCount(0);
  await expect(from).toContainText('照老办法拍');
});

test('从开场图拍好的比镜头长：成片页写明还有多少没有用上，去哪里改长', async ({ page }) => {
  const { addCandidates, episodeId, shotId } = await openReadyShot(page, { name: '拍得长' });
  await addCandidates(1);
  await changeAnswer(page, `**/api/episodes/${episodeId}/final`, (final: FinalView) => {
    for (const { picture, startMs, endMs } of final.timeline.shots) {
      if (picture.kind === 'video') {
        Object.assign(picture, { isOpened: true, videoMs: endMs - startMs + 2000 });
      }
    }
    return final;
  });
  await page.goto(`/episodes/${episodeId}/final`);
  await expect(page.getByText(/拍出来的有 7\.0 秒，这里只用了前 5\.0 秒/)).toBeVisible();
  await expect(page.getByRole('link', { name: '去把镜头的时长改长' })).toHaveAttribute(
    'href',
    new RegExp(shotId),
  );
});
