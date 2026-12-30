import { expect, test } from 'vitest';
import { clipsOf, type TimelinePicture, type TimelineShot } from '../src/index.ts';

const video = (mediaId: string, fromMs: number, toMs: number): TimelinePicture => ({
  kind: 'video',
  jobId: `${mediaId} 的任务`,
  mediaId,
  selected: true,
  simulated: true,
  expired: false,
  soundId: null,
  ownSoundId: null,
  ambience: null,
  fromMs,
  toMs,
  ownToMs: toMs,
  videoMs: toMs,
});
const still: TimelinePicture = { kind: 'still', imageId: '站台', location: '旧站台' };

/** 依次相连的镜头，每个写明多长、用什么画面。 */
function shotsOf(...plan: [number, TimelinePicture][]): TimelineShot[] {
  let startMs = 0;
  return plan.map(([lengthMs, picture], index) => {
    const shot = {
      shotId: `镜头${index + 1}`,
      number: index + 1,
      sceneId: '场',
      size: null,
      action: '',
      picture,
      voice: 'files' as const,
      hasExtraSound: false,
      lines: [],
      extendedMs: 0,
      state: 'none' as const,
      active: null,
      startMs,
      endMs: startMs + lengthMs,
    };
    startMs = shot.endMs;
    return shot;
  });
}
const spans = (shots: TimelineShot[]) =>
  clipsOf(shots).map(({ shotIds, startMs, endMs, picture }) => [
    shotIds.length,
    startMs,
    endMs,
    picture.kind === 'video' ? [picture.fromMs, picture.toMs] : picture.kind,
  ]);

test('同一个视频里前后相连的几个镜头接着放，不换画面', () => {
  const shots = shotsOf(
    [2000, video('甲', 0, 2000)],
    [3000, video('甲', 2000, 5000)],
    [1000, video('甲', 5000, 6000)],
    [4000, video('乙', 0, 4000)],
  );
  expect(spans(shots)).toEqual([
    [3, 0, 6000, [0, 6000]],
    [1, 6000, 10_000, [0, 4000]],
  ]);
});

test('前一个要停在最后一帧，或者只用了视频的一部分时，不能接着放', () => {
  // 台词变长，第一个镜头延长到 2.5 秒。
  expect(spans(shotsOf([2500, video('甲', 0, 2000)], [3000, video('甲', 2000, 5000)]))).toEqual([
    [1, 0, 2500, [0, 2000]],
    [1, 2500, 5500, [2000, 5000]],
  ]);
  // 第一个镜头改短，视频里中间那一段不要了。
  expect(spans(shotsOf([1000, video('甲', 0, 1000)], [3000, video('甲', 2000, 5000)]))).toEqual([
    [1, 0, 1000, [0, 1000]],
    [1, 1000, 4000, [2000, 5000]],
  ]);
  // 在段里换了先后。
  expect(
    spans(shotsOf([3000, video('甲', 2000, 5000)], [2000, video('甲', 0, 2000)])),
  ).toHaveLength(2);
});

test('没有视频的一个镜头一截，每个都从头慢慢推近', () => {
  expect(spans(shotsOf([1000, still], [1000, still], [1000, { kind: 'blank' }]))).toEqual([
    [1, 0, 1000, 'still'],
    [1, 1000, 2000, 'still'],
    [1, 2000, 3000, 'blank'],
  ]);
});

test('内容没变时编号相同，换了视频或文字就不同，更新清单时才知道要不要重新下载', () => {
  const keys = (shots: TimelineShot[]) => clipsOf(shots).map(({ key }) => key);
  const before = shotsOf([2000, video('甲', 0, 2000)], [2000, still]);
  const longer = shotsOf([4000, video('甲', 0, 2000)], [2000, still]);
  expect(keys(longer)).toEqual(keys(before));
  const changed = shotsOf([2000, video('乙', 0, 2000)], [2000, still]);
  expect(keys(changed)[0]).not.toBe(keys(before)[0]);
  const [first, second] = before as [TimelineShot, TimelineShot];
  expect(keys([first, { ...second, action: '转身' }])[1]).not.toBe(keys(before)[1]);
});
