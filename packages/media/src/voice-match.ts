import { setImmediate as breathe } from 'node:timers/promises';
import { readSamples } from './audio-video.ts';
import { createTransform } from './fourier.ts';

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
/** 一块像不到这个程度，就算这里没有它。 */
const ABSENT = 0.5;
/** 录音之外，一格 100 毫秒，有说话声的几分之几响，才算另外的声音。 */
const EXTRA = 0.3;
/** 开口前和说完之后这么近的不算，那是同一句的余音。 */
const NEAR = 0.2 * RATE;
/**
 * 台词里没有写、配音时加进去的一声，例如笑，视频里可能没有照着留下，那不算话没有说完。它最长这么久（连同旁边被它
 * 盖住的一点），和照字数估计的地方最多差这么远：字有长有短，估计不准。再长就可能是少了话，照旧要说出来。
 */
const SOUND_LONGEST = 1.5 * RATE;
const SOUND_REACH = 0.8 * RATE;

export interface VoicePlace {
  /** 在视频里实际几时开口、几时说完，不算录音前后的空白。 */
  startMs: number;
  endMs: number;
  /** 有多像，0 到 1。原样留下的在 0.9 上下，重新念的在 0.5 以下。 */
  alike: number;
  /** 录音里连着最长有多久，在视频里找不到：话没有说完，或者有一截换成了别人念的。 */
  missedMs: number;
  /** 找到的那些块有多像。真的只剩一截的在 0.8 以上，重新念的碰巧像的到不了。 */
  foundAlike: number;
}

export interface FoundVoices {
  places: VoicePlace[];
  /** 这几句录音之外，还有多久的声音差不多和说话一样响：别人的话、音乐，或者很大的雨声。 */
  extraMs: number;
}

/** 依次找每一段录音。clips 按说话的先后。sounds 是每一段里另外加进去的声音各在哪里，见 locate。 */
export async function findVoices(
  sound: string,
  clips: readonly string[],
  signal?: AbortSignal,
  sounds?: AddedSounds,
): Promise<FoundVoices> {
  const read = (path: string) => readSamples(path, RATE, { signal, cleans: true });
  const heard = await read(sound);
  const spoken: Float32Array[] = [];
  for (const path of clips) spoken.push(await read(path));
  return locate(heard, spoken, signal, sounds);
}

/** 每一段录音里，台词之外的声音各在大约几成的地方，0 是开头，1 是最后。没有的写空的。 */
export type AddedSounds = readonly (readonly number[])[];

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
  sounds: AddedSounds = [],
): Promise<FoundVoices> {
  // 话正好说到最后一刻的，结尾的几块会伸到外面去，补上一点静音才对得上。
  const padded = new Float32Array(heard.length + BLOCK);
  padded.set(heard);
  const search = createSearch(padded);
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
  const edges = clips.map(edgesOf);
  const soundsAt = edges.map(({ from, to }, clip) =>
    (sounds[clip] ?? []).map((place) => from + place * (to - from)),
  );
  /** 前面的块已经放到了哪里。跑到它前面去的，只是碰巧有一点像，不算找到。 */
  let reached = -1;
  const found = blocks.map((block, index) => {
    const { at, score } = path[index] ?? { at: 0, score: 0 };
    // 另外加进去的笑声之类，碰巧有一点像的不算，不然后面真的找到的反而都不算了。
    const isChance = score < SURE && soundsAt[block.clip]?.some((one) => isNear(block, one));
    if (at <= reached || isChance) return { ...block, at, score: 0 };
    // 拿不准的不算数，不然它碰巧靠后时，后面真的找到的都不算了。
    if (score >= ABSENT) reached = at;
    return { ...block, at, score };
  });
  const places = edges.map((edge, clip): VoicePlace => {
    const all = found.filter((block) => block.clip === clip);
    const { own, from, to } = withoutSounds(all, edge, soundsAt[clip] ?? []);
    const sure = own.filter(({ score }) => score >= SURE);
    const [first, last] = [sure[0] ?? own[0], sure.at(-1) ?? own.at(-1)];
    const ms = (at: number) => Math.round((Math.min(heard.length, Math.max(0, at)) / RATE) * 1000);
    return {
      startMs: ms(from + (first ? first.at - first.from : 0)),
      endMs: ms(to + (last ? last.at - last.from : 0)),
      alike: averageOf(own),
      missedMs: missedIn(own),
      foundAlike: averageOf(own.filter(({ score }) => score >= ABSENT)),
    };
  });
  return { places, extraMs: extraIn(heard, places) };
}

/** 平均有多像，响的多算。 */
function averageOf(blocks: readonly { score: number; weight: number }[]): number {
  const total = blocks.reduce((sum, { weight }) => sum + weight, 0);
  const sum = blocks.reduce((all, { score, weight }) => all + score * weight, 0);
  return total > 0 ? Math.round(Math.max(0, sum / total) * 100) / 100 : 0;
}

/** 连着的几块都找不到，这一截就不在视频里。停顿的地方没有块，所以中间隔着停顿的也算连着。 */
function missingIn(blocks: readonly { from: number; score: number }[]) {
  const missing: { from: number; to: number }[] = [];
  let isMissing = false;
  for (const { from, score } of blocks) {
    const last = missing.at(-1);
    if (score >= ABSENT) isMissing = false;
    else if (isMissing && last) last.to = from + BLOCK;
    else {
      missing.push({ from, to: from + BLOCK });
      isMissing = true;
    }
  }
  return missing;
}
const missedIn = (blocks: Parameters<typeof missingIn>[0]) =>
  Math.round((Math.max(0, ...missingIn(blocks).map(({ from, to }) => to - from)) / RATE) * 1000);

