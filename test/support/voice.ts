import { createRandom } from './random.ts';

/*
 * 程序合成的“说话声”，用来测在视频的声音里找录音。听起来不像话，但和人声一样：一个音节一个音节，音高一直在变，
 * 每个音节的音色不同，中间有长短不一的停顿。不用真人的录音，那是别人的声音，不能放进仓库。
 */

const RATE = 16_000;

/**
 * 说一段话。同一个 seed 每次都一样；pitch 不同就像换了一个人，或者重新念了一遍。pace 是照着重新说一遍时每个音节拉长
 * 几倍，pause 是中间的停顿拉长几倍：音节和先后都一样，只是快慢不同，所以波形对不上。seconds 是照平常说有多长。
 */
export function speak(
  seed: number,
  { seconds = 2, pitch = 1, pace = 1, pause = 1 } = {},
): Float32Array {
  const random = createRandom(seed);
  const more = createRandom(seed + 1);
  const total = Math.round(seconds * RATE);
  const parts: Float32Array[] = [];
  let at = 0;
  while (at < total) {
    const length = Math.min(total - at, Math.round((0.12 + random.next() * 0.14) * RATE));
    const from = (120 + random.next() * 120) * pitch;
    const to = from * (0.8 + random.next() * 0.4);
    const formants = [300 + random.next() * 500, 900 + random.next() * 1200, 2600];
    const loud = 0.15 + random.next() * 0.25;
    let phase = 0;
    const samples = new Float32Array(Math.round(length * pace));
    for (let index = 0; index < Math.max(length, samples.length); index += 1) {
      const breath = ((index < length ? random : more).next() - 0.5) * 0.1;
      if (index >= samples.length) continue;
      const progress = index / samples.length;
      const base = from + (to - from) * progress;
      phase += (2 * Math.PI * base) / RATE;
      let value = 0;
      for (let harmonic = 1; harmonic * base < 3500; harmonic += 1) {
        const near = formants.reduce(
          (sum, one) => sum + Math.exp(-(((harmonic * base - one) / 150) ** 2)),
          0.05,
        );
        value += near * Math.sin(harmonic * phase);
      }
      samples[index] = loud * (value * 0.4 + breath) * Math.sin(Math.PI * progress);
    }
    const silence = Math.round((random.chance(0.25) ? 0.25 : 0.03) * RATE);
    at += length + silence;
    const left = at >= total ? Math.max(0, total - (at - silence)) : silence;
    parts.push(samples, new Float32Array(Math.round(left * pause)));
  }
  return join(...parts);
}

/** 依次接起来，数字是几秒的静音。 */
export function join(...parts: (Float32Array | number)[]): Float32Array {
  const all = parts.map((one) =>
    typeof one === 'number' ? new Float32Array(Math.round(one * RATE)) : one,
  );
  const joined = new Float32Array(all.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const one of all) {
    joined.set(one, at);
    at += one.length;
  }
  return joined;
}

/** 变小声，加上杂音。noise 是杂音有多响，说话声大约是 0.1。 */
export function worsen(
  samples: Float32Array,
  { volume = 1, noise = 0 }: { volume?: number; noise?: number },
): Float32Array {
  const random = createRandom(99);
  return samples.map((one) => one * volume + (random.next() - 0.5) * 2 * noise);
}

/** 存成 WAV 的内容。 */
export function toWav(samples: Float32Array): Buffer {
  const wav = Buffer.alloc(44 + samples.length * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples.length * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples.length * 2, 40);
  for (const [index, one] of samples.entries()) {
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, one)) * 32_767), 44 + index * 2);
  }
  return wav;
}
