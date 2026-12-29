import { CHANGES_BEAT_MS, type Change, type ChangesMessage } from '@green-fruit/shared';

/**
 * 数据变了，服务马上告诉打开着的页面（/api/changes）。这里只管连接，不依赖 React；页面用 useKeepFresh。
 *
 * 浏览器到同一个地址最多同时开 6 个连接，一直开着的这种会把它占满，别的请求就都发不出去。所以：
 * - 看不见的标签页断开，回来时照常重新读一次。
 * - 几个窗口并排都看得见时，只有拿到锁的那一个连着服务，收到的用 BroadcastChannel 转给别的。
 */

/** 变了一处。at 是什么时候变的，和 performance.now() 比：在那之后才开始读的，读到的已经是新的。 */
export interface LiveChange {
  /** 为 null 时，at 之前可能漏了什么，手上的都要重新读。 */
  change: Change | null;
  at: number;
}
export interface LiveListener {
  onChange: (change: LiveChange) => void;
  /** 断开之后又连上了。 */
  onLive: () => void;
}

const LOCK = 'green-fruit-changes';
/** 这么久什么都没有收到，就当成断了。 */
const SILENT_MS = CHANGES_BEAT_MS * 2.5;
const LOOK_EVERY_MS = 5000;
const FIRST_RETRY_MS = 1000;
const LAST_RETRY_MS = 30_000;
/** 最近变过的留着：页面读到内容、开始听之前变的，还能补上。 */
const KEEP_AT_MOST = 1000;
/** 服务不让连，多半是登录失效了，慢慢再试。 */
const REFUSED_RETRY_MS = 60_000;

/** 窗口之间说的话。 */
type Told =
  | { kind: 'message'; message: Exclude<ChangesMessage, { type: 'live' }> }
  /** 连着，而且最近 coversMs 里变了什么都说过。 */
  | { kind: 'live'; missed: boolean; coversMs: number }
  /** 刚看得见，问问现在连着没有。 */
  | { kind: 'hello' }
  /** 连着的那个断了，或者不看了。 */
  | { kind: 'off' };

class Live {
  readonly #listeners = new Set<LiveListener>();
  readonly #watchers = new Set<() => void>();
  #isLive = false;
  #recent: LiveChange[] = [];
  /** 到这时为止变了什么都知道，或者手上的内容是这之后读的。 */
  #knownAt = performance.now();
  #heardAt = performance.now();
  #channel: BroadcastChannel | null = null;
  #source: EventSource | null = null;
  #isLeader = false;
  /** 自己连着服务时，从什么时候起变了什么都知道。 */
  #coversFrom = 0;
  /** 不再看了，放开锁。 */
  #leave: AbortController | null = null;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #failures = 0;

