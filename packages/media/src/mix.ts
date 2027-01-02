import { open } from 'node:fs/promises';
import { setImmediate as breathe } from 'node:timers/promises';
import {
  CUE_FADE_MS,
  type ExportCue,
  type ExportPlan,
  levelAt,
  planFrameRate,
  planFrames,
} from '@green-fruit/shared';
import { readSamples } from './audio-video.ts';

/*
 * 把配音、视频自己的声音和背景音乐混成一条。规则和预览里的 sounds.ts、music.ts 一样：什么时候开始、从哪里开始、
 * 切开的地方渐入渐出、音乐的音量照折线变。自己算，不写成一长串 FFmpeg 的滤镜：每个采样在哪里都清清楚楚，几百句
 * 台词也不怕。
 */

const RATE = 48_000;
const CHANNELS = 2;
/** 一次混这么长，所以再长的一集也不会占很多内存。 */
const CHUNK_SECONDS = 10;
/** 音乐的文件头，见 convertMusic。 */
const HEADER_BYTES = 44;

const samplesIn = (ms: number) => Math.round((ms * RATE) / 1000);

/** 有一段声音读不出来。 */
export class CueError extends Error {
  readonly cue: ExportCue;
  constructor(cue: ExportCue, cause: unknown) {
    super(`声音 ${cue.mediaId} 读不出来`, { cause });
    this.name = 'CueError';
    this.cue = cue;
  }
}

/** 背景音乐读不出来。 */
export class MusicError extends Error {}

/** 混好的声音写进 output：48000 赫兹、立体声、32 位浮点，没有文件头，长度和画面的帧数正好对上。 */
export async function mixSound(
  plan: Pick<ExportPlan, 'cues' | 'music' | 'durationMs' | 'frameRate'>,
  pathOf: (mediaId: string) => string,
  output: string,
  signal: AbortSignal,
): Promise<void> {
  const total = Math.round((planFrames(plan) * RATE) / planFrameRate(plan));
  const loaded = new Map<string, Float32Array>();
  const file = await open(output, 'w');
  try {
    for (let from = 0; from < total; from += CHUNK_SECONDS * RATE) {
      const chunk = new Float32Array(Math.min(total - from, CHUNK_SECONDS * RATE) * CHANNELS);
      const to = from + chunk.length / CHANNELS;
      const own = plan.cues.filter((cue) => {
        const start = samplesIn(cue.startMs);
        // 没有写多长的放到文件结尾，不知道有多长，所以已经读过的留着看。
        const samples = loaded.get(cue.mediaId);
        const length = cue.lengthMs === null ? samples && samples.length / CHANNELS : null;
        const end = length ? start + length : samplesIn(cue.endMs) + RATE;
        return start < to && end > from;
      });
      for (const id of loaded.keys()) {
        if (!own.some(({ mediaId }) => mediaId === id)) loaded.delete(id);
      }
      for (const cue of own) {
        const read = () =>
          readSamples(pathOf(cue.mediaId), RATE, { signal, channels: CHANNELS }).catch((error) => {
            throw signal.aborted ? signal.reason : new CueError(cue, error);
          });
        const samples = loaded.get(cue.mediaId) ?? (await read());
        loaded.set(cue.mediaId, samples);
        addCue(chunk, from, cue, samples);
        await breathe();
      }
      if (plan.music) {
        await addMusic(chunk, from, plan.music, pathOf(plan.music.mediaId)).catch((error) => {
          throw new MusicError('背景音乐读不出来', { cause: error });
        });
      }
      signal.throwIfAborted();
      await file.write(new Uint8Array(chunk.buffer));
    }
  } finally {
    await file.close();
  }
}

/** from 是 chunk 的开头，在整集里是第几个采样。 */
function addCue(chunk: Float32Array, from: number, cue: ExportCue, samples: Float32Array) {
  const start = samplesIn(cue.startMs);
  const offset = samplesIn(cue.offsetMs);
  const available = samples.length / CHANNELS - offset;
  const length = cue.lengthMs === null ? available : Math.min(available, samplesIn(cue.lengthMs));
  const { levels } = cue;
  const level = levels ? 1 : (cue.level ?? 1);
  // 照折线的，两头的渐变也写在折线里。
  const fade = cue.isCut && !levels ? Math.min(samplesIn(CUE_FADE_MS), length / 2) : 0;
  const first = Math.max(0, from - start);
  const last = Math.min(length, from + chunk.length / CHANNELS - start);
  let own = 1;
  let step = 0;
  for (let index = first; index < last; index += 1) {
    if (levels && (index === first || (index - first) % LEVEL_STEP === 0)) {
      const msAt = (at: number) => ((start + at) * 1000) / RATE;
      own = levelAt(levels, msAt(index));
      step = (levelAt(levels, msAt(index + LEVEL_STEP)) - own) / LEVEL_STEP;
    } else own += step;
    const edge = fade > 0 ? Math.min(1, index / fade, (length - index) / fade) : 1;
    for (let channel = 0; channel < CHANNELS; channel += 1) {
      const at = (start + index - from) * CHANNELS + channel;
      const value = samples[(offset + index) * CHANNELS + channel] ?? 0;
      chunk[at] = (chunk[at] ?? 0) + value * edge * level * own;
    }
  }
}

/** 音量每隔这么多采样算一次，中间直线变化。折线本来就是直的，所以没有误差。 */
const LEVEL_STEP = 48;

async function addMusic(
  chunk: Float32Array,
  from: number,
  { fromMs, startMs, endMs, levels }: NonNullable<ExportPlan['music']>,
  path: string,
) {
  const start = samplesIn(startMs);
  const first = Math.max(from, start);
  const last = Math.min(samplesIn(endMs), from + chunk.length / CHANNELS);
  if (last <= first) return;
  const frameBytes = CHANNELS * 2;
  const wanted = (last - first) * frameBytes;
  const file = await open(path, 'r');
  try {
    const position = HEADER_BYTES + (samplesIn(fromMs) + first - start) * frameBytes;
    const { buffer, bytesRead } = await file.read(Buffer.alloc(wanted), 0, wanted, position);
    const frames = Math.floor(bytesRead / frameBytes);
    for (let block = 0; block < frames; block += LEVEL_STEP) {
      const msAt = (index: number) => ((first + index) * 1000) / RATE;
      const [before, after] = [
        levelAt(levels, msAt(block)),
        levelAt(levels, msAt(block + LEVEL_STEP)),
      ];
      const end = Math.min(frames, block + LEVEL_STEP);
      for (let index = block; index < end; index += 1) {
        const level = before + ((after - before) * (index - block)) / LEVEL_STEP;
        for (let channel = 0; channel < CHANNELS; channel += 1) {
          const value = buffer.readInt16LE((index * CHANNELS + channel) * 2) / 32_768;
          const at = (first - from + index) * CHANNELS + channel;
          chunk[at] = (chunk[at] ?? 0) + value * level;
        }
      }
    }
  } finally {
    await file.close();
  }
}
