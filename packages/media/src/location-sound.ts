import { writeFile } from 'node:fs/promises';
import { measureLoudness, readSamples } from './audio-video.ts';

/*
 * 现场声和环境声的准备，见 ADR 0030：从锁着录音的视频里量出哪几段在说话；做好之后把这几段去掉，只留下补出来的；环境
 * 声统一响度。
 */

const RATE = 48_000;
const CHANNELS = 2;
/** 量说话的时候用的采样，够分得清有没有声音。 */
const LISTEN_RATE = 16_000;

/** 比这轻就是没有声音，满幅的几分之几，约 -45 分贝。 */
const SILENT = 10 ** (-45 / 20);
/** 整段都轻的，照最响的地方再放低。 */
const SILENT_SHARE = 0.008;
/** 空这么久才算没有在说话。字和字中间比这短。 */
const GAP_MS = 300;
/** 比这短的一下，例如编码留下的“嗒”，不是说话。 */
const BLIP_MS = 60;

interface Span {
  startMs: number;
  endMs: number;
}

/** 哪几段有声音。只能用在除了人声就是静音的声音上，例如锁着录音的视频。 */
export async function findSpoken(path: string, signal?: AbortSignal): Promise<Span[]> {
  return spokenIn(await readSamples(path, LISTEN_RATE, { signal }), LISTEN_RATE);
}

/** 和 findSpoken 一样，用已经读出来的采样。 */
export function spokenIn(samples: Float32Array, rate: number): Span[] {
  const peak = samples.reduce((most, one) => Math.max(most, Math.abs(one)), 0);
  const limit = Math.min(SILENT, peak * SILENT_SHARE);
  if (peak < SILENT) return [];
  const spans: Span[] = [];
  const msAt = (index: number) => (index * 1000) / rate;
  for (const [index, one] of samples.entries()) {
    if (Math.abs(one) < limit) continue;
    const last = spans.at(-1);
    if (last && msAt(index) - last.endMs < GAP_MS) last.endMs = msAt(index + 1);
    else spans.push({ startMs: msAt(index), endMs: msAt(index + 1) });
  }
  return spans
    .filter(({ startMs, endMs }) => endMs - startMs >= BLIP_MS)
    .map(({ startMs, endMs }) => ({ startMs: Math.floor(startMs), endMs: Math.ceil(endMs) }));
}

/** 去掉人声时，两头渐变多久。渐变在人声外面，所以人声一点也不会留下。 */
const EDGE_MS = 60;

/** 只留下补出来的：kept 里的都是原来的人声，叠到配音下面会听到两遍，所以去掉。 */
export async function keepOnlyField(
  path: string,
  output: string,
  kept: readonly Span[],
  signal?: AbortSignal,
): Promise<void> {
  const samples = await readSamples(path, RATE, { signal, channels: CHANNELS });
  muteSpans(samples, kept);
  await writeWav(output, samples);
}

/** 直接改 samples，两个声道交错放，每秒 48000 个。 */
export function muteSpans(samples: Float32Array, kept: readonly Span[]) {
  const frames = samples.length / CHANNELS;
  const edge = (EDGE_MS * RATE) / 1000;
  for (const { startMs, endMs } of kept) {
    const [from, to] = [(startMs * RATE) / 1000, (endMs * RATE) / 1000];
    const last = Math.min(frames, Math.ceil(to + edge));
    for (let index = Math.max(0, Math.floor(from - edge)); index < last; index += 1) {
      const away = index < from ? from - index : index > to ? index - to : 0;
      for (let channel = 0; channel < CHANNELS; channel += 1) {
        const at = index * CHANNELS + channel;
        samples[at] = (samples[at] ?? 0) * Math.min(1, away / edge);
      }
    }
  }
}

/** 环境声统一到这么响，比说话轻十几分贝。 */
const BED_LUFS = -28;
/** 统一之后最响的地方也不超过这么多，免得一声响雷盖过说话。 */
const BED_PEAK = 10 ** (-6 / 20);
/** 开头和结尾常常有一点渐变，切掉这么多。 */
const BED_TRIM_MS = 300;

/** 环境声：切掉两头，统一响度。全是静音的返回 false。 */
export async function prepareBed(
  path: string,
  output: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const all = await readSamples(path, RATE, { signal, channels: CHANNELS });
  const cut = ((BED_TRIM_MS * RATE) / 1000) * CHANNELS;
  const samples = all.length > cut * 4 ? all.slice(cut, all.length - cut) : all;
  // 量的是要放的那一份：一个声道的分到两边之后，会响 3 分贝。
  await writeWav(output, samples);
  const loudness = await measureLoudness(['-protocol_whitelist', 'file', '-i', output], signal);
  if (loudness === null) return false;
  const peak = samples.reduce((most, one) => Math.max(most, Math.abs(one)), 0);
  const gain = Math.min(10 ** ((BED_LUFS - loudness) / 20), BED_PEAK / peak);
  await writeWav(
    output,
    samples.map((one) => one * gain),
  );
  return true;
}

/** 16 位的 WAV，两个声道。 */
async function writeWav(output: string, samples: Float32Array) {
  const header = Buffer.alloc(44);
  const bytes = samples.length * 2;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * CHANNELS * 2, 28);
  header.writeUInt16LE(CHANNELS * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(bytes, 40);
  const body = Int16Array.from(samples, (one) =>
    Math.round(Math.max(-1, Math.min(1, one)) * 32_767),
  );
  await writeFile(output, Buffer.concat([header, Buffer.from(body.buffer)]));
}
