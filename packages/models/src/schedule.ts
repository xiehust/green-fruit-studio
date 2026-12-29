import { layOutLines, type TimeSpan } from '@green-fruit/shared';
import type { LineSnapshot, ShotSnapshot } from './snapshot.ts';

/** 时间从生成段开头算起。 */
export interface ScheduledLine extends LineSnapshot, TimeSpan {}

export interface ScheduledShot {
  shot: ShotSnapshot;
  startMs: number;
  endMs: number;
  lines: ScheduledLine[];
  /** 装下全部台词至少要多长。没有台词时为 0。 */
  neededMs: number;
}

/**
 * 把镜头首尾相接，把每个镜头的台词从头依次排开。台词放不下时照样排，由检查报告。台词怎么排和整集预演、成片
 * 是同一份规则，所以画面里的口型对得上。
 */
export function scheduleLines(shots: ShotSnapshot[]): ScheduledShot[] {
  let shotStart = 0;
  return shots.map((shot) => {
    const startMs = shotStart;
    shotStart += shot.durationMs;
    const { lines: spans, neededMs } = layOutLines(
      startMs,
      shot.lines.map((line) => line.durationMs),
    );
    const lines = shot.lines.map((line, index) => ({ ...line, ...(spans[index] as TimeSpan) }));
    return { shot, startMs, endMs: shotStart, lines, neededMs };
  });
}
