import { setImmediate as breathe } from 'node:timers/promises';
import type { RespokenLine } from '@green-fruit/shared';
import { readSamples } from './audio-video.ts';
import { createTransform } from './fourier.ts';
import type { AddedSounds } from './voice-match.ts';

/*
 * 视频里的人把台词照着重新说了一遍时，找出每一句几时开口、几时说完。字一样，快慢和停顿不一样，波形对不上，所以不
 * 能用 voice-match.ts 的办法。
 *
 * 先按响度去掉没有人说话的地方，再把录音和视频的声音都换成一格一格的音色，从头到尾对齐一次，允许快慢不同。对齐
 * 之后，每一句在视频里占哪一截就知道了。是不是真的同样的话，看对齐之后还差多少，由 timeline.ts 的 isRespoken 决定。
 */

/** 说话的声音主要在 4000 赫兹以下。 */
const RATE = 8000;
const SIZE = 256;
/** 一格 20 毫秒。 */
const HOP_MS = 20;
const HOP = (RATE * HOP_MS) / 1000;
const BANDS = 20;
const CEPSTRA = 12;
/** 比最响的地方轻这么多分贝以内的，都算在说话。 */
const SPEAKING_DB = 28;
/** 说话声至少比没有人说话时响这么多分贝，才分得出在哪里停。 */
const CLEAR_DB = 12;
/** 这么短的停顿不算停，例如字和字之间；这么短的声音不算说话，例如“咔”的一声。单位是格。 */
const SHORT_PAUSE = 6;
const SHORT_SOUND = 4;
/** 话说完之后，视频至少还有这么久。单位是格。 */
const AFTER_LAST = 3;
/** 两句交界的地方，附近这么近有停顿的，就在停顿那里分开。单位是格。 */
const SNAP = 22;
/** 对齐时，一步只有一边往前走，要多算一点，不然会一直停着等。 */
const WAITING = 1.2;
/**
 * 台词以外的声音，前后有停顿的，一共不到半秒的可以不管；太短的不找，可能是最后一个字的尾巴。单位是格。真的那一条响了
 * 0.4 秒，其中在录音里有对应的只有 0.05，拿掉之后差距是原来的 0.79；合成的也都在 0.33 和 0.81 以下。
 */
const EXTRA_AT_LEAST = 10;
const EXTRA_AT_MOST = 24;
const HARDLY_MATCHED = 0.4;
const CLEARLY_BETTER = 0.88;
/**
 * 配音时在台词之外加进去的一声，例如笑，视频里可能没有。前后都有停顿、不超过这么长、和照字数估计的地方差不到这么远
 * 的，才算是它。单位是格。
 */
const SOUND_LONGEST = 60;
const SOUND_REACH = 40;
/** 比最响的地方轻三十分贝以下的，都当作一样轻：底噪不同，不算音色不同。 */
const FLOOR = 0.001;
/** 音色变得多快，看前后各几格。 */
const AROUND = 2;
/** 看录音里任意 0.4 秒。单位是格。 */
const NEARBY = 20;
/** 算这么多行就让一让，后台只有一个线程。 */
const ROWS_AT_ONCE = 100;

/** 依次找每一段录音说的话。clips 按说话的先后，sounds 和 locate 的一样。视频里没有人说话时为 null。 */
export async function findRespoken(
  sound: string,
  clips: readonly string[],
  signal?: AbortSignal,
  sounds?: AddedSounds,
): Promise<RespokenLine[] | null> {
  const heard = await readSamples(sound, RATE, { signal });
  const spoken: Float32Array[] = [];
  for (const path of clips) spoken.push(await readSamples(path, RATE, { signal }));
  return alignSpeech(heard, spoken, signal, sounds);
}

