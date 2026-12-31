import { levelAt } from './level.ts';
import type { BedPass, EpisodeTimeline, LevelPoint, TimelineShot, TimeSpan } from './timeline.ts';

/*
 * 环境声怎样铺，见 ADR 0030。按地点铺：接着的几个镜头在同一个地点就一直放，不从头来；一条只有十几秒，首尾重叠着循环。
 * 音量全写成折线，预览和导出都照着它放。
 */

/** 循环时前一遍的结尾和后一遍的开头重叠这么久。很短的重叠四分之一。 */
const LOOP_FADE_MS = 1500;
/** 换地点时两边重叠这么久，开头和结尾也用它渐强、渐弱。 */
const PLACE_FADE_MS = 250;
/** 镜头自己有打斗声、环境声的，再轻这么多，约 7 分贝。 */
const UNDER_OWN_SOUND = 0.45;
/** 一段渐变取这么多个点。两遍的能量加起来不变，所以不是直线。 */
const FADE_STEPS = 12;

const round = (level: number) => Math.round(level * 10_000) / 10_000;

/** timeline 是裁好、换好声音的。volume 0 到 100。 */
export function layBeds(
  { beds = [], scenes, shots, durationMs }: EpisodeTimeline,
  volume: number,
): BedPass[] {
  if (volume === 0 || beds.length === 0) return [];
  const placeOf = new Map(scenes.map(({ sceneId, locationId }) => [sceneId, locationId]));
  const runs: { locationId: string | undefined; shots: TimelineShot[] }[] = [];
  for (const shot of shots) {
    const locationId = placeOf.get(shot.sceneId);
    const last = runs.at(-1);
    if (last && last.locationId === locationId) last.shots.push(shot);
    else runs.push({ locationId, shots: [shot] });
  }
  const hush = hushOf(shots);
  return runs.flatMap(({ locationId, shots: own }) => {
    const bed = beds.find((one) => one.locationId === locationId);
    const [first, last] = [own[0], own.at(-1)];
    if (!bed || !first || !last) return [];
    // 往两边各多放一半，和隔壁的重叠；整集的两头没有隔壁。
    const span = {
      startMs: Math.max(0, first.startMs - PLACE_FADE_MS / 2),
      endMs: Math.min(durationMs, last.endMs + PLACE_FADE_MS / 2),
    };
    return passesOf(span, bed.durationMs).map(({ fades, ...pass }) => ({
      mediaId: bed.mediaId,
      ...pass,
      levels: levelsOf(pass, [...fades, fadeIn(span.startMs), fadeOut(span.endMs), hush], volume),
      shotIds: own
        .filter(({ startMs, endMs }) => startMs < pass.endMs && endMs > pass.startMs)
        .map(({ shotId }) => shotId),
    }));
  });
}

/** 从头循环到尾，每一遍几时开始、放到几时，和前后重叠的渐变。 */
function passesOf({ startMs, endMs }: TimeSpan, bedMs: number) {
  const fadeMs = Math.min(LOOP_FADE_MS, bedMs / 4);
  const passes: (TimeSpan & { fades: LevelPoint[][] })[] = [];
  for (let from = startMs; from < endMs; from += bedMs - fadeMs) {
    const to = from + bedMs;
    // 前一遍就能放到底，不用再接。
    if ((passes.at(-1)?.endMs ?? 0) >= endMs) break;
    passes.push({
      startMs: Math.round(from),
      endMs: Math.round(Math.min(to, endMs)),
      fades: [
        ...(passes.length > 0 ? [fadeIn(from, fadeMs)] : []),
        ...(to < endMs ? [fadeOut(to, fadeMs)] : []),
      ],
    });
  }
  return passes;
}

/** 照正弦渐强、照余弦渐弱，重叠的两遍合起来一直一样响。 */
const steps = Array.from({ length: FADE_STEPS + 1 }, (_, index) => index / FADE_STEPS);
const fadeIn = (fromMs: number, lengthMs = PLACE_FADE_MS): LevelPoint[] =>
  steps.map((at) => ({ atMs: fromMs + at * lengthMs, level: Math.sin((at * Math.PI) / 2) }));
const fadeOut = (toMs: number, lengthMs = PLACE_FADE_MS): LevelPoint[] =>
  steps.map((at) => ({
    atMs: toMs - lengthMs + at * lengthMs,
    level: Math.cos((at * Math.PI) / 2),
  }));

/** 镜头自己有声音的地方轻一些。 */
function hushOf(shots: readonly TimelineShot[]): LevelPoint[] {
  const points: LevelPoint[] = [];
  let level = 1;
  for (const { startMs, lines, picture } of shots) {
    const hasOwn = lines.length === 0 && picture.kind === 'video' && picture.soundId !== null;
    const next = hasOwn ? UNDER_OWN_SOUND : 1;
    if (next === level) continue;
    points.push(
      { atMs: startMs - PLACE_FADE_MS / 2, level },
      { atMs: startMs + PLACE_FADE_MS / 2, level: next },
    );
    level = next;
  }
  return points.toSorted((a, b) => a.atMs - b.atMs);
}

/** 几条折线乘在一起，只留这一遍里面的。 */
function levelsOf(
  { startMs, endMs }: TimeSpan,
  lines: readonly LevelPoint[][],
  volume: number,
): LevelPoint[] {
  const times = [startMs, endMs, ...lines.flat().map(({ atMs }) => atMs)];
  return [...new Set(times.map(Math.round))]
    .filter((atMs) => atMs >= startMs && atMs <= endMs)
    .sort((a, b) => a - b)
    .map((atMs) => ({
      atMs,
      level: round(lines.reduce((level, line) => level * levelAt(line, atMs), volume / 100)),
    }));
}
