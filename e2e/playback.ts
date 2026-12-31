/// <reference lib="dom" />
import type { EpisodeTimeline } from '@green-fruit/shared';
import type { Page } from '@playwright/test';

/*
 * 从播放器外面量它放得准不准：只看浏览器真的显示了什么画面、什么时候送出声音，不看播放器自己怎么说。
 *
 * 机器很忙时，浏览器会有一百多毫秒连一帧都不画，声卡也会停一下，换谁来写都一样。所以除了实际晚了多少，还算
 * 出其中有多少是播放器自己的：浏览器画了、它却没有换上的帧，和页面自己占用的处理器时间。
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
/** 页面主线程做的一件事：什么时候开始、过了多久、真正占用了多少处理器时间，毫秒，网页时钟。 */
interface Task {
  at: number;
  wallMs: number;
  cpuMs: number;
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
    /** 已经有画面的。定位途中浏览器说没有新的画面，但屏幕上还是原来那一帧，不是黑的；换了视频才没有。 */
    const drawn = new WeakSet<HTMLVideoElement>();
    const watchFrames = (video: HTMLVideoElement) => {
      watched.add(video);
      video.addEventListener('emptied', () => drawn.delete(video));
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
      if (video && isDecoded) drawn.add(video);
      const isHeld = video !== null && !isDecoded && video.seeking && drawn.has(video);
      // 看颜色比较慢，会拖慢播放，所以换镜头前后每一帧都看，平时隔一会儿看一次。
      const looksClosely = sinceChange < 12 || sinceChange % 30 === 0;
      recording.samples.push({
        at: performance.now(),
        shotId,
        kind,
        mediaMs: video ? video.currentTime * 1000 : null,
        hasPicture: isHeld || (isDecoded && !(video && looksClosely && isBlack(video))),
      });
    };
    requestAnimationFrame(look);
  });

/**
 * 每次要放声音时，都正好赶上声卡又往前走了一截：它一次取走好几毫秒的声音，算好时间、还没有开始放的那一会儿碰上了，算的就已经
 * 过去了。平时偶尔才碰上，这样每次都碰得上。在 watchPlayback 之后、打开页面之前调用。
 */
export const advanceBeforeStart = (page: Page) =>
  page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const { context } = this;
      const [before, since] = [context.currentTime, performance.now()];
      while (context.currentTime === before && performance.now() - since < 50);
      // 一次取的分成几小份，等它取完。
      const moved = performance.now();
      while (performance.now() - moved < 1);
      return start.apply(this, args);
    };
  });

const MARK = '开始记录主线程';

/**
 * 记下页面主线程做了什么，到返回的函数调用为止。只有浏览器的跟踪记录分得清“页面自己在忙”和“轮不到它”：
 * 前者占用处理器时间，后者只是过了那么久。页面打开之后再调用。
 */
export async function watchMainThread(page: Page): Promise<() => Promise<Task[]>> {
  const browser = page.context().browser();
  if (!browser) throw new Error('没有浏览器');
  const categories = ['disabled-by-default-devtools.timeline', 'blink.user_timing'];
  await browser.startTracing(page, { categories });
  const markedAt = await page.evaluate((name) => performance.mark(name).startTime, MARK);
  return async () => {
    interface TraceEvent {
      name: string;
      pid: number;
      tid: number;
      /** 微秒。 */
      ts: number;
      dur?: number;
      tdur?: number;
    }
    const trace = JSON.parse((await browser.stopTracing()).toString());
    const events: TraceEvent[] = trace.traceEvents;
    const mark = events.find(({ name }) => name === MARK);
    if (!mark) throw new Error('跟踪记录里没有这个页面');
    const tasks = events.filter(
      ({ name, pid, tid }) => name === 'RunTask' && pid === mark.pid && tid === mark.tid,
    );
    return tasks.map(({ ts, dur = 0, tdur = dur }) => ({
      at: markedAt + (ts - mark.ts) / 1000,
      wallMs: dur / 1000,
      cpuMs: tdur / 1000,
    }));
  };
}

/** 屏幕每秒 60 帧。 */
const REFRESH_MS = 1000 / 60;
/**
 * 声卡的时钟和网页的时钟，快慢差了这么多，就是它停过，或者停过之后还没走稳。测试用的声卡平时每隔几秒就会差
 * 二十几毫秒，那不算。
 */
const UNSTEADY_MS = 40;
/** 浏览器没有画的时间，比它该画的多出这么多，就是机器停顿了一下。 */
const PAUSE_MS = 30;
/** 画面是慢慢追上声音的，不会跳。声卡和机器都稳了这么久之后，要对得上。 */
const RECOVER_MS = 1500;

/** 配音整体往后挪了这么多，就是停下来等过。 */
const STOP_MS = 5;

