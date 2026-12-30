import { setImmediate as breathe } from 'node:timers/promises';
import { readSamples } from './audio-video.ts';

/*
 * 在视频的声音里找每一段录音实际放在哪里。
 *
 * 模型说是原样留下录音，其实会整体推迟，句子中间的停顿也会变长变短，所以不能拿整段去对，要切成小块，一块一块地
 * 找。每一块可能在好几处都像，再从头到尾挑一条最顺的：先后不能乱，位置尽量不跳。
 *
 * 比的是波形，不是听起来像不像：同一句话由别人、或者由模型重新念一遍，波形对不上，正好是要分出来的。
 */

/** 说话的声音主要在 2000 赫兹以下，用这么多就够，算得也快。 */
const RATE = 4000;
const BLOCK = 0.3 * RATE;
const HOP = 0.1 * RATE;
/** 量声音大小时，一格 10 毫秒。 */
const FRAME = 0.01 * RATE;
/** 比最响的地方轻这么多倍，就当作停顿，里面没有能对的。 */
const QUIET = 0.1;
/** 比最响的地方轻这么多倍，才算还没有开口，或者已经说完。 */
const SILENT = 0.05;
/** 每一块留几个最像的位置来挑，两个位置至少隔 3 毫秒。 */
const PLACES = 8;
const APART = 0.003 * RATE;
/** 位置和前一块对得上时，允许差这么多。 */
const STEADY = 0.004 * RATE;
/** 位置跳了一下要扣多少分：同一句里扣得多，换到下一句时扣得少。跳得越远扣得越多。 */
const JUMP = { within: 0.15, between: 0.03 };
const JUMP_PER_SECOND = 0.1;
/** 一块像到这个程度，才用它来定开口和说完的时间。 */
const SURE = 0.6;

export interface VoicePlace {
  /** 在视频里实际几时开口、几时说完，不算录音前后的空白。 */
  startMs: number;
  endMs: number;
  /** 有多像，0 到 1。原样留下的在 0.9 上下，重新念的在 0.5 以下。 */
  alike: number;
}

/** 依次找每一段录音。clips 按说话的先后。 */
export async function findVoices(
  sound: string,
  clips: readonly string[],
  signal?: AbortSignal,
): Promise<VoicePlace[]> {
  const read = (path: string) => readSamples(path, RATE, { signal, cleans: true });
  const heard = await read(sound);
  const spoken: Float32Array[] = [];
  for (const path of clips) spoken.push(await read(path));
  return locate(heard, spoken, signal);
}

interface Block {
  clip: number;
  /** 从录音的哪里开始。 */
  from: number;
  /** 有多响，算总分时响的多算。 */
  weight: number;
  places: Place[];
}
interface Place {
  at: number;
  score: number;
}

/** 和 findVoices 一样，用已经读出来的采样，每秒 4000 个。 */
export async function locate(
  heard: Float32Array,
  clips: readonly Float32Array[],
  signal?: AbortSignal,
): Promise<VoicePlace[]> {
  const search = createSearch(heard);
  const blocks: Block[] = [];
  for (const [clip, samples] of clips.entries()) {
    for (const { from, weight } of cut(samples)) {
      signal?.throwIfAborted();
      const places = search(samples.subarray(from, from + BLOCK));
      blocks.push({ clip, from, weight, places });
      // 后台只有一个线程，算的时候也要让别的任务接着走。
      await breathe();
    }
  }
  const path = pickPath(blocks);
  return clips.map((samples, clip) => {
    const own = blocks.flatMap((block, index) => {
      const place = path[index];
      return block.clip === clip && place ? [{ ...block, ...place }] : [];
    });
    const total = own.reduce((sum, { weight }) => sum + weight, 0);
    const alike = total > 0 ? own.reduce((sum, one) => sum + one.score * one.weight, 0) / total : 0;
    const sure = own.filter(({ score }) => score >= SURE);
    const [first, last] = [sure[0] ?? own[0], sure.at(-1) ?? own.at(-1)];
    const { from, to } = edgesOf(samples);
    const ms = (at: number) => Math.round((Math.min(heard.length, Math.max(0, at)) / RATE) * 1000);
    return {
      startMs: ms(from + (first ? first.at - first.from : 0)),
      endMs: ms(to + (last ? last.at - last.from : 0)),
      alike: Math.round(Math.max(0, alike) * 100) / 100,
    };
  });
}

