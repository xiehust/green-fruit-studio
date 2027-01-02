import { random } from '../../apps/worker/art/svg.ts';
import { toWav } from '../../test/support/voice.ts';

/** 截图里的波形：程序合成的说话声和一首起伏像歌的声音。不用任何人的录音。 */
const RATE = 16_000;

/** 换成要的采样率，单声道 16 位。 */
export function resample(samples: Float32Array, rate: number, durationMs: number): Buffer {
  const wanted = Math.round((durationMs * rate) / 1000);
  const wav = toWav(
    Float32Array.from({ length: wanted }, (_, at) => {
      const from = Math.floor((at * RATE) / rate);
      return samples[from] ?? 0;
    }),
  );
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  return wav;
}

const SCALE = [0, 2, 4, 7, 9, 12, 14, 16];

/** 前奏、主歌、副歌一段比一段响，每一拍都听得出。seed 不同，旋律和轻重就不同。 */
export function singing(seconds: number, seed: number): Buffer {
  const next = random(seed);
  const samples = new Float32Array(Math.round(seconds * RATE));
  const beat = 60 / 76;
  for (let start = 0; start < seconds; start += beat / 2) {
    const part = start / seconds;
    const loud = part < 0.1 ? 0.12 : part < 0.5 ? 0.26 : part < 0.92 ? 0.5 : 0.16;
    const isRest = next() < 0.14;
    const pitch = 220 * 2 ** ((SCALE[Math.floor(next() * SCALE.length)] as number) / 12);
    const length = beat * (0.45 + next() * 0.5);
    const peak = isRest ? 0.03 : loud * (0.55 + next() * 0.45);
    for (let index = 0; index < length * RATE; index += 1) {
      const at = Math.round(start * RATE) + index;
      if (at >= samples.length) break;
      const time = index / RATE;
      const shape = Math.min(1, time / 0.03) * Math.exp(-time * 2.2);
      const tone =
        Math.sin(2 * Math.PI * pitch * time) + 0.4 * Math.sin(4 * Math.PI * pitch * time);
      samples[at] = (samples[at] ?? 0) + peak * shape * tone * 0.7;
    }
  }
  return toWav(samples.map((one) => Math.max(-0.98, Math.min(0.98, one))));
}
