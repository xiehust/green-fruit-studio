import type { LevelPoint } from './timeline.ts';

/** 折线在这一刻是多少。没有点时一直是 1；头尾之外的，照最近的那个点。 */
export function levelAt(points: readonly LevelPoint[], atMs: number): number {
  const next = points.findIndex((one) => one.atMs > atMs);
  const after = points[next === -1 ? points.length - 1 : next];
  const before = points[next === -1 ? points.length - 1 : next - 1];
  if (!after) return 1;
  if (!before || before === after) return after.level;
  const progress = (atMs - before.atMs) / (after.atMs - before.atMs);
  return before.level + (after.level - before.level) * progress;
}
