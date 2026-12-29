/// <reference lib="dom" />
import type { EpisodeTimeline } from '@green-fruit/shared';
import type { Page } from '@playwright/test';

/*
 * 从播放器外面量它放得准不准：只看浏览器真的显示了什么画面、什么时候送出声音，不看播放器自己怎么说。
 */

interface Sample {
  /** 网页时钟，毫秒。 */
  at: number;
  /** 最上面那一层是哪个镜头开头的，放的是什么。 */
  shotId: string;
  kind: string;
  /** 视频放到哪里，毫秒。不是视频时为 null。 */
  mediaMs: number | null;
  /** 视频这时有没有画面可以显示，而且不是全黑的。 */
  hasPicture: boolean;
}
interface Sound {
  /** 什么时候排的，网页时钟，毫秒。 */
  at: number;
  /** 排在声卡时钟的哪个时间，毫秒。 */
  contextMs: number;
  /** 从录音的中间开始时，跳过了多少。 */
  offsetMs: number;
  durationMs: number;
}
interface Recording {
  samples: Sample[];
  /** 每一帧视频真的显示出来的时间，以及它是视频里的哪个时间。 */
  frames: { at: number; mediaMs: number; shotId: string }[];
  sounds: Sound[];
  /** 声卡的时钟和网页的时钟：contextMs 的声音在 at 时从音箱里出来。 */
  clock: { at: number; contextMs: number }[];
}
declare global {
  interface Window {
    playback: Recording;
  }
}

/** 打开页面之前调用。 */
export const watchPlayback = (page: Page) =>
  page.addInitScript(() => {
    const recording: Recording = { samples: [], frames: [], sounds: [], clock: [] };
    window.playback = recording;
    let context: AudioContext | null = null;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0, ...rest) {
      context = this.context as AudioContext;
      recording.sounds.push({
        at: performance.now(),
        contextMs: Math.max(when, context.currentTime) * 1000,
        offsetMs: offset * 1000,
        durationMs: (this.buffer?.duration ?? 0) * 1000,
      });
      return start.call(this, when, offset, ...rest);
    };

    const canvas = new OffscreenCanvas(8, 8);
    const pen = canvas.getContext('2d', { willReadFrequently: true });
    const isBlack = (video: HTMLVideoElement) => {
      if (!pen) return true;
      pen.clearRect(0, 0, 8, 8);
      pen.drawImage(video, 0, 0, 8, 8);
      const { data } = pen.getImageData(0, 0, 8, 8);
      return data.every((value, index) => index % 4 === 3 || value < 12);
    };
    const watched = new WeakSet<HTMLVideoElement>();
    const watchFrames = (video: HTMLVideoElement) => {
      watched.add(video);
      const next = () =>
        video.requestVideoFrameCallback((_, { expectedDisplayTime, mediaTime }) => {
          const slot = video.closest<HTMLElement>('.preview-slot');
          if (slot?.classList.contains('front')) {
            recording.frames.push({
              at: expectedDisplayTime,
              mediaMs: mediaTime * 1000,
              shotId: slot.dataset.shot ?? '',
            });
          }
          next();
        });
      next();
    };
    let shown = '';
    let sinceChange = 0;
    const look = () => {
      requestAnimationFrame(look);
      const { contextTime = 0, performanceTime = 0 } = context?.getOutputTimestamp() ?? {};
      if (performanceTime > 0) {
        recording.clock.push({ at: performanceTime, contextMs: contextTime * 1000 });
      }
      for (const video of document.querySelectorAll<HTMLVideoElement>('.preview-slot video')) {
        if (!watched.has(video)) watchFrames(video);
      }
      const front = document.querySelector<HTMLElement>('.preview-slot.front');
      if (!front) return;
      const { shot: shotId = '', kind = '' } = front.dataset;
      sinceChange = shotId === shown ? sinceChange + 1 : 0;
      shown = shotId;
      const video = kind === 'video' ? front.querySelector('video') : null;
      const isDecoded = !video || video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
      // 看颜色比较慢，会拖慢播放，所以换镜头前后每一帧都看，平时隔一会儿看一次。
      const looksClosely = sinceChange < 12 || sinceChange % 30 === 0;
      recording.samples.push({
        at: performance.now(),
        shotId,
        kind,
        mediaMs: video ? video.currentTime * 1000 : null,
        hasPicture: isDecoded && !(video && looksClosely && isBlack(video)),
      });
    };
    requestAnimationFrame(look);
  });

/** 配音整体往后挪了这么多，就是停下来等过。 */
const STOP_MS = 5;

export interface PlaybackReport {
  switches: {
    number: number;
    picture: string;
    /** 新画面比该换的时候晚了多少。 */
    lateMs: number;
    /** 换的前后，画面最久多长时间没有动。24 帧的视频平常每帧 42 毫秒。 */
    stillMs: number | null;
  }[];
  /** 每个有视频的镜头，画面和声音差多少：95% 的帧不超过 usualMs，最差的一帧是 worstMs。正数是画面快了。 */
  drifts: { number: number; usualMs: number; worstMs: number; frames: number }[];
  blackFrames: number;
  /** 每句台词实际开始的时间，和清单里差多少。 */
  soundErrorMs: number;
  /** 途中画面跟不上，声音和画面一起停下来等了几次。 */
  stops: number;
  order: number[];
}

