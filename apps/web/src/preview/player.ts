import {
  type Clip,
  type Cue,
  clipsOf,
  cuesOf,
  type EpisodeTimeline,
  type FinalMusic,
  shotIndexAt,
  type TimelineShot,
  type TimeSpan,
} from '@green-fruit/shared';
import { releaseSound, takeSound } from '../one-sound.ts';
import { MusicTrack } from './music.ts';
import { Slot } from './slot.ts';
import { Sounds } from './sounds.ts';

/** 正在放的、下一个、再下一个。更远的不下载，已经放过的马上放掉，所以一集再长内存也不会涨。 */
const SLOTS = 3;
/** 提前下载几个镜头的声音，包括正在放的。 */
const SOUND_SHOTS = 4;
/** 从开始到真的出画面要一点时间，所以下一个提前这么久在下面开始放，换上来时正好在动。 */
const PREROLL_MS = 40;
/** 按下播放之后，等画面真的动起来再对时，最多等这么久。 */
const LAUNCH_MS = 300;
/** 等下载时，这么久没有收到一点新的内容，就当作读不到。慢但是一直在收的接着等。 */
const PATIENCE_MS = 15_000;
/** 拖动时停下来这么久，才去下载那里的画面。 */
const DRAG_SETTLE_MS = 120;
/** 现在画的，要到下一次刷新屏幕才看得见，所以按稍后一点的时间画。 */
const DISPLAY_LEAD_MS = 8;
const REWIND_AFTER_MS = 1000;
const RESUME_MS = 1500;

/** 一个镜头，和在它里面放了多久。 */
export interface ShotPlace {
  shotId: string;
  insideMs: number;
}

export interface PreviewState {
  /** 人按了播放，还没有停。在等下载时也是 true。 */
  isPlaying: boolean;
  /** 在等下载。 */
  isWaiting: boolean;
  /** 没有镜头时为 -1。 */
  shotIndex: number;
  /** 正在念的台词，用来显示字幕。 */
  lineId: string | null;
  /** 视频没有读到的镜头，放到时会跳过。 */
  failedShots: readonly string[];
  /** 声音没有读到的台词，放到时没有声音。 */
  silentLines: readonly string[];
  /** 视频自己的声音没有读到，改放配音的镜头。 */
  replacedShots: readonly string[];
  /** 背景音乐没有读到，先没有它。 */
  isMusicLost: boolean;
  /** 只在这一场里循环。 */
  loopSceneId: string | null;
}

export const IDLE: PreviewState = {
  isPlaying: false,
  isWaiting: false,
  shotIndex: -1,
  lineId: null,
  failedShots: [],
  silentLines: [],
  replacedShots: [],
  isMusicLost: false,
  loopSceneId: null,
};

/** 最近放过的是哪一个，正在放哪个镜头由它说。 */
let active: PreviewPlayer | null = null;

let playingShot: string | null = null;
const playingListeners = new Set<() => void>();
function announce(shotId: string | null) {
  if (shotId === playingShot) return;
  playingShot = shotId;
  for (const listener of playingListeners) listener();
}
/** 正在放哪个镜头，没有在放时为 null。只读：播放不改变页面选中的镜头。 */
export const playing = {
  get: () => playingShot,
  subscribe: (listener: () => void) => {
    playingListeners.add(listener);
    return () => void playingListeners.delete(listener);
  },
};

/**
 * 按清单连着播放一集。以声卡的时钟为准：声音按它排好，画面跟着它走。视频一直静音，放它自己的声音时，也是从
 * 单独取出来的文件里放，和配音走同一条路，所以画面追赶时声音不会变调。画面由几个 Slot 轮流显示，
 * 下一个总是提前准备好。不依赖 React：每一帧都要算，不能等界面重画。
 */
