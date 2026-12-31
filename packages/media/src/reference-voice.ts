import { splitBySpeaker, type TimeSpan } from '@green-fruit/shared';
import { measureLoudness, readSamples } from './audio-video.ts';
import { spokenIn } from './location-sound.ts';
import { writeWav } from './wav.ts';

/*
 * 角色的标准音，和照它重说之后接成一条，见 ADR 0031。
 */

/** 和模型出来的声音一样。10 秒的写成 Base64 不到 1 MB，表单装得下。 */
const REFERENCE_RATE = 32_000;
/** 两头和两句之间各留这么久的安静，单位毫秒。 */
const PAD_MS = 250;
/** 统一成这么响，每个角色的标准音听起来一样。 */
const REFERENCE_LUFS = -18;
const REFERENCE_PEAK = 10 ** (-1 / 20);

/** 把几段录音去掉头尾的安静、依次接起来，统一响度，存成 WAV。返回多长；一点声音都没有时是 0。 */
export async function joinVoice(
  paths: readonly string[],
  output: string,
  signal?: AbortSignal,
): Promise<{ durationMs: number }> {
  const indexOf = (ms: number) => Math.round((ms * REFERENCE_RATE) / 1000);
  const pad = new Float32Array(indexOf(PAD_MS));
  const parts: Float32Array[] = [pad];
  for (const path of paths) {
    const samples = await readSamples(path, REFERENCE_RATE, { signal });
    const spoken = spokenIn(samples, REFERENCE_RATE);
    const [first, last] = [spoken[0], spoken.at(-1)];
    if (first && last) parts.push(samples.slice(indexOf(first.startMs), indexOf(last.endMs)), pad);
  }
  if (parts.length === 1) return { durationMs: 0 };
  const joined = new Float32Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  const format = { rate: REFERENCE_RATE, channels: 1 };
  await writeWav(output, joined, format);
  const loudness = await measureLoudness(['-protocol_whitelist', 'file', '-i', output], signal);
  if (loudness === null) return { durationMs: 0 };
  const peak = joined.reduce((most, one) => Math.max(most, Math.abs(one)), 0);
  const gain = Math.min(10 ** ((REFERENCE_LUFS - loudness) / 20), REFERENCE_PEAK / peak);
  await writeWav(
    output,
    joined.map((one) => one * gain),
    format,
  );
  return { durationMs: Math.round((joined.length * 1000) / REFERENCE_RATE) };
}

const RATE = 48_000;
const CHANNELS = 2;
/** 换人的地方两边重叠着渐变这么久。空隙比它短时跟着变短。 */
const SWITCH_MS = 120;

/**
 * 几个人各照自己的标准音说了一遍，每人一条，取各自说话的那几段接起来：在两句之间的空隙里换。lines 是全部台词，按
 * 先后；pathOf 给出一个人的那一条。
 */
export async function composeVoices(
  lines: readonly (TimeSpan & { speakerId: string })[],
  pathOf: ReadonlyMap<string, string>,
  output: string,
  signal?: AbortSignal,
): Promise<void> {
  const voices = new Map<string, Float32Array>();
  for (const [speakerId, path] of pathOf) {
    voices.set(speakerId, await readSamples(path, RATE, { signal, channels: CHANNELS }));
  }
  const length = Math.max(0, ...[...voices.values()].map((samples) => samples.length));
  const totalMs = (length / CHANNELS / RATE) * 1000;
  const parts = splitBySpeaker(lines, totalMs);
  const mixed = new Float32Array(length);
  for (const [index, { speakerId, startMs, endMs }] of parts.entries()) {
    const samples = voices.get(speakerId);
    if (!samples) throw new Error('少了一个人的声音，接不起来');
    const before = index === 0 ? 0 : switchMs(lines, startMs);
    const after = index === parts.length - 1 ? 0 : switchMs(lines, endMs);
    const [from, to] = [startMs - before / 2, endMs + after / 2];
    const last = Math.min(length / CHANNELS, Math.ceil((to * RATE) / 1000));
    for (let frame = Math.max(0, Math.floor((from * RATE) / 1000)); frame < last; frame += 1) {
      const atMs = (frame * 1000) / RATE;
      const fadeIn = before > 0 ? clamp((atMs - from) / before) : 1;
      const fadeOut = after > 0 ? clamp((to - atMs) / after) : 1;
      // 两边的现场声不一样，照正弦渐变，合起来一直一样响。
      const gain = Math.sin((Math.min(fadeIn, fadeOut) * Math.PI) / 2);
      for (let at = frame * CHANNELS; at < (frame + 1) * CHANNELS; at += 1) {
        mixed[at] = (mixed[at] ?? 0) + (samples[at] ?? 0) * gain;
      }
    }
  }
  await writeWav(output, mixed, { rate: RATE, channels: CHANNELS });
}

const clamp = (value: number) => Math.max(0, Math.min(1, value));

/** 在 atMs 换人时，前后的空隙够渐变多久。 */
function switchMs(lines: readonly TimeSpan[], atMs: number): number {
  const before = Math.max(0, ...lines.flatMap(({ endMs }) => (endMs <= atMs ? endMs : [])));
  const after = Math.min(
    Number.POSITIVE_INFINITY,
    ...lines.flatMap(({ startMs }) => (startMs >= atMs ? startMs : [])),
  );
  return Math.max(4, Math.min(SWITCH_MS, after - before));
}
