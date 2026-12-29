import { expect, test } from '@playwright/test';
import { buildEpisode, type PlannedShot } from './episode.ts';
import { reportPlayback, watchMainThread, watchPlayback } from './playback.ts';

/**
 * 每次换镜头，播放器自己最多晚 lateMs，一次都不能超；连机器的一起算，多数时候也不能超。声音和画面，每个镜头
 * 95% 的帧最多差 driftMs。24 帧的视频平常每 42 毫秒动一次，换的前后，多数时候最多再多停 50 毫秒。
 *
 * 机器很忙时，浏览器会偶尔有几帧不画，解码会慢一两帧，声卡会停一下，那不是播放器能决定的，怎么分开见
 * playback.ts。最差的在下面打印出来，单独跑这一条时应该也在限制之内。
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

/** 量的是几十毫秒，别的测试同时在跑就会抢机器。GitHub 上带 @单独跑 的不和别的一起，见 ci.yml。 */
const ALONE = { tag: '@单独跑' };

test(
  '做好的一集从头播到尾：换镜头没有停顿和黑屏，声音和画面对得上',
  ALONE,
  async ({ page }, info) => {
    test.setTimeout(300_000);
    await watchPlayback(page);
    const { timeline, shotIds } = await buildEpisode(page, '播放检查', PLAN);
    await page.goto(`/shots/${shotIds[0]}`);
    const preview = page.getByRole('region', { name: '整集预演' });
    const stopWatching = await watchMainThread(page);
    await preview.getByRole('button', { name: '播放' }).click();
    await expect(preview.getByRole('button', { name: '播放' })).toBeVisible({
      timeout: timeline.durationMs + 20_000,
    });
    const recording = await page.evaluate(() => window.playback);
    const report = reportPlayback(timeline, recording, await stopWatching());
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
    const own = report.switches.flatMap(({ ownMs }) => ownMs ?? []);
    for (const ownMs of own) expect(Math.abs(ownMs)).toBeLessThan(LIMITS.lateMs);
    expect(middle(report.switches.map(({ lateMs }) => Math.abs(lateMs)))).toBeLessThan(
      LIMITS.lateMs,
    );
    for (const { usualMs } of report.drifts) expect(usualMs ?? 0).toBeLessThan(LIMITS.driftMs);
    // 声卡一直走不稳的话，上面几乎什么都没有看，不能算通过。
    const total = (key: 'frames' | 'skipped') =>
      report.drifts.reduce((sum, drift) => sum + drift[key], 0);
    expect(own.length, '看得准的换镜头').toBeGreaterThanOrEqual(2);
    expect(total('frames'), '看得准的画面').toBeGreaterThan(total('skipped') / 3);
    expect(middle(report.switches.flatMap(({ stillMs }) => stillMs ?? []))).toBeLessThan(
      LIMITS.stillMs,
    );
  },
);

const middle = (values: readonly number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
