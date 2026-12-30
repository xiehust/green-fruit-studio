import { type Camera, cameraOf, type Extra, NUMBERS, type Track } from '@green-fruit/previz';

/** 自己转着看时，从哪一边、多高、多远看。 */
export interface Orbit {
  /** 从哪一边，度：0 是正面，90 在右边。 */
  angle: number;
  /** 从多高往下看，度。 */
  tilt: number;
  /** 1 是正好看得到全部。 */
  zoom: number;
}
export const VIEWPOINTS = {
  camera: { label: '镜头里看到的', orbit: null },
  front: { label: '从正面看', orbit: { angle: 0, tilt: 12, zoom: 1 } },
  right: { label: '从右边看', orbit: { angle: 90, tilt: 12, zoom: 1 } },
  back: { label: '从背后看', orbit: { angle: 180, tilt: 12, zoom: 1 } },
  left: { label: '从左边看', orbit: { angle: 270, tilt: 12, zoom: 1 } },
  top: { label: '从上面看', orbit: { angle: 0, tilt: 88, zoom: 1 } },
} as const satisfies Record<string, { label: string; orbit: Orbit | null }>;
export type Viewpoint = keyof typeof VIEWPOINTS;

/** 会动的东西和机位到过的地方，转着看时都要看得到。 */
export function areaOf(track: Track): { middle: [number, number, number]; radius: number } {
  const low = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const high = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  const include = (list: Float32Array, step: number) => {
    for (let at = 0; at < list.length; at += step) {
      for (const [side, axis] of [
        [0, 0],
        [1, 2],
      ] as const) {
        const value = list[at + axis] ?? 0;
        low[side] = Math.min(low[side] ?? 0, value);
        high[side] = Math.max(high[side] ?? 0, value);
      }
    }
  };
  include(track.motion, NUMBERS);
  include(track.camera, NUMBERS);
  const [lx = 0, lz = 0] = low;
  const [hx = 0, hz = 0] = high;
  return {
    middle: [(lx + hx) / 2, 1, (lz + hz) / 2],
    radius: Math.max(3, Math.hypot(hx - lx, hz - lz) / 2 + 1),
  };
}

const radians = (degrees: number) => (degrees * Math.PI) / 180;
const VIEW = 50;
export function orbitCamera(track: Track, { angle, tilt, zoom }: Orbit): Camera {
  const { middle, radius } = areaOf(track);
  const far = (radius / Math.sin(radians(VIEW) / 2) / zoom) * 1.15;
  const flat = Math.cos(radians(tilt)) * far;
  return {
    look: middle,
    at: [
      middle[0] + Math.sin(radians(angle)) * flat,
      middle[1] + Math.sin(radians(tilt)) * far,
      middle[2] + Math.cos(radians(angle)) * flat,
    ],
    roll: 0,
    view: VIEW,
  };
}

const MARK = 0x3f74c9;
/** 把机位画出来：一个小盒子朝着它看的地方，和它走过的路。 */
export function cameraMarks(track: Track, frame: number): Extra[] {
  const { at, look } = cameraOf(track, frame);
  const line = [look[0] - at[0], look[1] - at[1], look[2] - at[2]] as const;
  const far = Math.hypot(...line) || 1;
  const way = line.map((one) => one / far) as [number, number, number];
  // 朝上的锥子转到朝着镜头看的方向，和引擎里的 pointUpTo 是同一个算法。
  const size = Math.sqrt(Math.max(1e-6, (1 + way[1]) * 2));
  const turn = [way[2] / size, 0, -way[0] / size, size / 2];
  const along = (by: number) => at.map((one, axis) => one + (way[axis] ?? 0) * by);
  const path = Array.from({ length: Math.ceil(track.frames / 6) }, (_, index): Extra => {
    const spot = cameraOf(track, index * 6).at;
    return {
      part: { shape: 'ball', size: [0.07, 0.07, 0.07], color: MARK },
      numbers: [...spot, 0, 0, 0, 1, 1],
    };
  });
  return [
    {
      part: { shape: 'box', size: [0.26, 0.4, 0.2], color: MARK },
      numbers: [...at, ...turn, 1],
    },
    // 尖的一头在镜头上，开口朝着看的地方。
    {
      part: { shape: 'cone', size: [0.36, -0.4, 0], color: MARK },
      numbers: [...along(0.38), ...turn, 1],
    },
    ...path,
  ];
}