const loudness = (samples: Float32Array, from: number, length: number) => {
  let sum = 0;
  const end = Math.min(samples.length, from + length);
  for (let index = from; index < end; index += 1) sum += (samples[index] ?? 0) ** 2;
  return Math.sqrt(sum / length);
};

/** 切成互相重叠的小块，停顿的地方不要。 */
function cut(samples: Float32Array): { from: number; weight: number }[] {
  const blocks: { from: number; weight: number }[] = [];
  const last = Math.max(0, samples.length - BLOCK);
  for (let from = 0; from < last + HOP; from += HOP) {
    const start = Math.min(from, last);
    blocks.push({ from: start, weight: loudness(samples, start, BLOCK) });
  }
  const peak = Math.max(...blocks.map(({ weight }) => weight));
  return blocks.filter(({ weight }) => weight > 0 && weight >= peak * QUIET);
}

/** 从哪里开口，到哪里说完。 */
function edgesOf(samples: Float32Array): { from: number; to: number } {
  const frames = Array.from({ length: Math.ceil(samples.length / FRAME) }, (_, index) =>
    loudness(samples, index * FRAME, FRAME),
  );
  const limit = Math.max(...frames, 0) * SILENT;
  const first = frames.findIndex((one) => one > limit);
  const last = frames.findLastIndex((one) => one > limit);
  return first === -1
    ? { from: 0, to: samples.length }
    : { from: first * FRAME, to: Math.min(samples.length, (last + 1) * FRAME) };
}

/** 从每一块的几个位置里各挑一个，连起来总分最高。 */
function pickPath(blocks: readonly Block[]): Place[] {
  let best: number[] = [];
  const cameFrom: number[][] = [];
  for (const [index, block] of blocks.entries()) {
    const before = blocks[index - 1];
    const now: number[] = [];
    const from: number[] = [];
    for (const place of block.places) {
      let [top, chosen] = before ? [Number.NEGATIVE_INFINITY, 0] : [0, -1];
      for (const [other, previous] of (before?.places ?? []).entries()) {
        const score = (best[other] ?? 0) - costOf(before as Block, previous, block, place);
        if (score > top) [top, chosen] = [score, other];
      }
      now.push(top + place.score * block.weight);
      from.push(chosen);
    }
    best = now;
    cameFrom.push(from);
  }
  let at = best.indexOf(Math.max(...best));
  const path: Place[] = [];
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const place = blocks[index]?.places[at];
    if (!place) break;
    path[index] = place;
    at = cameFrom[index]?.[at] ?? -1;
  }
  return path;
}

function costOf(before: Block, from: Place, block: Block, to: Place): number {
  const isSame = before.clip === block.clip;
  const moved = to.at - from.at;
  // 后面的不能跑到前面去。换了一句时，两句之间至少隔着前一块自己的长度的一部分。
  if (moved <= 0) return block.weight * 2;
  const jump = isSame ? Math.abs(moved - (block.from - before.from)) : moved;
  if (isSame && jump <= STEADY) return 0;
  const { within, between } = JUMP;
  return block.weight * ((isSame ? within : between) + (JUMP_PER_SECOND * jump) / RATE);
}

