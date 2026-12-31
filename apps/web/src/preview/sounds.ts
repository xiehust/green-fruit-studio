import { CUE_FADE_MS, type Cue, type LevelPoint, levelAt, mediaUrl } from '@green-fruit/shared';

interface SoundEvents {
  /** 有一段下载好了，或者确定读不到。 */
  onLoaded: () => void;
  /** 哪个文件又收到了一点。 */
  onProgress: (mediaId: string) => void;
}

interface Sound {
  buffer: AudioBuffer | null;
  failed: boolean;
}

const FADE_S = CUE_FADE_MS / 1000;

/** 算好时间再到真的排上，页面自己最多用这么久。 */
const BUSY_S = 0.01;

/**
 * 该在 due 开始的声音，最早什么时候能开始，晚了多少。晚的那一段要跳过去，不然从头到尾都和别的差这么多。
 *
 * 不能马上就开始：声卡一次取走一截声音（baseLatency），正好在算好之后、排上之前取的话，算的时间就已经过去了，它会从那里
 * 照样放，整段晚一截。所以总是排在下一截的后面。代价是按下播放、移动位置时，开头多跳过约二十毫秒。
 */
export function startAt({ currentTime, baseLatency }: AudioContext, due: number) {
  const at = Math.max(currentTime + (baseLatency || BUSY_S) + BUSY_S, due);
  return { at, lateMs: (at - due) * 1000 };
}

/**
 * 预演的声音：配音，和视频自己的声音。提前下载并解码附近几段，再按声卡的时钟排好开始的时间，所以和画面差多少只取决于画面。
 * 用不到的马上放掉，不会越积越多。
 */
export class Sounds {
  readonly #context: AudioContext;
  readonly #output: GainNode;
  readonly #events: SoundEvents;
  /** 按媒体文件的编号。 */
  readonly #loaded = new Map<string, Sound & { controller: AbortController }>();
  /** 已经排好的，按 Cue 的 key。 */
  readonly #scheduled = new Map<string, AudioBufferSourceNode>();

  constructor(context: AudioContext, events: SoundEvents) {
    this.#context = context;
    this.#output = context.createGain();
    this.#output.connect(context.destination);
    this.#events = events;
  }

  /** 背景音乐也从这里出去，音量一起变。 */
  get output(): AudioNode {
    return this.#output;
  }

  setVolume(volume: number) {
    // 直接改会有“咔”的一声。
    this.#output.gain.setTargetAtTime(volume, this.#context.currentTime, 0.015);
  }

  /** 只留这几段，还没有的开始下载。 */
  keep(cues: readonly Cue[]) {
    const wanted = new Set(cues.map(({ mediaId }) => mediaId));
    for (const [id, { controller }] of this.#loaded) {
      if (wanted.has(id)) continue;
      controller.abort();
      this.#loaded.delete(id);
    }
    for (const id of wanted) if (!this.#loaded.has(id)) void this.#load(id);
  }

  async #load(mediaId: string) {
    const controller = new AbortController();
    const sound: Sound & { controller: AbortController } = {
      buffer: null,
      failed: false,
      controller,
    };
    this.#loaded.set(mediaId, sound);
    try {
      const response = await fetch(mediaUrl(mediaId), { signal: controller.signal });
      if (!response.ok) throw new Error(`读取配音：${response.status}`);
      sound.buffer = await this.#context.decodeAudioData(await this.#receive(response, mediaId));
    } catch {
      sound.failed = true;
    }
    if (this.#loaded.get(mediaId) === sound) this.#events.onLoaded();
  }

  /** 一段一段地收，每收到一段说一声，网络慢时才知道还有没有进展。 */
  async #receive(response: Response, mediaId: string): Promise<ArrayBuffer> {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    const reader = response.body?.getReader();
    for (let read = await reader?.read(); read && !read.done; read = await reader?.read()) {
      parts.push(read.value);
      this.#events.onProgress(mediaId);
    }
    return new Blob(parts).arrayBuffer();
  }