export interface PlaybackReport {
  switches: {
    number: number;
    picture: string;
    /** 新画面比该换的时候晚了多少。 */
    lateMs: number;
    /** 其中播放器自己的有多少。机器不忙时和 lateMs 差不多。声卡没有走稳，说不准该什么时候换时，为 null。 */
    ownMs: number | null;
    /** 换的前后，画面最久多长时间没有动。24 帧的视频平常每帧 42 毫秒。 */
    stillMs: number | null;
  }[];
  /**
   * 每个有视频的镜头，画面和声音差多少：95% 的帧不超过 usualMs，最差的一帧是 worstMs。正数是画面快了。
   * 只看声卡和机器都稳的时候，frames 是看了几帧，skipped 是没有看的。
   */
  drifts: {
    number: number;
    usualMs: number | null;
    worstMs: number;
    frames: number;
    skipped: number;
  }[];
  blackFrames: number;
  /** 每句台词实际开始的时间，和清单里差多少。 */
  soundErrorMs: number;
  /** 途中画面跟不上，声音和画面一起停下来等了几次。 */
  stops: number;
  order: number[];
}

/** 和清单核对。以听到的声音为准，得出每个镜头该在什么时候。 */
export function reportPlayback(
  timeline: EpisodeTimeline,
  recording: Recording,
  tasks: readonly Task[],
): PlaybackReport {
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

  /** 两帧之间，播放器自己的有多久：本来就要等一次刷新；页面忙过了头的，照它占用的处理器时间算。 */
  const ownWait = (from: number, to: number) => {
    const busyMs = tasks.reduce((sum, { at, wallMs, cpuMs }) => {
      const overlap = Math.min(at + wallMs, to) - Math.max(at, from);
      return sum + Math.max(0, Math.min(overlap, cpuMs));
    }, 0);
    return Math.min(to - from, Math.max(REFRESH_MS, busyMs));
  };
  /** 晚了的这一段里，播放器自己的有多少，一帧一帧地看。再长的是机器没有轮到它。 */
  const ownPart = (cutAt: number, seenAt: number) => {
    const missed = samples.flatMap(({ at }) => (at >= cutAt && at < seenAt ? [at] : []));
    const moments = [cutAt, ...missed, seenAt];
    const own = moments.slice(1).map((to, index) => ownWait(moments[index] ?? to, to));
    // 早换了的，也照实写。
    return seenAt < cutAt ? seenAt - cutAt : own.reduce((sum, one) => sum + one, 0);
  };
  /** 到这时为止，声卡走稳了没有。正停着时没有新的对时，所以也看这之后的第一次。 */
  const isSteady = (at: number) => {
    const after = clock.findIndex((one) => one.at >= at);
    const seen = after === -1 ? clock : clock.slice(0, after + 1);
    const lags = seen
      .filter((one) => one.at >= at - RECOVER_MS)
      .map((one) => one.at - one.contextMs);
    return Math.max(...lags) - Math.min(...lags) <= UNSTEADY_MS;
  };

  /** 浏览器有好几帧没有画，又不是因为页面自己在忙的时候。画面会落下，之后慢慢追上。 */
  const pauses = samples.flatMap(({ at }, index) => {
    const last = samples[index - 1]?.at ?? at;
    return at - last - ownWait(last, at) > PAUSE_MS ? [{ from: last, to: at + RECOVER_MS }] : [];
  });
  const isPaused = (at: number) => pauses.some(({ from, to }) => at >= from && at < to);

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
      ownMs: isSteady(seen.at) ? Math.round(ownPart(cutAt, seen.at)) : null,
      stillMs: wasMoving && shot.picture.kind === 'video' ? Math.round(Math.max(...gaps)) : null,
    });
  }

  const drifts = timeline.shots.flatMap((shot) => {
    const { picture } = shot;
    if (picture.kind !== 'video') return [];
    const all = frames.flatMap(({ at, mediaMs, shotId }) => {
      const elapsedMs = heardMs(at) - shot.startMs;
      const isOwn = shotId === shot.shotId && elapsedMs >= 0;
      const isPlaying = picture.fromMs + elapsedMs < picture.toMs - 50;
      return isOwn && isPlaying ? [{ at, driftMs: mediaMs - picture.fromMs - elapsedMs }] : [];
    });
    const own = all.flatMap(({ at, driftMs }) => (isSteady(at) && !isPaused(at) ? driftMs : []));
    const worst = own.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
    const sizes = own.map(Math.abs).sort((a, b) => a - b);
    const usual = sizes[Math.floor(sizes.length * 0.95)];
    return [
      {
        number: shot.number,
        usualMs: usual === undefined ? null : Math.round(usual),
        worstMs: Math.round(worst),
        frames: own.length,
        skipped: all.length - own.length,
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
