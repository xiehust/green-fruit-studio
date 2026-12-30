import { seeded } from './math.ts';
import type { Part } from './track.ts';

/** 一个部件的三角形：每个点的位置和法线各 3 个数，每三个点一个三角。 */
export interface Mesh {
  points: Float32Array;
  normals: Float32Array;
  corners: Uint16Array;
}

type Point = [number, number, number];

/** 圆的分成多少份。人很多，份数多了画得慢，再多也看不出来。 */
const ROUND = 18;
const RINGS = 10;

export function meshOf({ shape, size: [width, height, depth] }: Part): Mesh {
  switch (shape) {
    case 'box':
      return flat(boxFaces(width / 2, height / 2, depth / 2));
    case 'wedge':
      return flat(wedgeFaces(width / 2, height / 2, depth / 2));
    case 'ball':
      return around(
        ringsOfBall().map(([r, y]) => [r, y, r, y]),
        width / 2,
        height / 2,
        depth / 2,
      );
    case 'capsule':
      return around(ringsOfCapsule(width / 2, height), 1, 1, 1);
    case 'cylinder':
      return around(
        [
          [0, 0.5, 0, 1],
          [0.5, 0.5, 0, 1],
          [0.5, 0.5, 1, 0],
          [0.5, -0.5, 1, 0],
          [0.5, -0.5, 0, -1],
          [0, -0.5, 0, -1],
        ],
        width,
        height,
        width,
      );
    case 'cone':
      return around(
        [
          [0, 0.5, 0.9, 0.4],
          [0.5, -0.5, 0.9, 0.4],
          [0.5, -0.5, 0, -1],
          [0, -0.5, 0, -1],
        ],
        width,
        height,
        width,
      );
    case 'rock':
      return flat(rockFaces(width / 2, height / 2, depth / 2));
  }
}

/** 每一圈：离轴多远、多高，法线往外多少、往上多少。 */
type Ring = [radius: number, up: number, out: number, rise: number];
const ringsOfBall = (): [number, number][] =>
  Array.from({ length: RINGS + 1 }, (_, index) => {
    const angle = Math.PI / 2 - (Math.PI * index) / RINGS;
    return [Math.cos(angle), Math.sin(angle)];
  });
/** 中间是筒，两头是半个球。height 是两个球心之间多长。 */
const ringsOfCapsule = (radius: number, height: number): Ring[] =>
  Array.from({ length: RINGS + 2 }, (_, index) => {
    const isTop = index <= RINGS / 2;
    const step = isTop ? index : index - 1;
    const angle = Math.PI / 2 - (Math.PI * step) / RINGS;
    const [out, rise] = [Math.cos(angle), Math.sin(angle)];
    return [out * radius, rise * radius + (isTop ? height / 2 : -height / 2), out, rise];
  });

/** 一圈一圈接起来。 */
function around(rings: readonly Ring[], x: number, y: number, z: number): Mesh {
  const points: number[] = [];
  const normals: number[] = [];
  const corners: number[] = [];
  for (const [radius, up, out, rise] of rings) {
    for (let index = 0; index <= ROUND; index += 1) {
      const angle = (2 * Math.PI * index) / ROUND;
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      points.push(radius * cos * x, up * y, radius * sin * z);
      const normal: Point = [(out * cos) / x, rise / y, (out * sin) / z];
      const size = Math.hypot(...normal) || 1;
      normals.push(normal[0] / size, normal[1] / size, normal[2] / size);
    }
  }
  const wide = ROUND + 1;
  for (let ring = 0; ring < rings.length - 1; ring += 1) {
    for (let index = 0; index < ROUND; index += 1) {
      const a = ring * wide + index;
      corners.push(a, a + 1, a + wide, a + 1, a + wide + 1, a + wide);
    }
  }
  return pack(points, normals, corners);
}

