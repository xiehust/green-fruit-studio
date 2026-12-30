import { axesOf } from './filming.ts';
import { dot, radians, subtract, type Vec } from './math.ts';
import { cameraOf } from './render.ts';
import { NUMBERS, type Track } from './track.ts';
import { FPS } from './vocabulary.ts';

/** 隔几帧看一次。 */
const STEP = 3;
/** 不在画面里不到这么久的不说。 */
const SHORT = 0.35;

/**
 * 看得出来的毛病，写给 agent：谁什么时候不在画面里，镜头钻到地下或者贴着人，两个人叠在一起。都只是提醒，也可能是故意的。
 */
export function checkFraming(track: Track): string[] {
  const { parts, people, frames, motion, aspect } = track;
  const notes: string[] = [];
  const moving = parts.filter(({ fixed }) => !fixed);
  /** 每个人的头和胸口是会动的部件里的第几个，先后见 evaluate.ts。 */
  const own = people.map((_, person) => moving.findIndex((part) => part.person === person));
  const at = (frame: number, part: number): Vec => {
    const start = (frame * moving.length + part) * NUMBERS;
    return [motion[start] ?? 0, motion[start + 1] ?? 0, motion[start + 2] ?? 0];
  };
  const missing = people.map(() => [] as number[]);
  const tooNear = new Set<string>();
  const low: number[] = [];
  const merged = new Map<string, number>();
  for (let frame = 0; frame < frames; frame += STEP) {
    const camera = cameraOf(track, frame);
    const { right, up, front } = axesOf(camera);
    const half = Math.tan(radians(camera.view) / 2);
    const [wide, tall] = aspect >= 1 ? [half, half / aspect] : [half * aspect, half];
    if (camera.at[1] < 0.02) low.push(frame);
    for (const [person, first] of own.entries()) {
      const seen = [first, first + 3].some((part) => {
        const line = subtract(at(frame, part), camera.at);
        const far = dot(line, front);
        if (far < 0.05) return false;
        return Math.abs(dot(line, right)) < far * wide && Math.abs(dot(line, up)) < far * tall;
      });
      if (!seen) missing[person]?.push(frame);
      const chest = at(frame, first + 3);
      const name = people[person]?.name ?? '';
      if (Math.hypot(...subtract(chest, camera.at)) < 0.35) tooNear.add(name);
      for (let other = person + 1; other < own.length; other += 1) {
        const apart = Math.hypot(...subtract(chest, at(frame, (own[other] ?? 0) + 3)));
        const pair = `${name}和${people[other]?.name}`;
        if (apart < 0.22 && !merged.has(pair)) merged.set(pair, frame);
      }
    }
  }
  for (const [person, list] of missing.entries()) {
    const spans = spansOf(list).filter(([from, to]) => to - from >= SHORT);
    if (spans.length === 0) continue;
    const when = spans.map(([from, to]) => `${from}～${to}`).join('、');
    notes.push(`${people[person]?.name}在 ${when} 秒不在画面里`);
  }
  if (low.length > 0)
    notes.push(`镜头在 ${spansOf(low)[0]?.[0]} 秒低到地面以下，把 height 写高一点`);
  if (tooNear.size > 0) notes.push(`镜头几乎贴在${[...tooNear].join('、')}身上，离远一点`);
  for (const [pair, frame] of merged) {
    notes.push(`${pair}在 ${toSeconds(frame)} 秒叠在一起了，离开一点`);
  }
  return notes;
}

const toSeconds = (frame: number) => Math.round((frame / FPS) * 10) / 10;
/** 挨着的几帧合成一段，单位是秒。 */
function spansOf(list: readonly number[]): [number, number][] {
  const spans: [number, number][] = [];
  let start = list[0];
  for (const [index, frame] of list.entries()) {
    if (list[index + 1] === frame + STEP || start === undefined) continue;
    spans.push([toSeconds(start), toSeconds(frame + STEP)]);
    start = list[index + 1];
  }
  return spans;
}
