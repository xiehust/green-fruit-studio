import { type FinalMusic, levelAt, mediaUrl } from '@green-fruit/shared';
import { startAt } from './sounds.ts';

/** 一次下载这么长。整段放进内存的话，10 分钟的音乐要 200 多 MB。 */
const CHUNK_MS = 5000;
/** 提前准备好几截，包括正在放的。 */
const AHEAD = 3;
/** 音乐都存成这样：48000 赫兹，立体声，16 位，前面有 44 个字节的文件头，见 convertMusic。 */
const RATE = 48_000;
const CHANNELS = 2;
const FRAME_BYTES = CHANNELS * 2;
const HEADER_BYTES = 44;
const CHUNK_FRAMES = (CHUNK_MS / 1000) * RATE;
/** 正放着时改了音量，用这么久换过去，不会“咔”一声。 */
const CHANGE_S = 0.05;

interface Chunk {
  buffer: AudioBuffer | null;
  failed: boolean;
  controller: AbortController;
}

/**
 * 预览里的背景音乐：一截一截地下载，按声卡的时钟首尾相接。音量照计划里的折线变，和导出时一样。
 * 时间都从整集的开头算起。
 */
export class MusicTrack {
  readonly #context: AudioContext;
  readonly #gain: GainNode;
  readonly #onLoaded: () => void;
  #music: FinalMusic | null = null;
  /** 按第几截，从音乐自己的开头数起。 */
  readonly #chunks = new Map<number, Chunk>();
  readonly #scheduled = new Map<number, AudioBufferSourceNode>();
  /** 音量的折线排好了。 */
  #isShaped = false;

  constructor(context: AudioContext, output: AudioNode, onLoaded: () => void) {
    this.#context = context;
    this.#gain = context.createGain();
    this.#gain.connect(output);
    this.#onLoaded = onLoaded;
  }

  /** 换音乐，或者只是改了音量。只改音量时，正在放的不停。 */
  set(music: FinalMusic | null) {
    const before = this.#music;
    const isSame =
      before?.mediaId === music?.mediaId &&
      before?.fromMs === music?.fromMs &&
      before?.startMs === music?.startMs;
    this.#music = music;
    this.#isShaped = false;
    if (isSame && before?.endMs === music?.endMs) return;
    this.stop();
    if (before?.mediaId !== music?.mediaId) this.#drop(() => true);
  }

  #drop(isUnwanted: (index: number, chunk: Chunk) => boolean) {
    for (const [index, chunk] of this.#chunks) {
      if (!isUnwanted(index, chunk)) continue;
      chunk.controller.abort();
      this.#chunks.delete(index);
    }
  }

  /** 从 atMs 起要用哪几截。 */
  #wanted(atMs: number): number[] {
    const music = this.#music;
    if (!music || atMs >= music.endMs) return [];
    // 还没有轮到时，先把开头的准备好。
    const playedMs = Math.max(0, atMs - music.startMs);
    const first = Math.floor((music.fromMs + playedMs) / CHUNK_MS);
    const last = Math.ceil((music.fromMs + music.endMs - music.startMs) / CHUNK_MS) - 1;
    return Array.from({ length: AHEAD }, (_, index) => first + index).filter((one) => one <= last);
  }

  /** 只留接下来的几截，还没有的开始下载。 */
  keep(atMs: number) {
    const wanted = this.#wanted(atMs);
    this.#drop((index) => !wanted.includes(index));
    for (const index of wanted) if (!this.#chunks.has(index)) void this.#load(index);
  }

  async #load(index: number) {
    const { mediaId } = this.#music as FinalMusic;
    const chunk: Chunk = { buffer: null, failed: false, controller: new AbortController() };
    this.#chunks.set(index, chunk);
    const from = HEADER_BYTES + index * CHUNK_FRAMES * FRAME_BYTES;
    try {
      const response = await fetch(mediaUrl(mediaId), {
        headers: { range: `bytes=${from}-${from + CHUNK_FRAMES * FRAME_BYTES - 1}` },
        signal: chunk.controller.signal,
      });
      if (response.status !== 206) throw new Error(`读取音乐：${response.status}`);
      const samples = new DataView(await response.arrayBuffer());
      const frames = Math.floor(samples.byteLength / FRAME_BYTES);
      const buffer = this.#context.createBuffer(CHANNELS, Math.max(1, frames), RATE);
      for (let channel = 0; channel < CHANNELS; channel += 1) {
        const own = buffer.getChannelData(channel);
        for (let frame = 0; frame < frames; frame += 1) {
          own[frame] = samples.getInt16(frame * FRAME_BYTES + channel * 2, true) / 32_768;
        }
      }
      chunk.buffer = buffer;
    } catch {
      chunk.failed = true;
    }
    if (this.#chunks.get(index) === chunk) this.#onLoaded();
  }

  /** 能从这里开始放：这一截下载好了，或者确定读不到。没有音乐时也算。 */
  isSettled(atMs: number): boolean {
    const [first] = this.#wanted(atMs);
    const chunk = first === undefined ? undefined : this.#chunks.get(first);
    return first === undefined || (chunk !== undefined && (chunk.buffer !== null || chunk.failed));
  }

  get hasFailed(): boolean {
    return [...this.#chunks.values()].some(({ failed }) => failed);
  }

  /** 等得太久，不再等。 */
  giveUp() {
    for (const { buffer, controller } of this.#chunks.values()) if (!buffer) controller.abort();
  }

  forgetFailed() {
    this.#drop((_, { failed }) => failed);
  }

  /** 排好还没有排的。nowMs 是现在放到哪里，atContext 把整集里的时间换成声卡的时间。 */
  schedule(nowMs: number, atContext: (episodeMs: number) => number) {
    const music = this.#music;
    if (!music) return;
    this.keep(nowMs);
    if (!this.#isShaped) this.#shape(music, nowMs, atContext);
    for (const [index, { buffer }] of this.#chunks) {
      if (!buffer || this.#scheduled.has(index)) continue;
      const startMs = music.startMs + index * CHUNK_MS - music.fromMs;
      const fromMs = Math.max(nowMs, startMs, music.startMs);
      const lengthMs = Math.min(startMs + buffer.duration * 1000, music.endMs) - fromMs;
      const { at, lateMs } = startAt(this.#context, atContext(fromMs));
      if (lengthMs <= lateMs) continue;
      const source = this.#context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.#gain);
      source.start(at, (fromMs - startMs + lateMs) / 1000, (lengthMs - lateMs) / 1000);
      this.#scheduled.set(index, source);
    }
  }

  #shape({ levels }: FinalMusic, nowMs: number, atContext: (episodeMs: number) => number) {
    this.#isShaped = true;
    const { gain } = this.#gain;
    const now = this.#context.currentTime;
    const isPlaying = this.#scheduled.size > 0;
    gain.cancelScheduledValues(0);
    // 正放着时改了音量，从现在的慢慢换过去。
    gain.setValueAtTime(isPlaying ? gain.value : levelAt(levels, nowMs), now);
    const settledMs = nowMs + CHANGE_S * 1000;
    if (isPlaying) gain.linearRampToValueAtTime(levelAt(levels, settledMs), now + CHANGE_S);
    for (const { atMs, level } of levels) {
      if (atMs > settledMs) gain.linearRampToValueAtTime(level, atContext(atMs));
    }
  }

  stop() {
    for (const source of this.#scheduled.values()) source.stop();
    this.#scheduled.clear();
    this.#isShaped = false;
  }
}