export class PreviewPlayer {
  readonly #slots: Slot[];
  #timeline: EpisodeTimeline;
  #clips: Clip[];
  #cues: Cue[];
  #state = IDLE;
  #front: Slot | null = null;
  /** 停着时的位置。 */
  #position = 0;
  /** 走着时，声卡的 contextS 秒对应整集里的 ms。停着或在等下载时为 null。 */
  #anchor: { contextS: number; ms: number } | null = null;
  #context: AudioContext | null = null;
  #sounds: Sounds | null = null;
  #music: FinalMusic | null = null;
  #musicTrack: MusicTrack | null = null;
  #volume = 1;
  #loop: string | null = null;
  #frame = 0;
  #isPreparing = false;
  #patience: ReturnType<typeof setTimeout> | undefined;
  /** 正在等哪一层下载。等的是配音，或者没有在等时为 undefined。 */
  #awaited: Slot | undefined;
  #dragging: ReturnType<typeof setTimeout> | undefined;
  readonly #sound = { stop: () => this.pause() };
  readonly #failedClips = new Set<string>();
  readonly #listeners = new Set<() => void>();
  readonly #tickListeners = new Set<(ms: number) => void>();

  /** isExact：和导出来的一模一样，没有视频的镜头只放图，不推近，也不写景别和动作。 */
  constructor(host: HTMLElement, timeline: EpisodeTimeline, { isExact = false } = {}) {
    this.#slots = Array.from(
      { length: SLOTS },
      () =>
        new Slot(
          (slot) => this.#onSettled(slot),
          (slot) => {
            if (slot === this.#awaited) this.#beginPatience();
          },
          { isExact, aspectRatio: timeline.aspectRatio },
        ),
    );
    host.replaceChildren(...this.#slots.map((slot) => slot.root));
    this.#timeline = timeline;
    this.#clips = clipsOf(timeline.shots);
    this.#cues = cuesOf(timeline.shots, this.#clips, timeline.bedPasses);
    document.addEventListener('visibilitychange', this.#onVisibility);
    this.#prepare();
    this.#report();
  }

  // ---- 给界面用的 ----

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  readonly getState = () => this.#state;

  /** 每一帧，以及位置变了的时候，告诉现在放到哪里。 */
  onTick(listener: (ms: number) => void) {
    this.#tickListeners.add(listener);
    listener(this.position);
    return () => void this.#tickListeners.delete(listener);
  }

  /** 看到的和听到的位置。 */
  get position(): number {
    if (!this.#anchor) return this.#position;
    return Math.min(this.#end, Math.max(this.#anchor.ms, this.#episodeMs(this.#heardContextS())));
  }

  async play() {
    if (this.#state.isPlaying || this.#clips.length === 0) return;
    // 先让别处停下，再说正在放的是自己。
    takeSound(this.#sound);
    active = this;
    if (this.position >= this.#end) this.#position = this.#start;
    this.#set({ isPlaying: true });
    this.#context ??= this.#openSound();
    // 浏览器只许在人点过之后出声，所以到这时才打开。不许的时候它不报错，只是一直等，这时退回暂停，让人再点。
    await Promise.race([
      this.#context.resume(),
      new Promise((resolve) => setTimeout(resolve, RESUME_MS)),
    ]);
    if (this.#context.state !== 'running') return this.pause();
    if (this.#state.isPlaying && !this.#anchor) this.#begin();
  }

  pause() {
    if (!this.#state.isPlaying) return;
    this.#halt(this.position);
    this.#set({ isPlaying: false, isWaiting: false });
    this.#prepare();
    this.#report();
  }

  toggle() {
    if (this.#state.isPlaying) this.pause();
    else void this.play();
  }

  /**
   * 移到整集里的某个时间。拖动途中不出声，只看画面；经过的地方不下载，停下来一会儿才去下载。放开时
   * 要再调用一次，isDragging 为 false，原来在放就接着放。
   */
  seek(ms: number, { isDragging = false } = {}) {
    if (this.#clips.length === 0) return;
    const to = Math.max(0, Math.min(ms, this.#timeline.durationMs));
    // 移到别的场，就不再循环原来那一场。
    if (this.#loop && this.#sceneAt(to)?.sceneId !== this.#loop) this.#loop = null;
    this.#halt(to);
    clearTimeout(this.#dragging);
    if (!isDragging) return this.#resume();
    const clip = this.#clipAt(to);
    const isLoaded = this.#slots.some((slot) => slot.clip === clip);
    if (isLoaded) this.#prepare();
    else this.#dragging = setTimeout(() => this.#prepare(), DRAG_SETTLE_MS);
    this.#report();
  }

  seekToShot(index: number) {
    const shot = this.#timeline.shots[index];
    if (shot) this.seek(shot.startMs);
  }

  /** 移到一个镜头里的某个地方。清单里没有这个镜头时不动。 */
  seekTo({ shotId, insideMs }: ShotPlace) {
    const shot = this.#timeline.shots.find((one) => one.shotId === shotId);
    if (!shot) return;
    // 只有最后一个镜头能停在结尾，别的停在结尾就是下一个镜头了。
    const last = shot === this.#timeline.shots.at(-1) ? shot.endMs : shot.endMs - 1;
    this.seek(Math.min(shot.startMs + insideMs, last));
  }

  /** 放到哪个镜头的哪里。两边的清单不一样新时，只有它对得上，整集里的时间对不上。 */
  get place(): ShotPlace | null {
    const at = this.position;
    const shot = this.#shotAt(at);
    return shot ? { shotId: shot.shotId, insideMs: at - shot.startMs } : null;
  }

  /** 上一个或下一个镜头。放过一会儿之后按“上一个”，先回到这个镜头的开头。 */
  step(by: 1 | -1) {
    const { shots } = this.#timeline;
    const at = this.position;
    const index = shotIndexAt(shots, at);
    const playedMs = at - (shots[index]?.startMs ?? 0);
    const target = by === -1 && playedMs > REWIND_AFTER_MS ? index : index + by;
    this.seekToShot(Math.max(0, Math.min(target, shots.length - 1)));
  }

  /** 只在这一场里循环。null 是不循环。 */
  setLoop(sceneId: string | null) {
    this.#loop = sceneId;
    this.#prepare();
    this.#report();
  }

  setVolume(volume: number) {
    this.#volume = volume;
    this.#sounds?.setVolume(volume);
  }

  /** 背景音乐，只有成片页有。只改音量时正在放的不停。 */
  setMusic(music: FinalMusic | null) {
    this.#music = music;
    this.#musicTrack?.set(music);
    this.#prepare();
  }

  /** 换成新的清单，留在同一个镜头的同一个地方。正在放的那一截没有变时不会重新下载。 */
  setTimeline(timeline: EpisodeTimeline) {
    const at = this.position;
    const before = this.#timeline.shots[shotIndexAt(this.#timeline.shots, at)];
    this.#timeline = timeline;
    this.#clips = clipsOf(timeline.shots);
    this.#cues = cuesOf(timeline.shots, this.#clips, timeline.bedPasses);
    if (!timeline.scenes.some(({ sceneId }) => sceneId === this.#loop)) this.#loop = null;
    const after = timeline.shots.find(({ shotId }) => shotId === before?.shotId);
    const to =
      before && after
        ? Math.min(after.startMs + at - before.startMs, after.endMs - 1)
        : Math.min(at, timeline.durationMs);
    this.#halt(to);
    this.#resume();
  }

  /** 再下载一次没有读到的。 */
  retry() {
    this.#failedClips.clear();
    this.#sounds?.forgetFailed();
    this.#musicTrack?.forgetFailed();
    for (const slot of this.#slots) if (slot.hasFailed) slot.release();
    this.#halt(this.position);
    this.#resume();
  }

  destroy() {
    this.#halt(this.position);
    clearTimeout(this.#dragging);
    document.removeEventListener('visibilitychange', this.#onVisibility);
    releaseSound(this.#sound);
    for (const slot of this.#slots) slot.release();
    void this.#context?.close();
    if (active === this) {
      active = null;
      announce(null);
    }
    this.#listeners.clear();
    this.#tickListeners.clear();
  }

  // ---- 时钟 ----

  get #start() {
    return this.#sceneOfLoop?.startMs ?? 0;
  }
  get #end() {
    return this.#sceneOfLoop?.endMs ?? this.#timeline.durationMs;
  }
  get #sceneOfLoop(): TimeSpan | undefined {
    return this.#timeline.scenes.find(({ sceneId }) => sceneId === this.#loop);
  }
  #sceneAt(ms: number) {
    return this.#timeline.scenes[shotIndexAt(this.#timeline.scenes, ms)];
  }

  /** 声卡的时间换成整集里的时间。 */
  #episodeMs(contextS: number): number {
    const anchor = this.#anchor ?? { contextS: 0, ms: 0 };
    return anchor.ms + (contextS - anchor.contextS) * 1000;
  }

  /** 声卡已经真的在出声，能对时了。刚打开时要等几十毫秒。 */
  get #isSounding(): boolean {
    return (this.#context?.getOutputTimestamp().performanceTime ?? 0) > 0;
  }

  /** 音箱里正在响的，是声卡时钟的哪个时间。送给声卡之后要过一会儿才听得到，蓝牙耳机可能要 0.2 秒。 */
  #heardContextS(): number {
    const context = this.#context;
    if (!context) return 0;
    const { contextTime = 0, performanceTime = 0 } = context.getOutputTimestamp();
    // 有的浏览器没有。不能总用 currentTime：它一次跳十几毫秒。
    if (performanceTime === 0) return context.currentTime - (context.outputLatency || 0);
    return contextTime + (performance.now() - performanceTime + DISPLAY_LEAD_MS) / 1000;
  }

  #openSound(): AudioContext {
    const context = new AudioContext({ latencyHint: 'interactive' });
    this.#sounds = new Sounds(context, {
      onLoaded: () => this.#onSoundLoaded(),
      onProgress: (mediaId) => {
        if (!this.#state.isWaiting || this.#awaited) return;
        // 只认正在等的这个镜头的。后面几句还在慢慢收，不能说明这一句还会来。
        const cues = this.#cuesAt(this.#position);
        if (cues.some((cue) => cue.mediaId === mediaId)) this.#beginPatience();
      },
    });
    this.#sounds.setVolume(this.#volume);
    this.#musicTrack = new MusicTrack(context, this.#sounds.output, () => this.#onSoundLoaded());
    this.#musicTrack.set(this.#music);
    // 系统打断声音时，例如电脑睡眠，时钟会停住。
    context.addEventListener('statechange', () => {
      if (context.state !== 'running' && this.#anchor) this.pause();
    });
    return context;
  }

  /** 停住时钟、声音和画面，停在 ms。不改“人按了播放”。 */
  #halt(ms: number) {
    this.#position = ms;
    this.#anchor = null;
    cancelAnimationFrame(this.#frame);
    this.#endPatience();
    this.#sounds?.stop();
    this.#musicTrack?.stop();
    for (const slot of this.#slots) slot.stop();
  }

  /** 位置或内容变了之后：准备好那里的画面，原来在放就接着放。 */
  #resume() {
    if (this.#state.isPlaying && this.#context?.state === 'running') return this.#begin();
    this.#prepare();
    this.#report();
  }

  /** 从停着的位置开始走。画面或配音还没有准备好时先等。 */
  #begin() {
    const at = this.#position;
    const clip = this.#clipAt(at);
    if (!clip) return;
    this.#prepare();
    if (this.#failedClips.has(clip.key)) return this.#skip(clip);
    const slot = this.#slots.find((one) => one.clip === clip);
    const isHeard = this.#sounds?.isSettled(this.#cuesAt(at)) && this.#musicTrack?.isSettled(at);
    if (!slot?.isReady || !isHeard) {
      return this.#wait(slot);
    }
    this.#endPatience();
    this.#show(slot);
    this.#set({ isWaiting: false });
    this.#launch(slot, at - clip.startMs);
  }

  /** 视频从开始放到画面动要几十毫秒，每次不一样。等它真的动了再对时，声音和画面从一开始就对得上。 */
  #launch(slot: Slot, elapsedMs: number) {
    const moved = slot.launch(elapsedMs);
    const since = performance.now();
    const check = () => {
      const movedMs = moved?.() ?? 0;
      const isRolling = this.#isSounding && (!moved || movedMs > 0);
      if (!isRolling && performance.now() - since < LAUNCH_MS) {
        this.#frame = requestAnimationFrame(check);
        return;
      }
      this.#anchor = { contextS: this.#heardContextS(), ms: this.#position + movedMs };
      this.#tick();
    };
    check();
  }

  #wait(slot: Slot | undefined) {
    this.#set({ isWaiting: true });
    this.#awaited = slot?.isReady ? undefined : slot;
    this.#beginPatience();
    this.#report();
  }

  /** 开始等，或者又收到了一点，重新数起。 */
  #beginPatience() {
    clearTimeout(this.#patience);
    this.#patience = setTimeout(() => {
      if (this.#awaited) this.#awaited.fail();
      else {
        this.#sounds?.giveUp(this.#cuesAt(this.#position));
        this.#musicTrack?.giveUp();
      }
    }, PATIENCE_MS);
  }

  #endPatience() {
    clearTimeout(this.#patience);
    this.#awaited = undefined;
  }

  /** 这一截的视频没有读到，从下一截接着放。后面没有了就停下来。 */
  #skip(clip: Clip) {
    const at = clip.endMs;
    // 循环的这一场全都读不到时，不能一直绕圈。
    const others = this.#clips.filter(
      ({ startMs, endMs, key }) =>
        startMs >= this.#start && endMs <= this.#end && !this.#failedClips.has(key),
    );
    if (others.length === 0 || (at >= this.#end && !this.#loop)) {
      this.#halt(Math.min(at, this.#end));
      this.#set({ isPlaying: false, isWaiting: false });
      return this.#report();
    }
    this.#halt(at >= this.#end ? this.#start : at);
    this.#begin();
  }

  readonly #tick = () => {
    if (!this.#anchor || !this.#sounds) return;
    const at = this.position;
    if (at >= this.#end) {
      if (!this.#loop) {
        this.#halt(this.#end);
        this.#set({ isPlaying: false });
        return this.#report();
      }
      this.#halt(this.#start);
      return this.#begin();
    }
    const clip = this.#clipAt(at);
    if (clip && clip !== this.#front?.clip) {
      const slot = this.#slots.find((one) => one.clip === clip);
      if (this.#failedClips.has(clip.key)) return this.#skip(clip);
      if (!slot?.isReady || !this.#sounds.isSettled(this.#cuesAt(clip.startMs))) {
        // 还没有下载好：停在换镜头的地方，眼前还是上一个的最后一帧。
        this.#halt(clip.startMs);
        return this.#begin();
      }
      this.#show(slot);
      this.#prepare();
    }
    const front = this.#front;
    if (front?.clip && !front.sync(at - front.clip.startMs, true)) {
      front.aim(mediaMsAt(front.clip, at));
      this.#halt(at);
      return this.#begin();
    }
    const next = clip && this.#nextOf(clip);
    if (next && next.startMs > at && next.startMs - at <= PREROLL_MS) {
      const slot = this.#slots.find((one) => one.clip === next);
      if (slot?.isReady) slot.start();
    }
    const { contextS, ms } = this.#anchor;
    const nowMs = this.#episodeMs(this.#context?.currentTime ?? 0);
    const atContext = (episodeMs: number) => contextS + (episodeMs - ms) / 1000;
    this.#sounds.schedule(this.#cuesFrom(at), nowMs, atContext);
    this.#musicTrack?.schedule(nowMs, atContext);
    this.#report();
    this.#frame = requestAnimationFrame(this.#tick);
  };

  // ---- 提前准备 ----

  #clipAt(ms: number): Clip | undefined {
    return this.#clips[shotIndexAt(this.#clips, ms)];
  }
  #shotAt(ms: number): TimelineShot | undefined {
    return this.#timeline.shots[shotIndexAt(this.#timeline.shots, ms)];
  }

  /** 接下来放哪一截。循环时，这一场的最后一截之后是它的第一截。 */
  #nextOf(clip: Clip): Clip | undefined {
    const next = this.#clips[this.#clips.indexOf(clip) + 1];
    if (this.#loop && (!next || next.startMs >= this.#end)) return this.#clipAt(this.#start);
    return next;
  }

  /** 一个镜头里要放的声音。视频自己的声音没有读到时，换成配音，不会没有声音。 */
  #cuesOf(shot: TimelineShot | undefined): Cue[] {
    if (!shot) return [];
    return this.#cues
      .filter(({ shotIds }) => shotIds.includes(shot.shotId))
      .flatMap((cue) => (this.#sounds?.hasFailed(cue) ? [cue, ...cue.instead] : [cue]));
  }
  readonly #cuesAt = (ms: number) => this.#cuesOf(this.#shotAt(ms));

  /** 接下来几个镜头的声音。循环时接着数这一场的开头。读不到视频的会跳过，声音也不放。 */
  #cuesFrom(ms: number): Cue[] {
    const { shots } = this.#timeline;
    const [first, end] = [shotIndexAt(shots, this.#start), shotIndexAt(shots, this.#end - 1)];
    const cues = new Set<Cue>();
    let index = shotIndexAt(shots, ms);
    for (let count = 0; count < SOUND_SHOTS; count += 1) {
      const shot = shots[index];
      const isSkipped = shot && this.#failedShots.includes(shot.shotId);
      if (!isSkipped) for (const cue of this.#cuesOf(shot)) cues.add(cue);
      index += 1;
      if (index > end) {
        if (!this.#loop) break;
        index = first;
      }
    }
    return [...cues];
  }

  /** 现在和接下来的几截各占一层，多出来的放掉。没有在放时只准备眼前的，不白白下载。 */
  #prepare() {
    this.#isPreparing = true;
    this.#fillSlots();
    this.#isPreparing = false;
  }

  #fillSlots() {
    const at = this.position;
    const clip = this.#clipAt(at);
    if (!clip) {
      for (const slot of this.#slots) slot.release();
      return;
    }
    const wanted = [clip];
    const count = this.#state.isPlaying ? SLOTS : 1;
    for (let next = this.#nextOf(clip); next && wanted.length < count; next = this.#nextOf(next)) {
      if (wanted.includes(next)) break;
      wanted.push(next);
    }
    // 眼前的内容换掉了，它那一层要等新的准备好才能换下来。这时少准备最远的一个，新的才有地方放。
    const isReplaced =
      this.#front !== null && !wanted.some(({ key }) => key === this.#front?.clip?.key);
    if (isReplaced && wanted.length === SLOTS) wanted.pop();
    // 更新清单之后，内容没变的那一截还用原来那一层。
    const held = new Map<Clip, Slot>();
    for (const one of wanted) {
      const slot = this.#slots.find((each) => each.clip?.key === one.key);
      if (!slot) continue;
      slot.clip = one;
      held.set(one, slot);
    }
    const free = this.#slots.filter((slot) => ![...held.values()].includes(slot));
    // 眼前的这一层等新的准备好才换下来，不然会黑一下。
    const isFrontStale = this.#front !== null && free.includes(this.#front);
    const usable = free.filter((slot) => !isFrontStale || slot !== this.#front);
    for (const one of wanted) {
      const mediaMs = mediaMsAt(one, one === clip ? at : one.startMs);
      const slot = held.get(one);
      if (slot) {
        if (!this.#anchor) slot.aim(mediaMs);
        continue;
      }
      const own = usable.shift();
      if (this.#failedClips.has(one.key)) own?.fail(one);
      else own?.load(one, mediaMs);
    }
    for (const slot of usable) slot.release();
    this.#sounds?.keep(this.#cuesFrom(at));
    this.#musicTrack?.keep(at);
    const own = this.#slots.find((slot) => slot.clip === clip);
    if (own && (own.isReady || own.hasFailed) && !this.#anchor) this.#show(own);
  }

  #show(slot: Slot) {
    if (this.#front !== slot) {
      slot.root.classList.add('front');
      this.#front?.root.classList.remove('front');
      this.#front?.stop();
      this.#front = slot;
    }
    if (slot.clip && !this.#anchor) slot.sync(this.#position - slot.clip.startMs, false);
  }

  #onSettled(slot: Slot) {
    if (!slot.clip) return;
    if (slot.hasFailed) this.#failedClips.add(slot.clip.key);
    // 准备的过程中马上就好的，由正在准备的那一步接着处理。
    if (this.#isPreparing) return;
    if (this.#anchor) return this.#report();
    const isHere = slot.clip === this.#clipAt(this.#position);
    if (isHere) this.#show(slot);
    if (isHere && this.#state.isWaiting) return this.#begin();
    this.#report();
  }

  #onSoundLoaded() {
    // 没有读到的可能有别的代替，马上去下载。
    this.#prepare();
    if (this.#state.isWaiting) this.#begin();
    else this.#report();
  }

  readonly #onVisibility = () => {
    if (document.hidden) this.pause();
  };

  // ---- 告诉界面 ----

  get #failedShots(): string[] {
    return this.#clips.flatMap(({ key, shotIds }) => (this.#failedClips.has(key) ? shotIds : []));
  }

  #report() {
    const at = this.position;
    const { shots } = this.#timeline;
    const shotIndex = shotIndexAt(shots, at);
    // 视频里说晚了的话，会说到下一个镜头里去，所以也看前一个镜头的。
    // 唱的跟着歌走，不一定在它自己的镜头里。
    const line = shots
      .flatMap(({ lines }, index) =>
        lines.filter(({ sung }) => sung || index === shotIndex || index === shotIndex - 1),
      )
      .find(({ startMs, endMs }) => startMs <= at && at < endMs);
    const failed = this.#cuesFrom(at).filter((one) => this.#sounds?.hasFailed(one));
    // 有配音代替的不算没有声音。
    const silent = failed.filter(({ instead }) => instead.length === 0);
    this.#set({
      shotIndex,
      lineId: line?.lineId ?? null,
      failedShots: this.#failedShots,
      silentLines: silent.flatMap(({ lineIds }) => lineIds),
      replacedShots: failed.flatMap(({ instead }) => instead.flatMap(({ shotIds }) => shotIds)),
      isMusicLost: this.#musicTrack?.hasFailed ?? false,
      loopSceneId: this.#loop,
    });
    for (const listener of this.#tickListeners) listener(at);
  }

  /** 真的变了才通知，界面不用每一帧重画。 */
  #set(changes: Partial<PreviewState>) {
    const next = { ...this.#state, ...changes };
    if (JSON.stringify(next) === JSON.stringify(this.#state)) return;
    this.#state = next;
    if (!next.isPlaying) releaseSound(this.#sound);
    if (active === this) {
      announce(next.isPlaying ? (this.#timeline.shots[next.shotIndex]?.shotId ?? null) : null);
    }
    for (const listener of this.#listeners) listener();
  }
}

/** 放到 ms 时，在视频里是哪个时间。放完之后停在最后一帧。 */
function mediaMsAt({ picture, startMs }: Clip, ms: number): number {
  if (picture.kind !== 'video') return 0;
  const last = Math.max(picture.fromMs, picture.toMs - LAST_FRAME_MS);
  return Math.min(last, picture.fromMs + Math.max(0, ms - startMs));
}
/** 正好停在结尾时，显示的会是后面那个镜头的第一帧，或者什么都没有。 */
const LAST_FRAME_MS = 60;
