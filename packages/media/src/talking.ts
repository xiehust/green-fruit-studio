import { readSamples } from './audio-video.ts';

/*
 * 没有台词的视频里有没有人在说话。没有录音可以对，所以看声音本身。
 *
 * 人说话是连着的一串短音节：每个都有音高，音高在变，音色也一个和一个不一样，因为念的字不同。怒吼和惨叫只有长长的
 * 一两声；笑和哭是同一个音重复；打斗里的喊隔得很远；喘气、风声和碎石没有音高；铃声和金属相碰的音高不变。
 *
 * 拿不准时算没有说话，因为当成说话就不放声音，整个镜头会突然安静下来。量过：真的 FastH3 把动作念出来的和配音全都
 * 认得出，公开的普通话朗读认出八成，被打斗声盖住的认出四成；惨叫和打斗声没有一条被当成说话，笑声有百分之二，哭声有
 * 百分之十一。这些数字怎么来的写在 ADR 0004，改了要重新量。
 */

const RATE = 8000;
/** 一格 20 毫秒，每次看 40 毫秒。 */
const HOP = 0.02 * RATE;
const WINDOW = 0.04 * RATE;
const FRAME_MS = 20;
/** 人说话的音高，单位赫兹。 */
const PITCH = { low: 75, high: 400 };
const [SHORTEST, LONGEST] = [Math.floor(RATE / PITCH.high), Math.ceil(RATE / PITCH.low)];
/** 隔一个周期再看，有这么像，才算有音高。 */
const PERIODIC = 0.6;
/** 比最响的地方轻这么多倍的不看。 */
const QUIET = 0.05;
/** 比这还轻的听不到，单位是满幅的几分之几。 */
const SILENT = 0.001;
/** 前后两格的音高差这么多以内，算同一个音。单位是八度。 */
const STEADY = 0.12;
/** 一个音节至少、最多这么多格：80 到 500 毫秒。更长的是喊，不是在说话。 */
const [SHORT, LONG] = [4, 25];
/** 从头到尾变了这么多，才是在说话。单位是八度。 */
const MOVING = 0.04;
/** 音高比这还高的是尖叫、婴儿和鸟叫。单位赫兹。 */
const SHRILL = 340;
/** 前后两个音节隔得在这么多格以内，才算连着说的。 */
const PAUSE = 30;
/** 连着至少这么多个音节。 */
const MANY = 5;
/** 音色分这几段看，单位赫兹。 */
const BANDS = [200, 400, 650, 950, 1350, 1850, 2500, 3400, 3950];
/** 音色差这么多，就是换了一个音，从这里分成两个音节。单位是能量的十倍数。 */
const TURNS = 0.55;
/** 一串音节的音色和它们的平均至少差这么多。笑和哭比这小。 */
const VARIED = 0.35;

export interface Talking {
  /** 像是有人说话的一共多久，只算连着说的那几串。没有就是 0。 */
  talkMs: number;
  /** 从头到尾都没有声音。 */
  isSilent: boolean;
}

export async function findTalking(sound: string, signal?: AbortSignal): Promise<Talking> {
  return listenForTalking(await readSamples(sound, RATE, { signal, cleans: true }));
}

/** 和 findTalking 一样，用已经读出来的采样，每秒 8000 个。 */
export function listenForTalking(samples: Float32Array): Talking {
  const frames = describe(samples);
  const loud = frames.map((frame) => frame.loud).toSorted((a, b) => b - a);
  // 不用最响的那一格：一声巨响不能让说话声显得太轻。
  const peak = loud[Math.floor(loud.length / 20)] ?? 0;
  if ((loud[0] ?? 0) < SILENT) return { talkMs: 0, isSilent: true };
  const limit = Math.max(SILENT, peak * QUIET);
  const notes: { from: number; pitches: number[] }[] = [];
  let note: { from: number; pitches: number[] } | null = null;
  for (const [index, { loud: level, alike, pitch }] of frames.entries()) {
    const last = note?.pitches.at(-1);
    if (alike < PERIODIC || level <= limit) {
      note = null;
    } else if (note && last !== undefined && Math.abs(Math.log2(pitch / last)) < STEADY) {
      note.pitches.push(pitch);
    } else {
      note = { from: index, pitches: [pitch] };
      notes.push(note);
    }
  }
  const syllables = notes.flatMap(({ from, pitches }) => {
    const middle = pitches[Math.floor(pitches.length / 2)] ?? 0;
    const moved = Math.log2(Math.max(...pitches) / Math.min(...pitches));
    if (pitches.length < SHORT || moved <= MOVING || middle >= SHRILL) return [];
    return split(
      from,
      pitches.map((_, index) => timbreAt(samples, (from + index) * HOP)),
    );
  });
  const talk = strings(syllables.filter(({ length }) => length <= LONG)).filter(isVaried);
  const count = talk.flat().reduce((sum, { length }) => sum + length, 0);
  return { talkMs: count * FRAME_MS, isSilent: false };
}

