/*
 * 画面每秒几帧，和时间怎样对到帧上。时间一直存成整数毫秒，一帧却常常不是整数毫秒（24 帧是 41.67），所以这里只做两件事：
 * 把时间对到最近的一帧，和认出一段时间本来是整整几帧。见 ADR 0038。
 */

/** 成片可以是每秒几帧。 */
export const FRAME_RATES = [24, 25, 30] as const;
export type FrameRate = (typeof FRAME_RATES)[number];
/** 没有视频，或者以前存下、没有写的。 */
export const DEFAULT_FRAME_RATE: FrameRate = 25;

/** 最近的是第几帧。 */
export const frameAt = (atMs: number, frameRate: number) => Math.round((atMs * frameRate) / 1000);
/** 第几帧在哪一毫秒。再用 frameAt 换回来，还是这一帧。 */
export const msOfFrame = (frame: number, frameRate: number) =>
  Math.round((frame * 1000) / frameRate);
/** 对到最近的一帧。 */
export const toFrame = (ms: number, frameRate: number) =>
  msOfFrame(frameAt(ms, frameRate), frameRate);

/** 取整时最多差半毫秒。 */
const ROUNDED_BY_MS = 0.5;
/**
 * 一段时间准的有多长。写着 42 毫秒的，其实是 24 帧里的一帧，41.67。几十个镜头接起来时用准的加，误差才不会越积越多。不是
 * 整整几帧的，照写的算。
 */
export function exactLength(ms: number, frameRate: number): number {
  const exact = (frameAt(ms, frameRate) * 1000) / frameRate;
  return Math.abs(exact - ms) <= ROUNDED_BY_MS ? exact : ms;
}

/** 视频的帧数最接近哪一种。50 和 60 帧的各取一半，看起来最匀。 */
export function closestFrameRate(frameRate: number): FrameRate {
  const wanted = frameRate > 40 ? frameRate / 2 : frameRate;
  return FRAME_RATES.reduce((best, one) =>
    Math.abs(one - wanted) < Math.abs(best - wanted) ? one : best,
  );
}

/** 一集照放得最久的那一种来，这样重复和丢掉的帧最少。一样久时取小的。没有视频时照平常的。 */
export function frameRateOf(videos: readonly { frameRate: number; lengthMs: number }[]): FrameRate {
  const total = (rate: FrameRate) =>
    videos.reduce(
      (sum, one) => sum + (closestFrameRate(one.frameRate) === rate ? one.lengthMs : 0),
      0,
    );
  const best = FRAME_RATES.reduce((a, b) => (total(b) > total(a) ? b : a));
  return total(best) > 0 ? best : DEFAULT_FRAME_RATE;
}