/** 和 findRespoken 一样，用已经读出来的采样，每秒 8000 个。 */
export async function alignSpeech(
  heard: Float32Array,
  clips: readonly Float32Array[],
  signal?: AbortSignal,
  sounds: AddedSounds = [],
): Promise<RespokenLine[] | null> {
  const whole = describe(heard);
  const all = clips.map(describe);
  if (whole.frames.length === 0 || all.some(({ frames }) => frames.length === 0)) return null;
  const spoken = await leaveOutSounds(all, whole, sounds, signal);
  const frames = spoken.flatMap((one) => one.frames);
  const { video, steps, extras } = await leaveOutExtras(frames, whole, signal);
  // 同一段录音倒过来，音色都一样，只是走势不对。拿它当尺子，换了人、换了麦克风也不用改界线。
  const backwards = averageOf(await align(frames.toReversed(), video.frames, signal));

  let from = 0;
  const found = spoken.map(({ frames, runs }, index) => {
    // 去掉的那一声夹在中间时，它的长度也要去掉。
    const inside = (all[index]?.runs ?? []).filter(
      (run) => !runs.includes(run) && run.from > (runs[0]?.from ?? 0) && run.to < endOf(runs),
    );
    const to = from + frames.length;
    const own = steps.filter(({ i }) => i >= from && i < to);
    from = to;
    const [first, last] = [own[0]?.j ?? 0, own.at(-1)?.j ?? 0];
    return {
      from: video.at[first] ?? 0,
      to: (video.at[last] ?? 0) + 1,
      recorded: (runs.at(-1)?.to ?? 0) - (runs[0]?.from ?? 0) - lengthOf(inside),
      distance: averageOf(own) / backwards,
      stuck: longestAlone(own, 'video'),
      missed: longestAlone(own, 'clip'),
      gaps: mostMissedIn(own),
      /** 和下一句之间有停顿。 */
      isApart: true,
    };
  });
  // 交界差一两格，对齐时看不出来。附近有停顿的，挪过去。
  for (const [index, now] of found.entries()) {
    const next = found[index + 1];
    if (!next) break;
    const pause = nearestPause(video.runs, now.to);
    now.isApart = pause !== null;
    if (pause) [now.to, next.from] = [pause.from, pause.to];
  }
  return found.map((one, index) => {
    // 记在它前面的那一句上；第一句之前的，记在第一句上。
    const own = extras.filter(
      ({ to }) => (index === 0 || to > one.from) && to <= (found[index + 1]?.from ?? to),
    );
    return {
      startMs: one.from * HOP_MS,
      endMs: one.to * HOP_MS,
      recordedMs: one.recorded * HOP_MS,
      distance: Math.round(one.distance * 100) / 100,
      stuckMs: one.stuck * HOP_MS,
      missedMs: one.missed * HOP_MS,
      gaps: one.gaps,
      extraMs: lengthOf(own) * HOP_MS,
      isApart:
        video.isClear &&
        one.isApart &&
        found[index - 1]?.isApart !== false &&
        !(index === found.length - 1 && video.isCutOff),
    };
  });
}

/**
 * 前后都有停顿、录音里没有的一小截，例如喘气，或者“咚”的一声：拿掉它再对齐，反而更像的就是，不算进台词。一共拿掉
 * 的不超过 EXTRA_AT_MOST，再长就可能是多说了话。
 */
async function leaveOutExtras(all: readonly Float64Array[], whole: Speech, signal?: AbortSignal) {
  let video = whole;
  let steps = await align(all, video.frames, signal);
  const extras: Span[] = [];
  for (;;) {
    const short = video.runs.filter(
      (run) =>
        lengthOf([run]) >= EXTRA_AT_LEAST &&
        lengthOf([...extras, run]) <= EXTRA_AT_MOST &&
        matchedIn(steps, video, run) < HARDLY_MATCHED,
    );
    let best: { video: Speech; steps: Step[]; run: Span } | null = null;
    for (const run of short) {
      const rest = without(video, run);
      if (rest.frames.length === 0) continue;
      const tried = await align(all, rest.frames, signal);
      if (averageOf(tried) < averageOf(best?.steps ?? steps) * (best ? 1 : CLEARLY_BETTER)) {
        best = { video: rest, steps: tried, run };
      }
    }
    if (!best) return { video, steps, extras };
    ({ video, steps } = best);
    extras.push(best.run);
  }
}