  /** 这几段都下载好了，或者确定读不到。 */
  isSettled(cues: readonly Cue[]): boolean {
    return cues.every(({ mediaId }) => {
      const sound = this.#loaded.get(mediaId);
      return sound && (sound.buffer !== null || sound.failed);
    });
  }

  hasFailed({ mediaId }: Cue): boolean {
    return this.#loaded.get(mediaId)?.failed === true;
  }

  /** 等得太久，这几段里还没下载好的当作读不到。别的可能还在慢慢收，不动。 */
  giveUp(cues: readonly Cue[]) {
    for (const { mediaId } of cues) {
      const sound = this.#loaded.get(mediaId);
      if (sound && !sound.buffer) sound.controller.abort();
    }
  }

  /** 忘掉没有读到的，下次再下载。 */
  forgetFailed() {
    for (const [id, { failed }] of this.#loaded) if (failed) this.#loaded.delete(id);
  }

  /**
   * 排好还没有排的。nowMs 是现在放到哪里，atContext 把整集里的时间换成声卡的时间。已经过了开头的，
   * 从中间接着放，仍然对得上。
   */
  schedule(cues: readonly Cue[], nowMs: number, atContext: (episodeMs: number) => number) {
    for (const cue of cues) {
      const { key, mediaId, startMs, endMs, offsetMs, lengthMs, isCut, level = 1, levels } = cue;
      const buffer = this.#loaded.get(mediaId)?.buffer;
      if (!buffer || this.#scheduled.has(key) || endMs <= nowMs) continue;
      const fromMs = Math.max(nowMs, startMs);
      const { at, lateMs } = startAt(this.#context, atContext(fromMs));
      const missedMs = fromMs - startMs + lateMs;
      if (lengthMs !== null && lengthMs <= missedMs) continue;
      const source = this.#context.createBufferSource();
      source.buffer = buffer;
      const offsetS = (offsetMs + missedMs) / 1000;
      if (lengthMs === null) {
        source.connect(this.#output);
        source.start(at, offsetS);
      } else {
        const lengthS = (lengthMs - missedMs) / 1000;
        source.connect(
          levels
            ? this.#shape(at, lengthS, startMs + missedMs, levels)
            : isCut
              ? this.#fade(at, lengthS, level)
              : this.#output,
        );
        source.start(at, offsetS, lengthS);
      }
      this.#scheduled.set(key, source);
    }
  }

  /** 从 at 开始、放 lengthS 秒的声音，经过它两头就是渐入渐出的，最响是 level。 */
  #fade(at: number, lengthS: number, level: number): GainNode {
    const node = this.#context.createGain();
    const end = at + lengthS;
    node.gain.setValueAtTime(0, at);
    node.gain.linearRampToValueAtTime(level, at + Math.min(FADE_S, lengthS / 2));
    node.gain.setValueAtTime(level, Math.max(at + lengthS / 2, end - FADE_S));
    node.gain.linearRampToValueAtTime(0, end);
    node.connect(this.#output);
    return node;
  }

  /** 从 at 开始、放 lengthS 秒的声音，音量照折线走。fromMs 是 at 那一刻放到整集的哪里。 */
  #shape(at: number, lengthS: number, fromMs: number, levels: readonly LevelPoint[]): GainNode {
    const node = this.#context.createGain();
    const { gain } = node;
    const end = at + lengthS;
    // 从中间接着放时，也先从没有声音渐强，不会“咔”一声。
    gain.setValueAtTime(0, at);
    gain.linearRampToValueAtTime(levelAt(levels, fromMs + CUE_FADE_MS), at + FADE_S);
    for (const point of levels) {
      const time = at + (point.atMs - fromMs) / 1000;
      if (time > at + FADE_S && time < end) gain.linearRampToValueAtTime(point.level, time);
    }
    gain.linearRampToValueAtTime(levelAt(levels, fromMs + lengthS * 1000), end);
    node.connect(this.#output);
    return node;
  }

  stop() {
    for (const source of this.#scheduled.values()) source.stop();
    this.#scheduled.clear();
  }
}
