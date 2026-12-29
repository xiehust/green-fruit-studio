import { expect, test } from '@playwright/test';
import { buildEpisode, type PlannedShot } from './episode.ts';
import { reportPlayback, watchPlayback } from './playback.ts';

/**
 * 每次换镜头最多晚 lateMs。声音和画面，每个镜头 95% 的帧最多差 driftMs。24 帧的视频平常每 42 毫秒动一次，
 * 换的前后，多数时候最多再多停 50 毫秒。
 *
 * 后两项不看最差的一次：机器很忙时，浏览器解码会偶尔慢一两帧，那不是播放器能决定的。最差的在下面打印
 * 出来，单独跑这一条时应该也在限制之内。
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
    `全黑的画面 ${report.blackFrames} 次；配音开始的时间最多差 ${report.soundErrorMs} 毫秒；途中停下来等了 ${report.stops} 次`,
  );

  expect(report.order).toEqual(timeline.shots.map(({ number }) => number));
  expect(report.blackFrames).toBe(0);
  expect(report.stops).toBe(0);
  expect(report.soundErrorMs).toBeLessThan(LIMITS.driftMs);
  for (const { lateMs } of report.switches) expect(Math.abs(lateMs)).toBeLessThan(LIMITS.lateMs);
  for (const { usualMs } of report.drifts) expect(usualMs).toBeLessThan(LIMITS.driftMs);
  const stills = report.switches.flatMap(({ stillMs }) => stillMs ?? []).sort((a, b) => a - b);
  expect(stills[Math.floor(stills.length / 2)]).toBeLessThan(LIMITS.stillMs);
});
