import { distance } from './math.ts';
import { cameraOf } from './render.ts';
import type { Track } from './track.ts';
import { FPS, type ShotSpan } from './vocabulary.ts';

/** 镜头开头或结尾的样子，用来写成话：光有参考视频，模型有时不切镜。 */
export interface View {
  /** 离地多高，米。 */
  height: number;
  /** 从哪一边拍，度，和代码里的 angle 一样。 */
  angle: number;
  /** 看着的地方，画面从上到下装得下多少米。 */
  span: number;
}
/** 每个镜头开头和结尾各是什么样，中间看着的地方一共走了多远。 */
export interface ShotViews {
  start: View;
  end: View;
  /** 米。跟着人走的才大。 */
  travel: number;
}

const round = (value: number) => Math.round(value * 100) / 100;

export function viewsOf(track: Track, shots: readonly ShotSpan[]): ShotViews[] {
  const at = (frame: number): View => {
    const { at: eye, look, view } = cameraOf(track, frame);
    const long = 2 * distance(eye, look) * Math.tan((view * Math.PI) / 360);
    return {
      height: round(eye[1]),
      angle: Math.round((Math.atan2(eye[0] - look[0], eye[2] - look[2]) * 180) / Math.PI),
      span: round(track.aspect >= 1 ? long / track.aspect : long),
    };
  };
  return shots.map(({ start, end }) => {
    const [first, last] = [Math.round(start * FPS), Math.round(end * FPS) - 1];
    const [from, to] = [cameraOf(track, first).look, cameraOf(track, last).look];
    return {
      start: at(first),
      end: at(last),
      travel: round(Math.hypot(to[0] - from[0], to[2] - from[2])),
    };
  });
}
