import { expect, test } from '@playwright/test';
import { buildEpisode, type PlannedShot } from './episode.ts';
import { reportPlayback, watchPlayback } from './playback.ts';

/**
 * 换镜头最多晚这么多，声音和画面最多差这么多。24 帧的视频平常每 42 毫秒动一次，换的前后最多再多停 50 毫秒。
 */
const LIMITS = { lateMs: 50, driftMs: 80, stillMs: 42 + 50 };

/** 选用的、没选用的、没有视频的都有，还有一个台词比画面长的。 */
const PLAN: PlannedShot[] = [
  { seconds: 4, text: '你来了。', video: 'selected' },
  { seconds: 4, video: 'selected' },
  { seconds: 4, text: '末班车，还有七分钟。', video: 'latest' },
  { seconds: 3, text: '这一句没有视频。', video: 'none' },
  { seconds: 4, video: 'selected', startsScene: true },
  { seconds: 5, text: '等一下，先别走。', video: 'latest' },
  { seconds: 4, video: 'selected' },
];

test('做好的一集从头播到尾：换镜头没有停顿和黑屏，声音和画面对得上', async ({ page }, info) => {
  test.setTimeout(300_000);
  await watchPlayback(page);
  const { timeline, shotIds } = await buildEpisode(page, '播放检查', PLAN);
  await page.goto(`/shots/${shotIds[0]}`);
  const preview = page.getByRole('region', { name: '整集预演' });
  await preview.getByRole('button', { name: '播放' }).click();
  await expect(preview.getByRole('button', { name: '播放' })).toBeVisible({
    timeout: timeline.durationMs + 20_000,
  });
  const recording = await page.evaluate(() => window.playback);
  const report = reportPlayback(timeline, recording);
  await info.attach('播放检查.json', {
    body: JSON.stringify(report, null, 2),
    contentType: 'application/json',
  });
  console.table(report.switches);
  console.table(report.drifts);
  console.log(
    `全黑的画面 ${report.blackFrames} 次；配音开始的时间最多差 ${report.soundErrorMs} 毫秒`,
  );

  expect(report.order).toEqual(timeline.shots.map(({ number }) => number));
  expect(report.blackFrames).toBe(0);
  expect(report.soundErrorMs).toBeLessThan(LIMITS.driftMs);
  for (const { lateMs, stillMs } of report.switches) {
    expect(Math.abs(lateMs)).toBeLessThan(LIMITS.lateMs);
    expect(stillMs ?? 0).toBeLessThan(LIMITS.stillMs);
  }
  for (const { worstMs } of report.drifts) {
    expect(Math.abs(worstMs)).toBeLessThan(LIMITS.driftMs);
  }
});