/** 视频里没有照着念出来的笑声之类，从录音里去掉再对齐，不然会算成话没有说完。 */
async function leaveOutSounds(
  clips: readonly Speech[],
  whole: Speech,
  sounds: AddedSounds,
  signal?: AbortSignal,
): Promise<readonly Speech[]> {
  let spoken = clips;
  const alignAll = (all: readonly Speech[]) =>
    align(
      all.flatMap(({ frames }) => frames),
      whole.frames,
      signal,
    );
  let steps = sounds.some((own) => own.length > 0) ? await alignAll(spoken) : [];
  for (const { clip, at } of placesOf(clips, sounds)) {
    const own = spoken[clip];
    if (!own || own.runs.length < 2) continue;
    const from = spoken.slice(0, clip).reduce((sum, { frames }) => sum + frames.length, 0);
    const [run] = own.runs
      .filter((one) => lengthOf([one]) <= SOUND_LONGEST && awayFrom(one, at) <= SOUND_REACH)
      .filter((one) => followedIn(steps, own, from, one) < HARDLY_MATCHED)
      .sort((a, b) => awayFrom(a, at) - awayFrom(b, at));
    if (!run) continue;
    const rested = without(own, run);
    // 笑声和说话很不一样，平均要照剩下的重新算。
    const rest = spoken.map((one, index) =>
      index === clip ? { ...rested, frames: normalize(rested.shapes).map(toUnit) } : one,
    );
    const tried = await alignAll(rest);
    if (averageOf(tried) < averageOf(steps)) [spoken, steps] = [rest, tried];
  }
  return spoken;
}

/** 每一声大约在第几段录音的第几格。 */
const placesOf = (clips: readonly Speech[], sounds: AddedSounds) =>
  clips.flatMap(({ at }, clip) =>
    (sounds[clip] ?? []).map((place) => ({
      clip,
      at: at[Math.min(at.length - 1, Math.round(place * at.length))] ?? 0,
    })),
  );

const lengthOf = (runs: readonly Span[]) => runs.reduce((sum, { from, to }) => sum + to - from, 0);
const endOf = (runs: readonly Span[]) => runs.at(-1)?.to ?? 0;
const awayFrom = ({ from, to }: Span, at: number) => Math.max(0, from - at, at - to);

/** 录音里的这一截，有多少在视频里有自己的一格。from 是这段录音从第几格开始。 */
function followedIn(steps: readonly Step[], { at }: Speech, from: number, run: Span): number {
  const own = steps.filter(({ i }) => {
    const place = at[i - from];
    return place !== undefined && place >= run.from && place < run.to;
  });
  return new Set(own.map(({ j }) => j)).size / lengthOf([run]);
}

/** 这一截里有多少是和录音一起往前走的。越少越可能是多出来的。 */
function matchedIn(steps: readonly Step[], { at }: Speech, { from, to }: Span): number {
  const own = steps.filter(({ j }) => (at[j] ?? 0) >= from && (at[j] ?? 0) < to);
  return new Set(own.map(({ i }) => i)).size / (to - from);
}

function without({ frames, shapes, at, runs, ...rest }: Speech, run: Span): Speech {
  const keeps = at.map((one) => one < run.from || one >= run.to);
  return {
    frames: frames.filter((_, index) => keeps[index]),
    shapes: shapes.filter((_, index) => keeps[index]),
    at: at.filter((_, index) => keeps[index]),
    runs: runs.filter((one) => one !== run),
    ...rest,
  };
}

interface Span {
  from: number;
  to: number;
}

function nearestPause(runs: readonly Span[], at: number): Span | null {
  const pauses = runs.slice(1).map((run, index) => ({ from: runs[index]?.to ?? 0, to: run.from }));
  const near = pauses
    .filter((pause) => awayFrom(pause, at) <= SNAP)
    .sort((a, b) => awayFrom(a, at) - awayFrom(b, at));
  return near[0] ?? null;
}

interface Step {
  i: number;
  j: number;
  cost: number;
}
const averageOf = (steps: readonly Step[]) =>
  steps.reduce((sum, { cost }) => sum + cost, 0) / Math.max(1, steps.length);

/**
 * 录音里任意连着 NEARBY 格，最多有几成在视频里没有自己的一格。少了几个字时，前后的字会拉长补上，所以连着缺的不长，但是
 * 断断续续缺了很多。
 */
function mostMissedIn(steps: readonly Step[]): number {
  const isMissed = steps.flatMap(({ i, j }, index) => {
    const before = steps[index - 1];
    return !before || before.i === i ? [] : [before.j === j];
  });
  let [most, count] = [0, 0];
  for (const [index, is] of isMissed.entries()) {
    count += Number(is) - Number(isMissed[index - NEARBY] ?? false);
    // 不够长的一句，看连着缺了多久就够了。
    if (index >= NEARBY - 1) most = Math.max(most, count);
  }
  return most / NEARBY;
}