/** 和清单核对。以听到的声音为准，得出每个镜头该在什么时候。 */
export function reportPlayback(timeline: EpisodeTimeline, recording: Recording): PlaybackReport {
  const lines = timeline.shots.flatMap((shot) => shot.lines);
  const { samples, frames, sounds, clock } = recording;
  /** 两个时钟快慢不完全一样，机器忙时声卡还会停一下，所以按离得最近的一次对时换算，不能只在开头对一次。 */
  const near = (test: (one: Recording['clock'][number]) => boolean) =>
    clock.find(test) ?? clock.at(-1) ?? { at: 0, contextMs: 0 };
  const toContext = (at: number) => {
    const one = near((each) => each.at >= at);
    return one.contextMs + at - one.at;
  };
  const toPage = (contextMs: number) => {
    const one = near((each) => each.contextMs >= contextMs);
    return one.at + contextMs - one.contextMs;
  };
  /**
   * 整集的开头对应声卡时钟的哪里。中途停下来等过之后，配音会重新排，开头也就变了，所以一段一段地记。
   * 同一段里每句都算得出同一个开头，按最接近的那一句对。
   */
  const spoken = lines.filter(({ speech }) => speech);
  const originOf = ({ contextMs, offsetMs }: Sound, near: number) =>
    spoken
      .map((line) => contextMs - offsetMs - line.startMs)
      .reduce((a, b) => (Math.abs(b - near) < Math.abs(a - near) ? b : a));
  const [first] = sounds;
  if (!first || !spoken[0]) throw new Error('没有听到声音，没法核对');
  const spans = [{ at: 0, origin: first.contextMs - first.offsetMs - spoken[0].startMs }];
  let soundErrorMs = 0;
  for (const sound of sounds) {
    const last = spans.at(-1) as (typeof spans)[number];
    const origin = originOf(sound, last.origin);
    const error = Math.abs(origin - last.origin);
    if (error > STOP_MS) spans.push({ at: sound.at, origin });
    else soundErrorMs = Math.max(soundErrorMs, error);
  }
  const originAt = (at: number) => (spans.findLast((one) => one.at <= at) ?? spans[0])?.origin ?? 0;
  /** 整集里的这个时间，声音实际在网页时钟的什么时候出来。 */
  const heardAt = (episodeMs: number) => {
    const times = spans.map(({ origin }) => toPage(origin + episodeMs));
    const index = spans.findIndex(
      (_, at) => (times[at] ?? 0) < (spans[at + 1]?.at ?? Number.POSITIVE_INFINITY),
    );
    return times[index] ?? 0;
  };
  /** 反过来：网页时钟的这个时间，听到的是整集里的哪里。 */
  const heardMs = (at: number) => toContext(at) - originAt(at);
  const indexOf = (shotId: string) => timeline.shots.findIndex((shot) => shot.shotId === shotId);

  const order: number[] = [];
  const switches: PlaybackReport['switches'] = [];
  for (const [index, sample] of samples.entries()) {
    const shot = timeline.shots[indexOf(sample.shotId)];
    if (!shot || samples[index - 1]?.shotId === sample.shotId) continue;
    order.push(shot.number);
    if (order.length === 1) continue;
    const seen = samples.slice(index).find((one) => one.hasPicture) ?? sample;
    const cutAt = heardAt(shot.startMs);
    const before = timeline.shots[indexOf(samples[index - 1]?.shotId ?? '')];
    // 前后都在动时才算：停在最后一帧的，和地点图，本来就不动。
    const wasMoving = before?.picture.kind === 'video' && filled(before);
    // 换上来的第一帧早就在下面准备好了，不会再报一次，所以把换上来的那一刻也算进去。
    const moments = [...frames.map(({ at }) => at), seen.at]
      .filter((at) => at > cutAt - 250 && at < cutAt + 350)
      .sort((a, b) => a - b);
    const gaps = moments.slice(1).map((at, position) => at - (moments[position] ?? at));
    switches.push({
      number: shot.number,
      picture: shot.picture.kind,
      lateMs: Math.round(seen.at - cutAt),
      stillMs: wasMoving && shot.picture.kind === 'video' ? Math.round(Math.max(...gaps)) : null,
    });
  }

  const drifts = timeline.shots.flatMap((shot) => {
    const { picture } = shot;
    if (picture.kind !== 'video') return [];
    const own = frames.flatMap(({ at, mediaMs, shotId }) => {
      const elapsedMs = heardMs(at) - shot.startMs;
      const isOwn = shotId === shot.shotId && elapsedMs >= 0;
      const isPlaying = picture.fromMs + elapsedMs < picture.toMs - 50;
      return isOwn && isPlaying ? [mediaMs - picture.fromMs - elapsedMs] : [];
    });
    const worst = own.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
    const sizes = own.map(Math.abs).sort((a, b) => a - b);
    const usual = sizes[Math.floor(sizes.length * 0.95)] ?? Number.POSITIVE_INFINITY;
    return [
      {
        number: shot.number,
        usualMs: Math.round(usual),
        worstMs: Math.round(worst),
        frames: own.length,
      },
    ];
  });
  return {
    switches,
    drifts,
    blackFrames: samples.filter(({ hasPicture }) => !hasPicture).length,
    soundErrorMs: Math.round(soundErrorMs),
    stops: spans.length - 1,
    order,
  };
}

const filled = ({ picture, startMs, endMs }: EpisodeTimeline['shots'][number]) =>
  picture.kind === 'video' && endMs - startMs - (picture.toMs - picture.fromMs) < 50;
