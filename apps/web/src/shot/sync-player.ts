/**
 * 几个视频一起播放：同时开始、同时停、一起逐帧，拖到哪里都一起到。
 *
 * 浏览器各放各的，开始得有先有后，放久了也会错开。这里以一个为准（有声音的那个，它的速度不能动，
 * 不然听得出来），其余的每一帧和它比，差一点就稍微放快或放慢，差得多才直接跳过去。
 */

/** 只用得到这些，测试时可以换成假的。 */
export type Playable = Pick<
  HTMLVideoElement,
  | 'currentTime'
  | 'duration'
  | 'ended'
  | 'paused'
  | 'muted'
  | 'playbackRate'
  | 'readyState'
  | 'seeking'
  | 'error'
  | 'play'
  | 'pause'
  | 'load'
  | 'addEventListener'
  | 'removeEventListener'
>;

/** 差得比这个多才开始追：不到半帧，看不出来。每次改速度，浏览器自己也会抖一下，所以不能一直改。 */
const START_SECONDS = 0.015;
/** 追到差这么少就停。 */
const STOP_SECONDS = 0.004;
/** 差得比这个多，调速度要很久才追得上，直接跳过去。 */
const JUMP_SECONDS = 0.2;
/** 想在多久之内追上。 */
const CATCH_UP_SECONDS = 0.25;
const RATE_RANGE = 0.25;
/** 有一个卡住了，等这么久还没好才让大家一起停下来等它，免得一抖就停。 */
const STALL_MS = 120;
/** 点了播放，等这么久还没读到的先不等，让别的先放；它读到了再加进来。 */
const PATIENCE_MS = 1000;
/** 一直没有读到，等这么久就当成读不到，让人重试。请求可能一直挂着，不会自己报错。 */
const GIVE_UP_MS = 30_000;
const HAVE_FUTURE_DATA = 3;

/** 落后时放快，超前时放慢。now 是现在的速度。返回 null 表示差得太多，要直接跳过去。 */
export function rateFor(drift: number, now: number): number | null {
  const size = Math.abs(drift);
  if (size > JUMP_SECONDS) return null;
  if (size < (now === 1 ? START_SECONDS : STOP_SECONDS)) return 1;
  const rate = 1 - drift / CATCH_UP_SECONDS;
  return Math.min(1 + RATE_RANGE, Math.max(1 - RATE_RANGE, rate));
}

export interface PlayerState {
  playing: boolean;
  /** 点了播放，但还没有准备好。 */
  waiting: boolean;
  loop: boolean;
  /** 放哪一个的声音。null 是都不放。 */
  sound: string | null;
  /** 最长的那个有多长，单位是秒。 */
  duration: number;
  /** 一个都没有放出来时的说明。 */
  problem: string;
  /** 没有读到的那几个。别的照样一起放，不等它们。loading 是还在读，一直没有好。 */
  broken: Readonly<Record<string, 'failed' | 'loading'>>;
}

type Frame = (callback: () => void) => number;