/** 只有这一边往前走，连着最多走了几格。 */
function longestAlone(steps: readonly Step[], side: 'video' | 'clip'): number {
  let [longest, count] = [0, 0];
  for (const [index, { i, j }] of steps.entries()) {
    const before = steps[index - 1];
    if (!before) continue;
    count = (side === 'video' ? before.i === i : before.j === j) ? count + 1 : 0;
    longest = Math.max(longest, count);
  }
  return longest;
}

// ---- 一格一格的音色 ----

interface Speech {
  /** 有人说话的那几格的音色，停顿已经去掉。 */
  frames: Float64Array[];
  /** 和 frames 一样，还没有去掉平均。 */
  shapes: Float64Array[];
  /** 每一格在原来的声音里是第几格。 */
  at: number[];
  runs: Span[];
  isClear: boolean;
  /** 一直说到最后一刻，可能被切掉了。 */
  isCutOff: boolean;
}

function describe(samples: Float32Array): Speech {
  const count = Math.ceil(samples.length / HOP);
  const bands = Array.from({ length: count }, (_, index) =>
    bandsAt(samples, index * HOP + (HOP - SIZE) / 2),
  );
  const levels = bands.map(
    (own) => 10 * Math.log10(own.reduce((sum, one) => sum + one, 0) + 1e-12),
  );
  const sorted = levels.toSorted((a, b) => a - b);
  const loud = sorted[Math.floor(count * 0.95)] ?? 0;
  const quiet = sorted[Math.floor(count * 0.05)] ?? 0;
  const limit = Math.max(loud - SPEAKING_DB, quiet + Math.min(CLEAR_DB, loud - quiet) / 2);
  const runs = runsOf(levels.map((level) => level > limit));
  const at = runs.flatMap(({ from, to }) => Array.from({ length: to - from }, (_, i) => from + i));
  const floor = bands.reduce((most, own) => Math.max(most, ...own), 0) * FLOOR;
  const all = bands.map((own) => cepstrumOf(own, floor));
  const shapes = at.map((index) => withChange(all, index));
  const isCutOff = count - (runs.at(-1)?.to ?? 0) < AFTER_LAST;
  return {
    frames: normalize(shapes).map(toUnit),
    shapes,
    at,
    runs,
    isClear: loud - quiet >= CLEAR_DB,
    isCutOff,
  };
}

function runsOf(isSpeaking: readonly boolean[]): Span[] {
  const runs: Span[] = [];
  for (const [index, is] of isSpeaking.entries()) {
    if (!is) continue;
    const last = runs.at(-1);
    if (last && index - last.to < SHORT_PAUSE) last.to = index + 1;
    else runs.push({ from: index, to: index + 1 });
  }
  return runs.filter(({ from, to }) => to - from >= SHORT_SOUND);
}

const transform = createTransform(SIZE);
const WINDOW = Float64Array.from(
  { length: SIZE },
  (_, index) => 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / SIZE),
);
/** 人耳对低的声音分得细，对高的分得粗，所以越高的一条越宽。 */
const EDGES = Array.from({ length: BANDS + 2 }, (_, index) => {
  const toPitch = (hz: number) => Math.log10(1 + hz / 700);
  const [low, high] = [toPitch(100), toPitch(3800)];
  const hz = 700 * (10 ** (low + ((high - low) * index) / (BANDS + 1)) - 1);
  return (hz / RATE) * SIZE;
});

function bandsAt(samples: Float32Array, from: number): Float64Array {
  const re = WINDOW.map((weight, index) => weight * (samples[from + index] ?? 0));
  const im = new Float64Array(SIZE);
  transform(re, im);
  return Float64Array.from({ length: BANDS }, (_, band) => {
    const [low = 0, middle = 0, high = 0] = EDGES.slice(band, band + 3);
    let sum = 0;
    for (let bin = Math.ceil(low); bin < high; bin += 1) {
      const weight = bin < middle ? (bin - low) / (middle - low) : (high - bin) / (high - middle);
      sum += weight * ((re[bin] ?? 0) ** 2 + (im[bin] ?? 0) ** 2);
    }
    return sum;
  });
}