  readonly isLive = () => this.#isLive;
  readonly watch = (watcher: () => void) => {
    this.#watchers.add(watcher);
    return () => {
      this.#watchers.delete(watcher);
    };
  };
  /** from：手上的内容是什么时候开始读的，那之后变过的马上补说。 */
  readonly listen = (listener: LiveListener, from: number) => {
    this.#listeners.add(listener);
    for (const one of this.#recent) if (one.at >= from) listener.onChange(one);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** 登录之后开始，返回怎么停下。 */
  readonly start = () => {
    const stop = new AbortController();
    const { signal } = stop;
    // 页面的内容在这之后才开始读。
    this.#knownAt = performance.now();
    this.#channel = new BroadcastChannel(LOCK);
    this.#channel.addEventListener('message', ({ data }: MessageEvent<Told>) => this.#onTold(data));
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return this.#rest();
      // 看不见的时候不听，但回来时页面自己会全部重新读一次，所以从现在算起。
      if (!this.#leave) this.#knownAt = performance.now();
      this.#join();
    };
    document.addEventListener('visibilitychange', onReturn, { signal });
    // 重新登录之后回到这里、网络恢复时，不用等到下一次再试。
    for (const event of ['focus', 'online'] as const) {
      window.addEventListener(event, () => this.#retrySoon(), { signal });
    }
    window.addEventListener('pagehide', () => this.#rest(), { signal });
    window.addEventListener('pageshow', onReturn, { signal });
    const timer = setInterval(() => this.#look(), LOOK_EVERY_MS);
    onReturn();
    return () => {
      stop.abort();
      clearInterval(timer);
      this.#rest();
      this.#channel?.close();
      this.#channel = null;
    };
  };

  #join() {
    if (this.#leave) return;
    const leave = new AbortController();
    this.#leave = leave;
    this.#heardAt = performance.now();
    this.#tell({ kind: 'hello' });
    const lead = () => {
      if (leave.signal.aborted) return;
      this.#isLeader = true;
      this.#connect();
      return new Promise<void>((resolve) =>
        leave.signal.addEventListener('abort', () => resolve()),
      );
    };
    // 只有本机和 https 的地址才有锁，studio 也只用这两种。万一没有，就各连各的。
    if (!navigator.locks) return void lead();
    navigator.locks.request(LOCK, { signal: leave.signal }, lead).catch(() => {
      // 还在排队时就不看了。
    });
  }

  /** 看不见了，或者退出登录了。 */
  #rest() {
    if (!this.#leave) return;
    if (this.#isLeader) this.#tell({ kind: 'off' });
    this.#isLeader = false;
    this.#disconnect();
    this.#leave.abort();
    this.#leave = null;
    this.#setLive(false);
  }

  #connect() {
    this.#disconnect();
    this.#coversFrom = this.#knownAt;
    const ago = Math.ceil(performance.now() - this.#knownAt);
    const source = new EventSource(`/api/changes?ago=${ago}`);
    this.#source = source;
    source.addEventListener('message', ({ data }: MessageEvent<string>) => {
      const message = JSON.parse(data) as ChangesMessage;
      this.#failures = 0;
      if (message.type === 'live') {
        this.#onLive(message.missed);
        this.#tellLive(message.missed);
      } else {
        this.#onMessage(message);
        this.#tell({ kind: 'message', message });
      }
    });
    source.addEventListener('error', () => {
      // 浏览器会一直自己重连，而且写的还是原来的 ago，所以关掉，由这里重连。
      const isRefused = source.readyState === EventSource.CLOSED;
      this.#disconnect();
      this.#setLive(false);
      this.#tell({ kind: 'off' });
      const wait = Math.min(FIRST_RETRY_MS * 2 ** this.#failures, LAST_RETRY_MS);
      this.#failures += 1;
      this.#retry = setTimeout(() => this.#connect(), isRefused ? REFUSED_RETRY_MS : wait);
    });
  }
  #disconnect() {
    clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#source?.close();
    this.#source = null;
  }
  #retrySoon() {
    if (this.#isLeader && !this.#source) this.#connect();
  }

  #onTold(told: Told) {
    if (!this.#leave) return;
    if (told.kind === 'hello') {
      if (this.#isLeader && this.#isLive) this.#tellLive(false);
    } else if (this.#isLeader) return;
    else if (told.kind === 'off') this.#setLive(false);
    else if (told.kind === 'message') this.#onMessage(told.message);
    else {
      // 连着的那个窗口是照它自己的内容补的，这里的可能更旧。
      const isOlder = performance.now() - this.#knownAt > told.coversMs;
      this.#onLive(told.missed || (!this.#isLive && isOlder));
    }
  }
  #tellLive(missed: boolean) {
    this.#tell({ kind: 'live', missed, coversMs: performance.now() - this.#coversFrom });
  }

  #onLive(missed: boolean) {
    this.#heardAt = performance.now();
    this.#knownAt = this.#heardAt;
    const wasLive = this.#isLive;
    this.#setLive(true);
    if (missed) this.#note({ change: null, at: this.#heardAt });
    if (!wasLive) for (const listener of this.#listeners) listener.onLive();
  }
  #note(one: LiveChange) {
    this.#recent.push(one);
    if (this.#recent.length > KEEP_AT_MOST) {
      const gone = this.#recent.splice(0, KEEP_AT_MOST / 2);
      this.#recent.unshift({ change: null, at: gone.at(-1)?.at ?? 0 });
    }
    for (const listener of this.#listeners) listener.onChange(one);
  }
  #onMessage(message: Exclude<ChangesMessage, { type: 'live' }>) {
    const now = performance.now();
    this.#heardAt = now;
    if (message.type === 'lost') return this.#setLive(false);
    if (message.type === 'changes') {
      for (const { agoMs, ...change } of message.changes) this.#note({ change, at: now - agoMs });
    }
    if (this.#isLive) this.#knownAt = now;
  }

  #look() {
    if (!this.#leave || performance.now() - this.#heardAt < SILENT_MS) return;
    // 例如电脑睡过一觉，连接早就不通了。
    this.#setLive(false);
    if (!this.#isLeader || !this.#source) return;
    this.#heardAt = performance.now();
    this.#connect();
  }

  #setLive(isLive: boolean) {
    if (this.#isLive === isLive) return;
    this.#isLive = isLive;
    for (const watcher of this.#watchers) watcher();
  }
  #tell(told: Told) {
    this.#channel?.postMessage(told);
  }
}

export const live = new Live();
