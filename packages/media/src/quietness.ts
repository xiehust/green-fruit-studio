import type { TimeSpan } from '@green-fruit/shared';
import { readSamples } from './audio-video.ts';

/*
 * 说话比标准音轻多少，见 ADR 0031。画面里嘴张得很小的，重说出来可能变成耳语：字都对，但是没有音高，轻得多。
 */

const RATE = 16_000;
const FRAME = RATE / 20;
/** 比平均再低这么多的是停顿，不算进去，和量响度的标准一样。 */
const GATE = 0.1;
/** 一点声音都没有时写这么多。 */
const SILENT_DB = 99;

/** 正在说话的时候平均有多响，单位分贝。 */
function levelOf(samples: Float32Array): number {
  const powers = Array.from({ length: Math.ceil(samples.length / FRAME) }, (_, index) => {
    const frame = samples.subarray(index * FRAME, (index + 1) * FRAME);
    return frame.reduce((sum, one) => sum + one * one, 0) / frame.length;
  });
  const mean = (all: readonly number[]) => all.reduce((sum, one) => sum + one, 0) / all.length;
  const least = mean(powers) * GATE;
  return 10 * Math.log10(mean(powers.filter((one) => one > least)));
}

/** 每一句各比标准音轻多少分贝，更响的是负数。 */
export async function measureQuietness(
  path: string,
  reference: string,
  spans: readonly TimeSpan[],
  signal?: AbortSignal,
): Promise<number[]> {
  const read = (file: string) => readSamples(file, RATE, { signal, cleans: true });
  const [samples, normal] = [await read(path), levelOf(await read(reference))];
  const indexOf = (ms: number) => Math.round((ms * RATE) / 1000);
  return spans.map(({ startMs, endMs }) => {
    const gap = normal - levelOf(samples.subarray(indexOf(startMs), indexOf(endMs)));
    return Number.isNaN(gap) ? SILENT_DB : Math.min(SILENT_DB, Math.round(gap));
  });
}