interface Syllable {
  from: number;
  length: number;
  /** 每一段有多响，和平均比。 */
  timbre: number[];
}

/** 连着说时几个音节会接成一截，音色变了的地方分开。喊得再长音色也不变，还是一截。 */
function split(from: number, timbres: number[][]): Syllable[] {
  const starts = [0];
  let at = SHORT;
  while (at <= timbres.length - SHORT) {
    const change = distance(average(timbres.slice(at - 3, at)), average(timbres.slice(at, at + 3)));
    const isTurn = change > TURNS && at - (starts.at(-1) ?? 0) >= SHORT;
    if (isTurn) starts.push(at);
    at += isTurn ? SHORT : 1;
  }
  return starts.map((start, index) => {
    const own = timbres.slice(start, starts[index + 1]);
    return { from: from + start, length: own.length, timbre: average(own) };
  });
}

/** 隔得近的连成一串。 */
function strings(syllables: readonly Syllable[]): Syllable[][] {
  const all: Syllable[][] = [];
  for (const syllable of syllables) {
    const last = all.at(-1)?.at(-1);
    if (last && syllable.from - (last.from + last.length) <= PAUSE) all.at(-1)?.push(syllable);
    else all.push([syllable]);
  }
  return all;
}

/** 够多，念的又不是同一个音。 */
function isVaried(string: readonly Syllable[]): boolean {
  if (string.length < MANY) return false;
  const usual = average(string.map(({ timbre }) => timbre));
  const apart = string.reduce((sum, { timbre }) => sum + distance(timbre, usual), 0);
  return apart / string.length >= VARIED;
}

const average = (all: readonly number[][]): number[] =>
  (all[0] ?? []).map((_, band) => all.reduce((sum, one) => sum + (one[band] ?? 0), 0) / all.length);

const distance = (one: readonly number[], other: readonly number[]): number =>
  Math.sqrt(
    one.reduce((sum, value, band) => sum + (value - (other[band] ?? 0)) ** 2, 0) / one.length,
  );

/** 一圈分成 WINDOW 份的正弦，第 k 个频率的第 i 个采样取第 k×i 份。 */
const SINES = Float64Array.from({ length: WINDOW }, (_, at) =>
  Math.sin((2 * Math.PI * at) / WINDOW),
);

/** 这一格的音色：每一段有多响，减去平均，所以和整个有多响无关。 */
function timbreAt(samples: Float32Array, at: number): number[] {
  const step = RATE / WINDOW;
  const levels = BANDS.slice(1).map((end, band) => {
    let energy = 0;
    for (let k = (BANDS[band] as number) / step; k < end / step; k += 1) {
      let [real, imaginary] = [0, 0];
      for (let index = 0; index < WINDOW; index += 1) {
        // 两头渐弱，不然响的一段会漏到旁边去。
        const fade = 0.5 - 0.5 * (SINES[(index + WINDOW / 4) % WINDOW] as number);
        const value = (samples[at + index] ?? 0) * fade;
        real += value * (SINES[(k * index + WINDOW / 4) % WINDOW] as number);
        imaginary += value * (SINES[(k * index) % WINDOW] as number);
      }
      energy += real ** 2 + imaginary ** 2;
    }
    return Math.log10(energy + 1e-9);
  });
  const middle = levels.reduce((sum, level) => sum + level, 0) / levels.length;
  return levels.map((level) => level - middle);
}

/** 每一格有多响、有没有音高、音高是多少。 */
function describe(samples: Float32Array): { loud: number; alike: number; pitch: number }[] {
  const frames: { loud: number; alike: number; pitch: number }[] = [];
  const scores = new Float64Array(LONGEST - SHORTEST + 1);
  const energyAt = (from: number) => {
    let sum = 0;
    for (let index = from; index < from + WINDOW; index += 1) sum += (samples[index] ?? 0) ** 2;
    return sum;
  };
  for (let at = 0; at + WINDOW + LONGEST <= samples.length; at += HOP) {
    const own = energyAt(at);
    let other = energyAt(at + SHORTEST);
    let best = 0;
    for (let lag = SHORTEST; lag <= LONGEST; lag += 1) {
      let sum = 0;
      for (let index = 0; index < WINDOW; index += 1) {
        sum += (samples[at + index] as number) * (samples[at + lag + index] as number);
      }
      const score = sum / Math.sqrt(own * other + 1e-12);
      scores[lag - SHORTEST] = score;
      best = Math.max(best, score);
      other += (samples[at + lag + WINDOW] ?? 0) ** 2 - (samples[at + lag] ?? 0) ** 2;
    }
    // 隔两个、三个周期也一样像，取最短的那个。
    const first = scores.findIndex(
      (score, index) =>
        score >= best * 0.9 &&
        score >= (scores[index - 1] ?? -1) &&
        score >= (scores[index + 1] ?? -1),
    );
    frames.push({
      loud: Math.sqrt(own / WINDOW),
      alike: best,
      pitch: RATE / (Math.max(0, first) + SHORTEST),
    });
  }
  return frames;
}
