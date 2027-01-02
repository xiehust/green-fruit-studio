import { mediaUrl } from '@green-fruit/shared';

/** 一句话画几根竖线。 */
export const BARS = 56;

const known = new Map<string, Promise<number[]>>();

/** 声音的大小，从头到尾分成 bars 份，每份 0 到 1。读过的记着，同一个文件不会变。 */
export function peaksOf(mediaId: string, bars = BARS): Promise<number[]> {
  const key = `${mediaId}/${bars}`;
  const peaks = known.get(key) ?? read(mediaId, bars);
  known.set(key, peaks);
  // 没读到时下次再试。
  peaks.catch(() => known.delete(key));
  return peaks;
}

async function read(mediaId: string, bars: number): Promise<number[]> {
  const response = await fetch(mediaUrl(mediaId));
  if (!response.ok) throw new Error('没有读到声音');
  // 只用来算大小，不播放，所以低的采样率就够。
  const context = new OfflineAudioContext(1, 1, 8000);
  const audio = await context.decodeAudioData(await response.arrayBuffer());
  return toPeaks(audio.getChannelData(0), bars);
}

export function toPeaks(samples: Float32Array, bars: number): number[] {
  const size = Math.max(1, Math.floor(samples.length / bars));
  const peaks = Array.from({ length: bars }, (_, bar) => {
    let peak = 0;
    for (let at = bar * size; at < Math.min((bar + 1) * size, samples.length); at += 1) {
      peak = Math.max(peak, Math.abs(samples[at] ?? 0));
    }
    return peak;
  });
  const loudest = Math.max(...peaks);
  // 几乎没有声音的照实画成一条线，不放大。
  return loudest < 0.02 ? peaks : peaks.map((peak) => peak / loudest);
}
