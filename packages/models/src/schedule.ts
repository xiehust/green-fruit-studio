import { SPEECH_GAP_MS, SPEECH_LEAD_MS, SPEECH_TAIL_MS } from '@green-fruit/shared';
import type { LineSnapshot, ShotSnapshot } from './snapshot.ts';

export interface ScheduledLine extends LineSnapshot {
  /** 从生成段开头算起。 */
  startMs: number;
  endMs: number;
}

export interface ScheduledShot {
  shot: ShotSnapshot;
  startMs: number;
  endMs: number;
  lines: ScheduledLine[];
  /** 装下全部台词至少要多长。没有台词时为 0。 */
  neededMs: number;
}

/** 把镜头首尾相接，把每个镜头的台词从头依次排开。台词放不下时照样排，由检查报告。 */
export function scheduleLines(shots: ShotSnapshot[]): ScheduledShot[] {
  let shotStart = 0;
  return shots.map((shot) => {
    const startMs = shotStart;
    shotStart += shot.durationMs;
    let next = startMs + SPEECH_LEAD_MS;
    const lines = shot.lines.map((line) => {
      const scheduled = { ...line, startMs: next, endMs: next + line.durationMs };
      next = scheduled.endMs + SPEECH_GAP_MS;
      return scheduled;
    });
    const last = lines.at(-1);
    const neededMs = last ? last.endMs + SPEECH_TAIL_MS - startMs : 0;
    return { shot, startMs, endMs: shotStart, lines, neededMs };
  });
}
