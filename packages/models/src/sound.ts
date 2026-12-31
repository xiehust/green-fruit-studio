import type { AspectRatio, StyleType } from '@green-fruit/shared';

/*
 * 现场声和环境声，见 ADR 0030。现场声给拍好的视频重做声音，画面全部保留；环境声拍一段没有人的空镜头，只要它的声音。
 */

/** 交给任务的快照。执行时只读它。 */
export interface SoundInput {
  /** 给人看的名称：环境声写是哪个地点的，现场声是空的，用镜头编号说。 */
  title: string;
  /** 要有的声音，用英文写。现场声每个镜头一段，环境声只有一段。 */
  sounds: string[];
  /** 给哪个视频做现场声。环境声没有。 */
  source: { jobId: string; mediaId: string; durationMs: number } | null;
  /** 和视频的同名，后台用同一套步骤。imageIds 是地点的参考图，现场声用视频里的一帧，所以是空的。 */
  request: {
    prompt: string;
    durationSeconds: number;
    aspectRatio: AspectRatio;
    imageIds: string[];
    seed?: number;
  };
  /** 只有模拟的才看，这里总是 success。 */
  scenario: string;
}

/** 能做现场声的模型怎样写提示词。不能做的模型没有这一项。 */
export interface SoundSpec {
  /** 环境声拍多少秒。 */
  bedSeconds: number;
  writeField(scene: { sounds: readonly string[]; styleType: StyleType }): string;
  writeBed(place: { sound: string; aspectRatio: AspectRatio; styleType: StyleType }): string;
}

/** 说话之前、之后各多留这么久不重做，免得切掉气口和尾音。 */
const KEPT_BEFORE_MS = 80;
const KEPT_AFTER_MS = 120;

/** 说话的几段，连同前后多留的。挨着的连成一段。 */
export function keptSpans(
  spoken: readonly { startMs: number; endMs: number }[],
): { startMs: number; endMs: number }[] {
  const spans: { startMs: number; endMs: number }[] = [];
  for (const { startMs, endMs } of spoken) {
    const [from, to] = [Math.max(0, startMs - KEPT_BEFORE_MS), endMs + KEPT_AFTER_MS];
    const last = spans.at(-1);
    if (last && from <= last.endMs) last.endMs = Math.max(last.endMs, to);
    else spans.push({ startMs: from, endMs: to });
  }
  return spans;
}

/** 空着的地方加起来至少这么久，才值得补。 */
export const GAPS_MIN_MS = 300;
export function gapsMs(
  spoken: readonly { startMs: number; endMs: number }[],
  totalMs: number,
): number {
  const kept = keptSpans(spoken).reduce(
    (sum, { startMs, endMs }) => sum + Math.max(0, Math.min(endMs, totalMs) - startMs),
    0,
  );
  return Math.max(0, totalMs - kept);
}

/** 除了英文还有别的文字。写进提示词会被念出来。 */
export const isEnglish = (text: string): boolean => !/[^\P{L}\p{Script=Latin}]/u.test(text);

/**
 * 现场声过没过期：写的声音后来改了。两边都理掉空白再比。环境声也用它，只有一段。
 */
export const isSoundStale = (then: readonly string[], now: readonly string[]): boolean =>
  then.map((one) => one.trim()).join('\n') !== now.map((one) => one.trim()).join('\n');