/** 准备好在 heard 里找。返回的函数找出一小块最像的几个位置。 */
function createSearch(heard: Float32Array) {
  const size = 2 ** Math.ceil(Math.log2(heard.length + BLOCK));
  const transform = createTransform(size);
  const [wholeRe, wholeIm] = [new Float64Array(size), new Float64Array(size)];
  wholeRe.set(heard);
  transform(wholeRe, wholeIm);
  /** 到这里为止的能量，用来算任何一截有多响。 */
  const energy = new Float64Array(heard.length + 1);
  for (let index = 0; index < heard.length; index += 1) {
    energy[index + 1] = (energy[index] ?? 0) + (heard[index] ?? 0) ** 2;
  }
  let loudest = 0;
  const count = Math.max(0, heard.length - BLOCK + 1);
  const lengths = new Float64Array(count);
  for (let at = 0; at < count; at += 1) {
    lengths[at] = Math.sqrt((energy[at + BLOCK] ?? 0) - (energy[at] ?? 0));
    loudest = Math.max(loudest, lengths[at] ?? 0);
  }
  // 几乎没有声音的地方，一点杂音除以很小的数也会显得很像。
  const floor = Math.max(loudest * 0.02, 1e-9);

  return (block: Float32Array): Place[] => {
    const [re, im] = [new Float64Array(size), new Float64Array(size)];
    re.set(block);
    transform(re, im);
    // 频率上相乘就是逐个位置比一遍。求逆时把实部和虚部对调，用的是同一个变换。
    for (let index = 0; index < size; index += 1) {
      const [a, b] = [re[index] ?? 0, im[index] ?? 0];
      const [c, d] = [wholeRe[index] ?? 0, wholeIm[index] ?? 0];
      re[index] = a * d - b * c;
      im[index] = a * c + b * d;
    }
    transform(re, im);
    const own = Math.sqrt(block.reduce((sum, one) => sum + one * one, 0));
    const scoreAt = (at: number) =>
      (im[at] ?? 0) / size / (own * Math.max(floor, lengths[at] ?? 0) || 1);
    const peaks: Place[] = [];
    let [last, now] = [Number.NEGATIVE_INFINITY, count > 0 ? scoreAt(0) : 0];
    for (let at = 0; at < count; at += 1) {
      const next = at + 1 < count ? scoreAt(at + 1) : Number.NEGATIVE_INFINITY;
      if (now >= last && now > next) peaks.push({ at, score: now });
      [last, now] = [now, next];
    }
    peaks.sort((a, b) => b.score - a.score);
    const places: Place[] = [];
    for (const peak of peaks) {
      if (places.length === PLACES) break;
      if (places.every(({ at }) => Math.abs(at - peak.at) >= APART)) places.push(peak);
    }
    return places.length > 0 ? places : [{ at: 0, score: 0 }];
  };
}

/** 快速傅里叶变换，直接改传进来的两个数组。size 必须是 2 的整数次方。 */
function createTransform(size: number) {
  const bits = Math.log2(size);
  const cos = Float64Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
  const sin = Float64Array.from({ length: size / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / size));
  const reversed = new Uint32Array(size);
  for (let index = 1; index < size; index += 1) {
    reversed[index] = ((reversed[index >> 1] ?? 0) >> 1) | ((index & 1) << (bits - 1));
  }
  return (re: Float64Array, im: Float64Array) => {
    for (let index = 0; index < size; index += 1) {
      const other = reversed[index] as number;
      if (other <= index) continue;
      [re[index], re[other]] = [re[other] as number, re[index] as number];
      [im[index], im[other]] = [im[other] as number, im[index] as number];
    }
    for (let half = 1; half < size; half *= 2) {
      const step = size / (half * 2);
      for (let start = 0; start < size; start += half * 2) {
        for (let k = 0; k < half; k += 1) {
          const [a, b] = [start + k, start + k + half];
          const [c, s] = [cos[k * step] as number, sin[k * step] as number];
          const [x, y] = [re[b] as number, im[b] as number];
          const [tx, ty] = [x * c + y * s, y * c - x * s];
          re[b] = (re[a] as number) - tx;
          im[b] = (im[a] as number) - ty;
          re[a] = (re[a] as number) + tx;
          im[a] = (im[a] as number) + ty;
        }
      }
    }
  };
}