const isNear = ({ from, length = BLOCK }: { from: number; length?: number }, at: number) =>
  at >= from - SOUND_REACH && at <= from + length + SOUND_REACH;

/** 去掉视频里没有照着留下的笑声之类，剩下的才是台词。去掉之后剩不到一半的，不像是只少了一声，照旧算。 */
function withoutSounds<T extends { from: number; score: number }>(
  blocks: readonly T[],
  { from, to }: { from: number; to: number },
  /** 各在第几个采样。 */
  sounds: readonly number[],
): { own: readonly T[]; from: number; to: number } {
  const missing = missingIn(blocks);
  // 同一个地方连着几声的，合起来算。
  const gone = [...Map.groupBy(sounds, (at) => at)].flatMap(([at, own]) => {
    const [longest] = missing
      .filter((part) => isNear({ from: part.from, length: part.to - part.from }, at))
      .filter((part) => part.to - part.from <= SOUND_LONGEST * own.length)
      .sort((a, b) => b.to - b.from - (a.to - a.from));
    return longest ?? [];
  });
  const isGone = (block: T) =>
    gone.some((part) => block.from >= part.from && block.from + BLOCK <= part.to);
  const own = blocks.filter((block) => !isGone(block));
  if (gone.length === 0 || own.length < blocks.length / 2) return { own: blocks, from, to };
  // 开头或最后的那一声没有了，话就从剩下的第一块开始，到最后一块为止。
  const [first, last] = [own[0], own.at(-1)];
  return {
    own,
    from: first && first !== blocks[0] ? Math.max(from, first.from) : from,
    to: last && last !== blocks.at(-1) ? Math.min(to, last.from + BLOCK) : to,
  };
}

function extraIn(heard: Float32Array, places: readonly VoicePlace[]): number {
  const spans = places.map(({ startMs, endMs }) => ({
    from: (startMs * RATE) / 1000,
    to: (endMs * RATE) / 1000,
  }));
  let [inside, insideCount] = [0, 0];
  const outside: number[] = [];
  for (let at = 0; at + HOP <= heard.length; at += HOP) {
    const loud = loudness(heard, at, HOP);
    if (spans.some(({ from, to }) => at >= from && at + HOP <= to)) {
      inside += loud;
      insideCount += 1;
    } else if (spans.every(({ from, to }) => at + HOP <= from - NEAR || at >= to + NEAR)) {
      outside.push(loud);
    }
  }
  if (insideCount === 0) return 0;
  const limit = (inside / insideCount) * EXTRA;
  return Math.round((outside.filter((one) => one > limit).length * HOP * 1000) / RATE);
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

/** 一次变换这么长。把整条声音切成几截各算各的，比一次算整条快好几倍。 */
const SIZE = 8192;

/** 准备好在 heard 里找。返回的函数找出一小块最像的几个位置。 */
function createSearch(heard: Float32Array) {
  const transform = createTransform(SIZE);
  /** 一截里能算出这么多个位置，下一截接着后面的。 */
  const step = SIZE - BLOCK;
  const count = Math.max(0, heard.length - BLOCK + 1);
  const parts = Array.from({ length: Math.ceil(count / step) }, (_, index) => {
    const [re, im] = [new Float64Array(SIZE), new Float64Array(SIZE)];
    re.set(heard.subarray(index * step, index * step + SIZE));
    transform(re, im);
    return { re, im };
  });
  /** 从每个位置起的一块有多响。 */
  const lengths = new Float64Array(count);
  let energy = 0;
  let loudest = 0;
  for (let index = 0; index < heard.length; index += 1) {
    energy += (heard[index] as number) ** 2;
    if (index >= BLOCK) energy -= (heard[index - BLOCK] as number) ** 2;
    if (index < BLOCK - 1) continue;
    const length = Math.sqrt(Math.max(0, energy));
    lengths[index - BLOCK + 1] = length;
    if (length > loudest) loudest = length;
  }
  // 几乎没有声音的地方，一点杂音除以很小的数也会显得很像。
  const floor = Math.max(loudest * 0.02, 1e-9);
  const [blockRe, blockIm] = [new Float64Array(SIZE), new Float64Array(SIZE)];
  const [re, im] = [new Float64Array(SIZE), new Float64Array(SIZE)];
  const scores = new Float64Array(count);

  return (block: Float32Array): Place[] => {
    blockRe.fill(0);
    blockIm.fill(0);
    blockRe.set(block);
    transform(blockRe, blockIm);
    const own = Math.sqrt(block.reduce((sum, one) => sum + one * one, 0)) || 1;
    for (const [index, part] of parts.entries()) {
      // 频率上相乘就是逐个位置比一遍。求逆时把实部和虚部对调，用的是同一个变换。
      for (let k = 0; k < SIZE; k += 1) {
        const a = blockRe[k] as number;
        const b = blockIm[k] as number;
        const c = part.re[k] as number;
        const d = part.im[k] as number;
        re[k] = a * d - b * c;
        im[k] = a * c + b * d;
      }
      transform(re, im);
      const start = index * step;
      const end = Math.min(step, count - start);
      for (let k = 0; k < end; k += 1) {
        const loud = lengths[start + k] as number;
        scores[start + k] = (im[k] as number) / SIZE / (own * Math.max(loud, floor));
      }
    }
    const peaks: Place[] = [];
    for (let at = 0; at < count; at += 1) {
      const score = scores[at] as number;
      const isPeak =
        (at === 0 || score >= (scores[at - 1] as number)) &&
        (at === count - 1 || score > (scores[at + 1] as number));
      if (isPeak) peaks.push({ at, score });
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
