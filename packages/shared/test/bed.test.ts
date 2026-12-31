import { expect, test } from 'vitest';
import { type EpisodeTimeline, layBeds, levelAt, type TimelineShot } from '../src/index.ts';

/** 每个镜头几秒，在哪个地点，自己有没有声音。 */
function timelineOf(
  ...shots: { seconds: number; place: string; own?: boolean }[]
): EpisodeTimeline {
  let at = 0;
  const made = shots.map(({ seconds, place, own = false }, index) => {
    const startMs = at;
    at += seconds * 1000;
    const picture = { kind: 'video', soundId: own ? '自己的声音' : null };
    return {
      ...{
        shotId: `镜头${index + 1}`,
        sceneId: `${index}`,
        startMs,
        endMs: at,
        lines: [],
        picture,
      },
      place,
    };
  });
  return {
    shots: made as unknown as TimelineShot[],
    scenes: made.map(({ sceneId, startMs, endMs, place }) => ({
      ...{ sceneId, startMs, endMs, label: '', location: place, locationId: place },
    })),
    durationMs: at,
    beds: [
      { locationId: '山路', mediaId: '山风', durationMs: 11_400 },
      { locationId: '云上', mediaId: '高空的风', durationMs: 11_400 },
    ],
  } as unknown as EpisodeTimeline;
}
/** 这一刻一共有多响。每一遍是不同的声音，所以按能量加。 */
const loudAt = (passes: ReturnType<typeof layBeds>, atMs: number, mediaId?: string) =>
  Math.hypot(
    ...passes
      .filter((one) => one.startMs <= atMs && atMs <= one.endMs)
      .filter((one) => !mediaId || one.mediaId === mediaId)
      .map(({ levels }) => levelAt(levels, atMs)),
  );

test('同一个地点一直接着放：循环的接头听不出变响变轻，两头渐强渐弱', () => {
  const passes = layBeds(
    timelineOf({ seconds: 20, place: '山路' }, { seconds: 20, place: '山路' }),
    100,
  );
  expect(passes.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
    [0, 11_400],
    [9900, 21_300],
    [19_800, 31_200],
    [29_700, 40_000],
  ]);
  // 每一遍都从这条声音的开头放起，都没有超过它的长短。
  for (const { startMs, endMs } of passes) expect(endMs - startMs).toBeLessThanOrEqual(11_400);
  expect(loudAt(passes, 0)).toBe(0);
  expect(loudAt(passes, 40_000)).toBeLessThan(0.01);
  for (let atMs = 300; atMs < 39_700; atMs += 50) {
    expect(Math.abs(loudAt(passes, atMs) - 1)).toBeLessThan(0.02);
  }
  // 换镜头的时候不断开，两个镜头都用得到中间那一遍。
  expect(passes[1]?.shotIds).toEqual(['镜头1', '镜头2']);
});

test('换地点时一条渐弱、一条渐强；没有做的地点不放；音量是 0 就都没有', () => {
  const timeline = timelineOf(
    { seconds: 5, place: '山路' },
    { seconds: 5, place: '云上' },
    { seconds: 5, place: '没有做' },
  );
  const passes = layBeds(timeline, 50);
  expect(passes.map(({ mediaId, startMs, endMs }) => [mediaId, startMs, endMs])).toEqual([
    ['山风', 0, 5125],
    ['高空的风', 4875, 10_125],
  ]);
  for (let atMs = 4900; atMs < 5100; atMs += 20) {
    expect(Math.abs(loudAt(passes, atMs) - 0.5)).toBeLessThan(0.02);
  }
  expect(loudAt(passes, 4900, '高空的风')).toBeLessThan(loudAt(passes, 4900, '山风'));
  expect(layBeds(timeline, 0)).toEqual([]);
  expect(layBeds({ ...timeline, beds: [] }, 100)).toEqual([]);
});

test('镜头自己有打斗声时轻一些，过去之后回来', () => {
  const passes = layBeds(
    timelineOf(
      { seconds: 4, place: '山路' },
      { seconds: 4, place: '山路', own: true },
      { seconds: 4, place: '山路' },
    ),
    100,
  );
  expect([2000, 6000, 9000].map((atMs) => Math.round(loudAt(passes, atMs) * 100))).toEqual([
    100, 45, 100,
  ]);
});
