import type { EpisodeTimeline, ShotJobs } from '@green-fruit/shared';
import { expect, test } from '@playwright/test';
import { buildEpisode } from './episode.ts';
import { watchPlayback } from './playback.ts';
import { play, strip } from './preview.ts';

test('放视频自己的声音：台词晚开口，字幕跟着晚，配音不再另外放；别的镜头照旧，口型可能对不上的写明', async ({
  page,
}) => {
  await watchPlayback(page);
  const { shotIds, timeline } = await buildEpisode(page, '视频自己的声音', [
    { seconds: 4, text: '你来了。', video: 'selected' },
    { seconds: 4, text: '末班车，还有七分钟。', video: 'selected' },
  ]);
  const [first, second] = timeline.shots;
  const [own, next] = [first?.lines[0], second?.lines[0]];
  if (first?.picture.kind !== 'video' || !own?.speech || !next?.speech) throw new Error('没有做好');
  // 模拟的视频不会比，所以照接口的样子改：第一个镜头的声音就在视频里，2 秒才开口。
  const { mediaId: soundId } = own.speech;
  const heard: EpisodeTimeline = {
    ...timeline,
    shots: [
      {
        ...first,
        voice: 'video',
        picture: { ...first.picture, soundId },
        lines: [{ ...own, startMs: 2000, endMs: 3000 }],
      },
      { ...(second as EpisodeTimeline['shots'][number]), voice: 'unmatched' },
    ],
  };
  await page.route('**/api/episodes/*/timeline', (route) => route.fulfill({ json: heard }));
  await page.goto(`/shots/${shotIds[0]}`);
  const caption = strip(page).locator('.preview-caption');
  await expect(strip(page)).toContainText('声音用视频里的配音');
  await play(page).click();
  await page.waitForTimeout(1200);
  await expect(caption).toHaveCount(0);
  await expect(caption).toHaveText('你来了。');
  await expect(caption).toHaveText('末班车，还有七分钟。', { timeout: 6000 });
  await expect(strip(page)).toContainText('视频里不是这段配音，口型可能对不上');

  const { sounds } = await page.evaluate(() => window.playback);
  expect(sounds).toHaveLength(2);
  const [video, speech] = sounds;
  if (!video || !speech) throw new Error('没有听到声音');
  // 视频的声音从头放起，配音在第二个镜头里照旧。
  expect(Math.abs(video.offsetMs)).toBeLessThan(150);
  const apart = speech.contextMs - speech.offsetMs - (video.contextMs - video.offsetMs);
  expect(Math.abs(apart - next.startMs)).toBeLessThan(5);
});

test('视频的声音读不到时，改放配音，不会没有声音；候选里有话没说完的，选用之前就写明', async ({
  page,
}) => {
  await watchPlayback(page);
  const { shotIds, timeline } = await buildEpisode(page, '声音读不到', [
    { seconds: 4, text: '你来了。', video: 'latest' },
  ]);
  const [shot] = timeline.shots;
  const [line] = shot?.lines ?? [];
  if (shot?.picture.kind !== 'video' || !line?.speech) throw new Error('没有做好');
  const missing = crypto.randomUUID();
  const heard: EpisodeTimeline = {
    ...timeline,
    shots: [{ ...shot, voice: 'video', picture: { ...shot.picture, soundId: missing } }],
  };
  await page.route('**/api/episodes/*/timeline', (route) => route.fulfill({ json: heard }));
  const note = '视频里这句话没有说完：“你来了。”';
  await page.route(`**/api/shots/${shotIds[0]}/jobs`, async (route) => {
    const jobs: ShotJobs = await (await route.fetch()).json();
    const candidates = jobs.candidates.map((one) => ({ ...one, soundNotes: [note] }));
    await route.fulfill({ json: { ...jobs, candidates } });
  });
  await page.goto(`/shots/${shotIds[0]}`);
  await expect(page.getByText(note)).toBeInViewport();
  await expect(page.getByRole('button', { name: /^选用/ }).first()).toBeEnabled();
  await play(page).click();
  await expect
    .poll(() => page.evaluate(() => window.playback.sounds.length), { timeout: 8000 })
    .toBe(1);
  const [sound] = await page.evaluate(() => window.playback.sounds);
  expect(sound?.durationMs).toBeCloseTo(line.endMs - line.startMs, -2);
  await expect(strip(page)).toContainText('视频的声音没有读到，放的是配音');
  await expect(strip(page)).not.toContainText('声音用视频里的配音');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