export class SyncPlayer {
  #videos = new Map<string, Playable>();
  #state: PlayerState = {
    playing: false,
    waiting: false,
    loop: false,
    sound: null,
    duration: 0,
    problem: '',
    broken: {},
  };
  /** 停着的时候以它为准。播放时以领头的那个视频为准。 */
  #time = 0;
  #frame = 0;
  /** 每次开始、停下或跳转都换一个，旧的等待就不再算数。 */
  #turn = 0;
  #stalledSince = 0;
  /** 刚读到、正在跟上的。跟上之前不让别的停下来等。 */
  #joining = new Set<string>();
  /** 还在读的，等到什么时候就不等了。 */
  #deadlines = new Map<string, ReturnType<typeof setTimeout>>();
  #changed = new Set<() => void>();
  #moved = new Set<(time: number) => void>();
  readonly #nextFrame: Frame;
  readonly #cancelFrame: (id: number) => void;

  constructor(
    nextFrame: Frame = (callback) => requestAnimationFrame(callback),
    cancelFrame: (id: number) => void = (id) => cancelAnimationFrame(id),
  ) {
    this.#nextFrame = nextFrame;
    this.#cancelFrame = cancelFrame;
  }

  get time() {
    return this.#time;
  }
  getState = () => this.#state;
  /** 播放、循环、声音之类变了。给 useSyncExternalStore 用。 */
  subscribe = (listener: () => void) => {
    this.#changed.add(listener);
    return () => {
      this.#changed.delete(listener);
    };
  };
  /** 时间变了，每一帧都会叫。只用来直接改画面，不要在里面更新整个页面。 */
  onTime = (listener: (time: number) => void) => {
    this.#moved.add(listener);
    listener(this.#time);
    return () => {
      this.#moved.delete(listener);
    };
  };

  /** 加进来一个视频，返回拿掉它的办法。正在播放时加进来的会自己跟上。 */
  attach(id: string, video: Playable) {
    this.#videos.set(id, video);
    video.muted = id !== this.#state.sound;
    const onReady = () => {
      this.#measure();
      if (!this.#state.playing) this.#place(video);
    };
    const onError = () => this.#break(id, video);
    // 重新读到了，能放了才加回来，不让别的停下来等它。
    const onRecovered = () => {
      if (this.#state.broken[id] === undefined || !isReady(video)) return;
      if (this.#state.playing) this.#joining.add(id);
      this.#mark(id, null);
      onReady();
    };
    video.addEventListener('loadedmetadata', onReady);
    video.addEventListener('canplay', onRecovered);
    video.addEventListener('seeked', onRecovered);
    video.addEventListener('error', onError);
    this.#mark(id, null);
    if (video.error) onError();
    else if (video.readyState > 0) onReady();
    return () => {
      video.removeEventListener('loadedmetadata', onReady);
      video.removeEventListener('canplay', onRecovered);
      video.removeEventListener('seeked', onRecovered);
      video.removeEventListener('error', onError);
      video.pause();
      if (this.#videos.get(id) === video) {
        this.#videos.delete(id);
        this.#mark(id, null);
      }
      if (this.#videos.size === 0) this.pause();
      this.#measure();
    };
  }

  videoOf = (id: string): Playable | undefined => this.#videos.get(id);

  /** 没有读到的那个再读一次。 */
  retry = (id: string) => {
    const video = this.#videos.get(id);
    if (!video) return;
    this.#mark(id, 'loading');
    video.load();
  };

  #mark(id: string, state: 'failed' | 'loading' | null) {
    if (this.#state.broken[id] === (state ?? undefined)) return;
    clearTimeout(this.#deadlines.get(id));
    this.#deadlines.delete(id);
    const video = this.#videos.get(id);
    if (state === 'loading' && video) {
      this.#deadlines.set(
        id,
        setTimeout(() => this.#break(id, video), GIVE_UP_MS),
      );
    }
    const { [id]: _, ...rest } = this.#state.broken;
    this.#set({ broken: state ? { ...rest, [id]: state } : rest });
  }

  #break(id: string, video: Playable) {
    if (this.#videos.get(id) !== video) return;
    video.pause();
    this.#mark(id, 'failed');
    this.#measure();
    if (this.#healthy().length === 0) this.pause();
  }

  /** 读到了的，一起放的就是它们。 */
  #healthy(): [string, Playable][] {
    return [...this.#videos].filter(([id]) => this.#state.broken[id] === undefined);
  }

  /** 换了镜头，从 time 开始，循环的选择留着。这时视频可能还没读到，读到之后会自己放过去。 */
  reset(time: number) {
    this.pause();
    this.#set({ problem: '' });
    this.#align(time);
  }

  toggle = () => (this.#state.playing || this.#state.waiting ? this.pause() : this.play());

  play = () => {
    if (this.#healthy().length === 0) return;
    const isAtEnd = this.#time >= this.#state.duration - 0.05;
    void this.#start(isAtEnd ? 0 : this.#time);
  };

  pause = () => {
    this.#turn += 1;
    this.#cancelFrame(this.#frame);
    for (const video of this.#videos.values()) video.pause();
    const wasPlaying = this.#state.playing;
    this.#set({ playing: false, waiting: false });
    // 停下来的先后也差一点，放到同一帧上。
    if (wasPlaying) this.#align(this.#time);
  };

  seek = (time: number) => {
    const target = Math.min(Math.max(0, time), this.#state.duration || 0);
    if (this.#state.playing || this.#state.waiting) void this.#start(target);
    else this.#align(target);
  };

  /** 前进或后退几帧，先停下来。 */
  step = (frames: number, frameRate: number) => {
    if (this.#state.playing || this.#state.waiting) this.pause();
    const now = Math.floor(this.#time * frameRate + 0.001);
    // 放在一帧的中间，不会因为一点误差落到旁边的一帧。最后一帧也不超过结尾。
    const last = Math.max(0, Math.ceil(this.#state.duration * frameRate) - 1);
    const next = Math.min(last, Math.max(0, now + frames));
    this.#align((next + 0.5) / frameRate);
  };

  setLoop = (loop: boolean) => this.#set({ loop });

  setSound = (sound: string | null) => {
    this.#set({ sound });
    for (const [id, video] of this.#videos) video.muted = id !== sound;
  };

  #set(changes: Partial<PlayerState>) {
    const next = { ...this.#state, ...changes };
    const isSame = (Object.keys(next) as (keyof PlayerState)[]).every(
      (key) => next[key] === this.#state[key],
    );
    if (isSame) return;
    this.#state = next;
    for (const listener of this.#changed) listener();
  }

  #move(time: number) {
    this.#time = time;
    for (const listener of this.#moved) listener(time);
  }

  #measure() {
    const lengths = this.#healthy().map(([, { duration }]) => duration || 0);
    const duration = Math.max(0, ...lengths);
    if (Number.isFinite(duration)) this.#set({ duration });
  }

  /** 一个视频放到现在的时间。短的停在它的最后一帧。 */
  #place(video: Playable, time = this.#time) {
    const target = Math.min(time, endOf(video));
    if (Math.abs(video.currentTime - target) > 0.00001) video.currentTime = target;
  }

  #align(time: number) {
    for (const [, video] of this.#healthy()) this.#place(video, time);
    this.#move(time);
  }

  /** 全部跳到同一处，都准备好了再一起开始。 */
  async #start(time: number) {
    this.#turn += 1;
    const turn = this.#turn;
    this.#cancelFrame(this.#frame);
    for (const video of this.#videos.values()) {
      video.pause();
      video.playbackRate = 1;
    }
    this.#set({ playing: false, waiting: true });
    this.#align(time);
    this.#joining.clear();
    const isStarted = await this.#gather(turn);
    if (turn !== this.#turn) return;
    if (!isStarted) {
      // 每一个都写明没有读到，给出“重试”：旧的请求还挂着，再点播放也没有用。
      for (const [id, video] of this.#healthy()) this.#break(id, video);
      return;
    }
    let isRefused = false;
    await Promise.all(
      this.#healthy()
        .filter(([, video]) => time < endOf(video))
        .map(([id, video]) =>
          video.play().catch((error: unknown) => {
            // 马上又点了暂停时，浏览器会中断播放，不算出错。
            if (turn !== this.#turn) return;
            // 正在重新读的，会自己加回来。
            if (error instanceof Error && error.name === 'AbortError') return;
            // 浏览器不让自动出声，和视频好不好没有关系。
            if (error instanceof Error && error.name === 'NotAllowedError') isRefused = true;
            else this.#break(id, video);
          }),
        ),
    );
    if (turn !== this.#turn) return;
    if (isRefused) {
      this.pause();
      this.#set({ problem: '浏览器没有让它开始放，请再点一次播放' });
      return;
    }
    this.#stalledSince = 0;
    this.#set({ playing: true, waiting: false, problem: '' });
    this.#tick(turn);
  }

  /** 等到能一起放。有的一直没有读到，就先放读到了的。返回有没有能放的。 */
  async #gather(turn: number): Promise<boolean> {
    const videos = this.#healthy();
    await Promise.all(videos.map(([, video]) => untilReady(video, PATIENCE_MS)));
    if (turn !== this.#turn) return false;
    if (!this.#healthy().some(([, video]) => isReady(video))) {
      // 一个都没有好，等到有一个好了为止。
      await Promise.race(this.#healthy().map(([, video]) => untilReady(video, GIVE_UP_MS)));
      if (turn !== this.#turn) return false;
    }
    const isAnyReady = this.#healthy().some(([, video]) => isReady(video));
    if (!isAnyReady) return false;
    for (const [id, video] of this.#healthy()) if (!isReady(video)) this.#mark(id, 'loading');
    this.#measure();
    return true;
  }

  /** 以谁为准：有声音的那个；它放完了就用还没放完的里面最长的。 */
  #leader(): Playable | undefined {
    const unfinished = this.#healthy().filter(([, video]) => !video.ended);
    // 还在跟上的不能作准，除非只剩它们。
    const settled = unfinished.filter(([id]) => !this.#joining.has(id));
    const active = settled.length > 0 ? settled : unfinished;
    const sounding = active.find(([id]) => id === this.#state.sound);
    if (sounding) return sounding[1];
    return active.map(([, video]) => video).sort((a, b) => b.duration - a.duration)[0];
  }

  #tick(turn: number) {
    if (turn !== this.#turn) return;
    const leader = this.#leader();
    if (!leader) return this.#finish();
    const { currentTime } = leader;
    this.#move(currentTime);
    const waiting: Playable[] = [];
    for (const [id, video] of this.#healthy()) {
      if (this.#joining.has(id)) {
        if (isReady(video) && !video.paused) this.#joining.delete(id);
      } else if (video.readyState < HAVE_FUTURE_DATA && currentTime < endOf(video) - 0.1) {
        waiting.push(video);
      }
      if (video === leader) {
        if (video.playbackRate !== 1) video.playbackRate = 1;
        continue;
      }
      if (video.ended || video.seeking) continue;
      if (video.paused) {
        // 播放途中加进来的。
        this.#place(video, currentTime);
        if (currentTime < endOf(video)) void video.play().catch(() => {});
        continue;
      }
      const rate = rateFor(video.currentTime - currentTime, video.playbackRate);
      if (rate === null) this.#place(video, currentTime);
      else if (
        rate !== video.playbackRate &&
        (rate === 1 || Math.abs(video.playbackRate - rate) > 0.03)
      ) {
        video.playbackRate = rate;
      }
    }
    if (waiting.length === 0) this.#stalledSince = 0;
    else if (this.#stalledSince === 0) this.#stalledSince = performance.now();
    else if (performance.now() - this.#stalledSince > STALL_MS) {
      // 有一个跟不上了，一起停下来等它，再一起接着放。
      void this.#start(currentTime);
      return;
    }
    this.#frame = this.#nextFrame(() => this.#tick(turn));
  }

  #finish() {
    if (this.#state.loop) {
      void this.#start(0);
      return;
    }
    this.#turn += 1;
    this.#set({ playing: false, waiting: false });
    this.#move(this.#state.duration);
  }
}

/** 停在结尾之前一点点。正好放到结尾时，有的浏览器什么都不显示。 */
const endOf = ({ duration }: Playable) =>
  Number.isFinite(duration) ? Math.max(0, duration - 0.02) : Number.POSITIVE_INFINITY;

/** 能马上放：不在跳转，后面的画面也读到了。快到结尾时没有后面的。 */
const isReady = (video: Playable) =>
  !video.seeking &&
  (video.readyState >= HAVE_FUTURE_DATA ||
    (video.readyState > 0 && video.currentTime >= endOf(video) - 0.1));

/** 等到能播放为止，最多等 limitMs。 */
function untilReady(video: Playable, limitMs: number): Promise<void> {
  if (isReady(video)) return Promise.resolve();
  return new Promise((resolve) => {
    const events = ['seeked', 'canplay', 'canplaythrough', 'error'] as const;
    const finish = () => {
      clearTimeout(timer);
      for (const event of events) video.removeEventListener(event, check);
      resolve();
    };
    const check = (event: Event) => {
      if (event.type === 'error' || isReady(video)) finish();
    };
    const timer = setTimeout(finish, limitMs);
    for (const event of events) video.addEventListener(event, check);
  });
}