const boxFaces = (x: number, y: number, z: number): Point[][] => [
  [
    [x, -y, -z],
    [x, y, -z],
    [x, y, z],
    [x, -y, z],
  ],
  [
    [-x, -y, z],
    [-x, y, z],
    [-x, y, -z],
    [-x, -y, -z],
  ],
  [
    [-x, y, -z],
    [-x, y, z],
    [x, y, z],
    [x, y, -z],
  ],
  [
    [-x, -y, z],
    [-x, -y, -z],
    [x, -y, -z],
    [x, -y, z],
  ],
  [
    [-x, -y, z],
    [x, -y, z],
    [x, y, z],
    [-x, y, z],
  ],
  [
    [x, -y, -z],
    [-x, -y, -z],
    [-x, y, -z],
    [x, y, -z],
  ],
];
/** 高的一头在 +x 那边。 */
const wedgeFaces = (x: number, y: number, z: number): Point[][] => [
  [
    [x, -y, -z],
    [x, y, -z],
    [x, y, z],
    [x, -y, z],
  ],
  [
    [-x, -y, -z],
    [-x, -y, z],
    [x, y, z],
    [x, y, -z],
  ],
  [
    [-x, -y, z],
    [-x, -y, -z],
    [x, -y, -z],
    [x, -y, z],
  ],
  [
    [-x, -y, z],
    [x, -y, z],
    [x, y, z],
  ],
  [
    [x, -y, -z],
    [-x, -y, -z],
    [x, y, -z],
  ],
];
/** 有棱有角的一块：八棱的柱子，每个角都挪一点。大小一样的，样子也一样。 */
function rockFaces(x: number, y: number, z: number): Point[][] {
  const random = seeded(Math.round((x * 3 + y * 7 + z * 11) * 1000));
  const sides = 7;
  const levels: [number, number][] = [
    [-1, 0.95],
    [-0.1, 1],
    [0.62, 0.72],
    [1, 0.3],
  ];
  const rings = levels.map(([up, wide]) =>
    Array.from({ length: sides }, (_, index): Point => {
      const angle = (2 * Math.PI * (index + random() * 0.5)) / sides;
      const far = wide * (0.8 + random() * 0.25);
      return [
        Math.cos(angle) * far * x,
        (up - (up > 0 ? random() * 0.16 : 0)) * y,
        Math.sin(angle) * far * z,
      ];
    }),
  );
  const faces: Point[][] = [];
  for (let level = 0; level < rings.length - 1; level += 1) {
    const [low = [], high = []] = [rings[level], rings[level + 1]];
    for (let index = 0; index < sides; index += 1) {
      const next = (index + 1) % sides;
      const [a, b, c, d] = [low[index], low[next], high[next], high[index]] as [
        Point,
        Point,
        Point,
        Point,
      ];
      faces.push([a, d, c], [a, c, b]);
    }
  }
  faces.push([...(rings.at(-1) ?? [])].reverse());
  return faces;
}

/** 每个面一个法线，所以看得出棱角。 */
function flat(faces: readonly Point[][]): Mesh {
  const points: number[] = [];
  const normals: number[] = [];
  const corners: number[] = [];
  for (const face of faces) {
    const [a, b, c] = face as [Point, Point, Point];
    const [u, v] = [b, c].map((one) => [one[0] - a[0], one[1] - a[1], one[2] - a[2]]) as [
      Point,
      Point,
    ];
    const normal: Point = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ];
    const size = Math.hypot(...normal) || 1;
    const first = points.length / 3;
    for (const point of face) {
      points.push(...point);
      normals.push(normal[0] / size, normal[1] / size, normal[2] / size);
    }
    for (let index = 1; index < face.length - 1; index += 1) {
      corners.push(first, first + index, first + index + 1);
    }
  }
  return pack(points, normals, corners);
}
const pack = (points: number[], normals: number[], corners: number[]): Mesh => ({
  points: new Float32Array(points),
  normals: new Float32Array(normals),
  corners: new Uint16Array(corners),
});
