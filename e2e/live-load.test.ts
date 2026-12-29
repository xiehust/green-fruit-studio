import type { EpisodeProgress, ShotJobs } from '@green-fruit/shared';
import { expect, test } from '@playwright/test';
import { watchMainThread } from './playback.ts';
import { openReadyShot } from './support.ts';

/**
 * 60 个镜头的一集，后台连着做完 60 个任务时，打开着的页面读了多少次、卡不卡。要一分钟左右，机器很忙时不准，所以
 * 平时跳过，改了推送或者重新读取的办法再单独跑：
 *
 *   LIVE_LOAD=1 npx playwright test e2e/live-load
 */
test.skip(!process.env.LIVE_LOAD, '要单独跑才量得准');
const SHOTS = 60;

for (const view of ['画布', '分镜页'] as const) {
  test(`${view}：60 个镜头，连着做完 60 个任务`, async ({ page, browser }) => {
    test.setTimeout(5 * 60_000);
    const { episodeId, shotId, addShot, send } = await openReadyShot(page, {
      name: `很多任务 ${view}`,
      budgetYuan: '10000',
      text: '第一句。',
    });
    for (let number = 2; number <= SHOTS; number += 1) {
      await addShot({ action: `第 ${number} 个动作`, text: `第 ${number} 句。` });
    }
    // 提交和等待都在另一个窗口，这个页面只是开着看。
    const context = await browser.newContext({ storageState: await page.context().storageState() });
    const viewer = await context.newPage();
    const requests: string[] = [];
    viewer.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/api/')) requests.push(pathname.replaceAll(/[0-9a-f-]{36}/g, '…'));
    });
    await viewer.goto(view === '画布' ? `/episodes/${episodeId}` : `/shots/${shotId}`);
    await viewer.waitForTimeout(4000);
    const opening = requests.length;

    const read = async <T>(url: string): Promise<T> => (await page.request.get(url)).json();
    const progress = () => read<EpisodeProgress>(`/api/episodes/${episodeId}/progress`);
    const { shots } = await progress();
    requests.length = 0;
    const stop = await watchMainThread(viewer);
    const from = performance.now();
    await Promise.all(
      shots.map(async (shot) => {
        const { lines } = await read<ShotJobs>(`/api/shots/${shot.shotId}/jobs`);
        await send('post', `/api/shots/${shot.shotId}/speech`, {
          requestId: crypto.randomUUID(),
          lines: lines.map(({ lineId, fingerprint }) => ({ lineId, fingerprint })),
        });
      }),
    );
    const isDone = async () =>
      (await progress()).shots.every(({ speech, active }) => speech.ready === 1 && !active);
    await expect.poll(isDone, { timeout: 240_000, intervals: [1000] }).toBe(true);
    const seconds = (performance.now() - from) / 1000;
    const doneAt = performance.now();
    const looks = view === '画布' ? '.canvas-shot' : '.side-shots';
    await expect(viewer.locator(looks).filter({ hasText: '正在' })).toHaveCount(0);
    const lateMs = performance.now() - doneAt;
    await viewer.waitForTimeout(2000);
    const tasks = await stop();
    report(view, { opening, requests, seconds, lateMs, tasks });
    await context.close();

    // 每一样最多一秒读一次。
    const counts = Map.groupBy(requests, (url) => url);
    for (const [url, all] of counts) {
      expect(all.length, url).toBeLessThanOrEqual(Math.ceil(seconds) + 6);
    }
    expect(Math.max(...tasks.map(({ cpuMs }) => cpuMs))).toBeLessThan(200);
  });
}

function report(
  view: string,
  measured: {
    opening: number;
    requests: string[];
    seconds: number;
    lateMs: number;
    tasks: Awaited<ReturnType<Awaited<ReturnType<typeof watchMainThread>>>>;
  },
) {
  const { opening, requests, seconds, lateMs, tasks } = measured;
  const counts = [...Map.groupBy(requests, (url) => url)].map(([url, all]) => [url, all.length]);
  const long = tasks.filter(({ cpuMs }) => cpuMs > 50);
  console.log(
    JSON.stringify(
      {
        view,
        打开时读了: opening,
        做了几秒: Math.round(seconds),
        一共读了: requests.length,
        各读了几次: Object.fromEntries(counts),
        最后晚了几毫秒: Math.round(lateMs),
        主线程忙的占比: tasks.reduce((sum, { cpuMs }) => sum + cpuMs, 0) / 1000 / (seconds + 2),
        超过50毫秒的: long.length,
        最长的一次: Math.round(Math.max(...tasks.map(({ cpuMs }) => cpuMs))),
      },
      null,
      2,
    ),
  );
}
