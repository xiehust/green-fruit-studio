import type { LineSnapshot, ShotSnapshot } from './snapshot.ts';

/** 每个镜头开口前、两句之间和说完之后留的空隙，避免一切镜就开口或话没说完就切走。 */
const LEAD_MS = 300;
const GAP_MS = 300;
const TAIL_MS = 200;

/** 正常语速每秒约 4.5 个字，标点也算时间。没有配音时用它估计。 */
const CHARACTERS_PER_SECOND = 4.5;

export function estimateSpeechMs(text: string): number {
  const characters = [...text.replace(/\s/g, '')].length;
  return Math.ceil((characters / CHARACTERS_PER_SECOND) * 10) * 100;
}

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
    let next = startMs + LEAD_MS;
    const lines = shot.lines.map((line) => {
      const scheduled = { ...line, startMs: next, endMs: next + line.durationMs };
      next = scheduled.endMs + GAP_MS;
      return scheduled;
    });
    const last = lines.at(-1);
    const neededMs = last ? last.endMs + TAIL_MS - startMs : 0;
    return { shot, startMs, endMs: shotStart, lines, neededMs };
  });
}