/** 只留频谱大概的形状，不管音高和响度。 */
function cepstrumOf(bands: Float64Array, floor: number): Float64Array {
  const logs = bands.map((one) => Math.log(one + floor + 1e-10));
  return Float64Array.from({ length: CEPSTRA }, (_, index) =>
    logs.reduce(
      (sum, one, band) => sum + one * Math.cos((Math.PI * (index + 1) * (band + 0.5)) / BANDS),
      0,
    ),
  );
}

/** 后面接上它变得有多快。同一个字，不同的声音念，形状差一些，怎样变却差不多。 */
function withChange(shapes: readonly Float64Array[], index: number): Float64Array {
  const own = shapes[index] as Float64Array;
  const at = (one: number, k: number) =>
    shapes[Math.max(0, Math.min(shapes.length - 1, one))]?.[k] ?? 0;
  const changes = own.map((_, k) => {
    let sum = 0;
    for (let away = 1; away <= AROUND; away += 1) {
      sum += away * (at(index + away, k) - at(index - away, k));
    }
    return sum;
  });
  return Float64Array.from([...own, ...changes]);
}

/** 只比方向，不比大小：声音含糊一点、清楚一点都不要紧。 */
function toUnit(frame: Float64Array): Float64Array {
  const size = Math.sqrt(frame.reduce((sum, one) => sum + one * one, 0)) || 1;
  return frame.map((one) => one / size);
}

/** 减去平均，再除以平常的起伏：麦克风、压缩和音色造成的差别就去掉了一大半。 */
function normalize(frames: readonly Float64Array[]): Float64Array[] {
  const over = (value: (frame: Float64Array) => number) =>
    frames.reduce((sum, frame) => sum + value(frame), 0) / Math.max(1, frames.length);
  const scales = Array.from({ length: frames[0]?.length ?? 0 }, (_, k) => {
    const mean = over((frame) => frame[k] ?? 0);
    return { mean, spread: Math.sqrt(over((frame) => ((frame[k] ?? 0) - mean) ** 2)) || 1 };
  });
  return frames.map((frame) =>
    frame.map((one, k) => (one - (scales[k]?.mean ?? 0)) / (scales[k]?.spread ?? 1)),
  );
}

// ---- 对齐 ----

/** 从头到尾对齐，总差别最小。一步可以两边一起往前走，也可以只有一边走。最里面的循环要跑上千万次，所以写得朴素。 */
async function align(
  a: readonly Float64Array[],
  b: readonly Float64Array[],
  signal: AbortSignal | undefined,
): Promise<Step[]> {
  const width = b.length;
  const costs = new Float32Array(a.length * width);
  const came = new Uint8Array(a.length * width);
  let before = new Float64Array(width).fill(Number.POSITIVE_INFINITY);
  for (let i = 0; i < a.length; i += 1) {
    if (i % ROWS_AT_ONCE === 0) {
      signal?.throwIfAborted();
      await breathe();
    }
    const x = a[i] as Float64Array;
    const now = new Float64Array(width);
    for (let j = 0; j < width; j += 1) {
      const y = b[j] as Float64Array;
      let sum = 0;
      for (let k = 0; k < x.length; k += 1) sum += (x[k] as number) * (y[k] as number);
      const cost = 1 - sum;
      costs[i * width + j] = cost;
      if (i === 0 && j === 0) {
        now[0] = cost;
        continue;
      }
      const both = j > 0 ? (before[j - 1] as number) + 2 * cost : Number.POSITIVE_INFINITY;
      const onlyA = (before[j] as number) + WAITING * cost;
      const onlyB = j > 0 ? (now[j - 1] as number) + WAITING * cost : Number.POSITIVE_INFINITY;
      const best = Math.min(both, onlyA, onlyB);
      now[j] = best;
      came[i * width + j] = best === both ? 0 : best === onlyA ? 1 : 2;
    }
    before = now;
  }
  const steps: Step[] = [];
  let [i, j] = [a.length - 1, width - 1];
  for (;;) {
    const at = i * width + j;
    steps.push({ i, j, cost: costs[at] as number });
    if (i === 0 && j === 0) break;
    if (came[at] !== 2) i -= 1;
    if (came[at] !== 1) j -= 1;
  }
  return steps.reverse();
}
