import { mediaUrl, type TimelineLine } from '@green-fruit/shared';

interface SoundEvents {
  /** 有一句下载好了，或者确定读不到。 */
  onLoaded: () => void;
  /** 哪个文件又收到了一点。 */
  onProgress: (mediaId: string) => void;
}

interface Sound {
  buffer: AudioBuffer | null;
  failed: boolean;
}

/**
 * 预演的配音。提前下载并解码附近几句，再按声卡的时钟排好开始的时间，所以和画面差多少只取决于画面。
 * 用不到的马上放掉，不会越积越多。
 */
export class Sounds {
  readonly #context: AudioContext;
  readonly #output: GainNode;
  readonly #events: SoundEvents;
  /** 按媒体文件的编号。 */
  readonly #loaded = new Map<string, Sound & { controller: AbortController }>();
  /** 已经排好的，按台词的编号。 */
  readonly #scheduled = new Map<string, AudioBufferSourceNode>();

  constructor(context: AudioContext, events: SoundEvents) {
    this.#context = context;
    this.#output = context.createGain();
    this.#output.connect(context.destination);
    this.#events = events;
  }

  setVolume(volume: number) {
    // 直接改会有“咔”的一声。
    this.#output.gain.setTargetAtTime(volume, this.#context.currentTime, 0.015);
  }

  /** 只留这几句，还没有的开始下载。 */
  keep(lines: readonly TimelineLine[]) {
    const wanted = new Set(lines.flatMap(({ speech }) => speech?.mediaId ?? []));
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

  /** 这几句都下载好了，或者确定读不到。 */
  isSettled(lines: readonly TimelineLine[]): boolean {
    return lines.every(({ speech }) => {
      const sound = speech && this.#loaded.get(speech.mediaId);
      return !speech || (sound && (sound.buffer !== null || sound.failed));
    });
  }

  hasFailed({ speech }: TimelineLine): boolean {
    return speech !== null && this.#loaded.get(speech.mediaId)?.failed === true;
  }

  /** 等得太久，这几句里还没下载好的当作读不到。别的可能还在慢慢收，不动。 */
  giveUp(lines: readonly TimelineLine[]) {
    for (const { speech } of lines) {
      const sound = speech && this.#loaded.get(speech.mediaId);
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
  schedule(
    lines: readonly TimelineLine[],
    nowMs: number,
    atContext: (episodeMs: number) => number,
  ) {
    for (const { lineId, speech, startMs, endMs } of lines) {
      const buffer = speech && this.#loaded.get(speech.mediaId)?.buffer;
      if (!buffer || this.#scheduled.has(lineId) || endMs <= nowMs) continue;
      const source = this.#context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.#output);
      const missedMs = Math.max(0, nowMs - startMs);
      source.start(
        Math.max(this.#context.currentTime, atContext(startMs + missedMs)),
        missedMs / 1000,
      );
      this.#scheduled.set(lineId, source);
    }
  }

  stop() {
    for (const source of this.#scheduled.values()) source.stop();
    this.#scheduled.clear();
  }
}
