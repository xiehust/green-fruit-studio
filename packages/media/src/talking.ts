import { readSamples } from './audio-video.ts';

/*
 * 没有台词的视频里有没有人在说话。没有录音可以对，所以看声音本身：人说话时，一个音节一个音节地有音高，音高又一直在
 * 变。风声、脚步和碎石没有音高；铃声、金属相碰有音高，但是不变。
 *
 * 用真的 FastH3 量过：只有打斗声的一条是 0；把动作念了 5 秒的一条是 1.8 秒，被同样的打斗声盖过 10 分贝还有 0.8 秒。
 * 喊一声只有一截，不算说话。警报、动物叫这样音高也会变的分不出来，会当成说话：宁可多问主人一次。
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
/** 一个音至少这么多格。 */
const SHORT = 4;
/** 从头到尾变了这么多，才是在说话。单位是八度。 */
const MOVING = 0.04;

export interface Talking {
  /** 像是有人说话的一共多久。只有一截的不算，为 0。 */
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
  const notes: number[][] = [];
  let note: number[] = [];
  for (const { loud: level, alike, pitch } of frames) {
    const last = note.at(-1);
    const isVoiced = alike >= PERIODIC && level > limit;
    if (isVoiced && last !== undefined && Math.abs(Math.log2(pitch / last)) < STEADY) {
      note.push(pitch);
      continue;
    }
    notes.push(note);
    note = isVoiced ? [pitch] : [];
  }
  notes.push(note);
  const syllables = notes.filter(
    (one) => one.length >= SHORT && Math.log2(Math.max(...one) / Math.min(...one)) > MOVING,
  );
  const count = syllables.reduce((sum, { length }) => sum + length, 0);
  return { talkMs: syllables.length > 1 ? count * FRAME_MS : 0, isSilent: false };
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
