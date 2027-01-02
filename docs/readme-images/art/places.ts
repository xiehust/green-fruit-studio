import {
  at,
  blur,
  ellipse,
  group,
  line,
  linear,
  path,
  radial,
  random,
  rectangle,
} from '../../../apps/worker/art/svg.ts';
import { halo, mist, reflection } from './light.ts';

/** 截图用的示例作品《灯渡》里的地点，1920×1080。每张都由程序画出，同样的种子画出来都一样。 */

export const WIDTH = 1920;
export const HEIGHT = 1080;

function sky(moonX: number, moonY: number, moonR: number, horizon: number, seed = 5): string {
  const next = random(seed);
  const air = linear([
    [0, '#070b2a'],
    [0.38, '#14205c'],
    [0.72, '#3a4a94'],
    [1, '#8f86bd'],
  ]);
  const face = radial(
    [
      [0, '#fffdf0'],
      [0.7, '#fdf1cf'],
      [1, '#f3dca6'],
    ],
    [0.42, 0.4, 0.62],
  );
  const stars = Array.from({ length: 190 }, () => {
    const [x, y, size] = [next() * WIDTH, next() ** 1.5 * horizon * 0.82, next()];
    return ellipse(x, y, 0.6 + size * 1.5, 0.6 + size * 1.5, '#e9eeff', {
      opacity: 0.25 + next() * 0.7,
    });
  }).join('');
  const spots = [
    [-0.3, -0.25, 0.24],
    [0.22, 0.1, 0.3],
    [-0.1, 0.42, 0.16],
    [0.38, -0.36, 0.13],
  ]
    .map(([x = 0, y = 0, r = 0]) =>
      ellipse(moonX + x * moonR, moonY + y * moonR, r * moonR, r * moonR * 0.85, '#e6cf9d', {
        opacity: 0.26,
        ...blur(8),
      }),
    )
    .join('');
  return [
    air.defs,
    face.defs,
    rectangle(0, 0, WIDTH, horizon + 4, air.fill),
    stars,
    halo(moonX, moonY, moonR * 6.5, '#8fa6ff', 0.55),
    halo(moonX, moonY, moonR * 2.3, '#fff0c8', 0.75),
    ellipse(moonX, moonY, moonR, moonR, face.fill),
    spots,
    mist(horizon * 0.25, horizon * 0.5, '#aab4ec', 0.34, seed),
  ].join('');
}

function ridge(base: number, tall: number, color: string, seed: number, step = 120): string {
  const next = random(seed);
  const points: [number, number][] = [];
  for (let x = -step; x <= WIDTH + step; x += step) {
    points.push([x + (next() - 0.5) * step * 0.5, base - tall * (0.35 + next() * 0.65)]);
  }
  const first = points[0] as [number, number];
  let d = `M${first[0]},${base + 60} L${first[0]},${first[1]}`;
  for (let index = 1; index < points.length; index += 1) {
    const [x0, y0] = points[index - 1] as [number, number];
    const [x1, y1] = points[index] as [number, number];
    const middle = (x0 + x1) / 2;
    d += ` C${middle},${y0} ${middle},${y1} ${x1},${y1}`;
  }
  return path(`${d} L${WIDTH + step * 2},${base + 60}Z`, color);
}

/** 河边的木楼：翘起的瓦顶，亮着的格子窗。原点在屋脚正中，宽 200，朝正面。 */
function house(seed: number, floors: number): string {
  const next = random(seed);
  const wall = linear([
    [0, '#2a2447'],
    [1, '#171433'],
  ]);
  const glow = linear([
    [0, '#ffe7a8'],
    [0.55, '#ffb454'],
    [1, '#e8762f'],
  ]);
  const roof = linear([
    [0, '#39376a'],
    [1, '#15132f'],
  ]);
  const parts = [wall.defs, glow.defs, roof.defs];
  const tall = 74;
  for (let floor = 0; floor < floors; floor += 1) {
    const half = 88 - floor * 13;
    const foot = -floor * (tall + 24);
    parts.push(rectangle(-half, foot - tall, half * 2, tall, wall.fill));
    const count = floor === 0 ? 4 : 3;
    const width = (half * 2 - 20) / count;
    for (let index = 0; index < count; index += 1) {
      const x = -half + 10 + index * width;
      const isLit = next() > 0.22;
      parts.push(
        rectangle(x + 3, foot - tall + 14, width - 6, tall - 26, isLit ? glow.fill : '#1d1a3c', {
          opacity: isLit ? 0.78 + next() * 0.22 : 1,
        }),
        ...[0.25, 0.5, 0.75].map((part) =>
          line(`M${x + 3 + (width - 6) * part},${foot - tall + 14} v${tall - 26}`, '#3b1d22', 1.6),
        ),
        line(`M${x + 3},${foot - tall + 30} h${width - 6}`, '#3b1d22', 1.6),
      );
    }
    const eave = half + 34;
    const top = foot - tall;
    parts.push(
      path(
        `M${-eave},${top - 14} C${-eave + 22},${top + 3} ${-half},${top + 4} ${-half + 20},${top + 5} L${half - 20},${top + 5} C${half},${top + 4} ${eave - 22},${top + 3} ${eave},${top - 14} C${eave - 36},${top - 8} ${half - 26},${top - 24} ${half - 40},${top - 40} L${-half + 40},${top - 40} C${-half + 26},${top - 24} ${-eave + 36},${top - 8} ${-eave},${top - 14}Z`,
        roof.fill,
      ),
      line(
        `M${-eave + 8},${top - 11} C${-half},${top - 6} ${-half + 20},${top - 4} 0,${top - 4} C${half - 20},${top - 4} ${half},${top - 6} ${eave - 8},${top - 11}`,
        '#ffc27a',
        2.2,
        { opacity: 0.5 },
      ),
    );
    // 檐下挂的红灯笼。
    for (const x of [-eave + 20, eave - 20]) {
      parts.push(
        line(`M${x},${top - 4} v12`, '#1a1020', 1.6),
        ellipse(x, top + 18, 9, 11, '#ff6a3c'),
        ellipse(x, top + 18, 5, 8, '#ffd08a'),
        halo(x, top + 18, 46, '#ff7a3a', 0.6),
      );
    }
  }
  return parts.join('');
}

/** 三个桥洞的石拱桥，原点在中间的水面上，宽 760。 */
function bridge(): string {
  const stone = linear([
    [0, '#4d4a7e'],
    [0.4, '#2c2a58'],
    [1, '#151434'],
  ]);
  const posts = Array.from({ length: 23 }, (_, index) => {
    const x = -352 + index * 32;
    const y = -150 * Math.cos((x / 380) * (Math.PI / 2)) - 22;
    return rectangle(x - 3, y - 28, 6, 30, '#3a3869') + ellipse(x, y - 30, 5, 5, '#4d4a7e');
  }).join('');
  const rail = (offset: number) =>
    Array.from({ length: 39 }, (_, index) => {
      const x = -380 + index * 20;
      return `${index ? 'L' : 'M'}${x},${-150 * Math.cos((x / 380) * (Math.PI / 2)) - 22 + offset}`;
    }).join(' ');
  return [
    stone.defs,
    path(
      'M-400,10 L-400,-18 C-250,-60 -160,-172 0,-172 C160,-172 250,-60 400,-18 L400,10 L330,10 C330,-44 232,-44 232,10 L122,10 C122,-130 -122,-130 -122,10 L-232,10 C-232,-44 -330,-44 -330,10Z',
      stone.fill,
    ),
    line('M-122,10 C-122,-130 122,-130 122,10', '#6a67a4', 5, { opacity: 0.6 }),
    line('M232,10 C232,-44 330,-44 330,10 M-330,10 C-330,-44 -232,-44 -232,10', '#6a67a4', 4, {
      opacity: 0.5,
    }),
    posts,
    line(rail(-24), '#56538b', 5),
    line(rail(-10), '#3a3869', 3),
  ].join('');
}

/** 一盏莲花纸灯，原点在水线，宽大约 120。 */
export function lotus(): string {
  const petal = linear(
    [
      [0, '#ff8f6b'],
      [0.45, '#ffc078'],
      [1, '#fff0bd'],
    ],
    [0, 0, 0, 1],
  );
  const back = linear([
    [0, '#e0607a'],
    [1, '#ffb46a'],
  ]);
  const one = (turn: number, tall: number, wide: number, fill: string, opacity = 1) =>
    path(
      `M0,4 C${-wide},${-tall * 0.35} ${-wide * 0.72},${-tall * 0.8} 0,${-tall} C${wide * 0.72},${-tall * 0.8} ${wide},${-tall * 0.35} 0,4Z`,
      fill,
      {
        transform: `rotate(${turn})`,
        opacity,
        stroke: '#fff3cf',
        'stroke-width': 0.8,
        'stroke-opacity': 0.55,
      },
    );
  return [
    petal.defs,
    back.defs,
    ...[-40, -14, 14, 40].map((turn) => one(turn, 62, 20, back.fill, 0.92)),
    halo(0, -30, 62, '#fff2b8', 0.95),
    ellipse(0, -34, 5, 13, '#fffbe2'),
    ...[-76, 76, -52, 52, -26, 26, 0].map((turn) =>
      one(turn, turn === 0 ? 46 : 52, 19, petal.fill, 0.9),
    ),
    ellipse(0, 3, 46, 7, '#3c5b4c', { opacity: 0.85 }),
  ].join('');
}

/** 漂在水上的灯：灯、光晕和水里的影子。 */
export function floating(x: number, y: number, scale: number, lamp = lotus()): string {
  return [
    halo(x, y - 26 * scale, 190 * scale, '#ff9a48', 0.62),
    group(
      { opacity: 0.55, ...blur(scale > 1 ? 8 : 4) },
      at(x, y + 5 * scale, scale, group({ transform: 'scale(1,-1.25)' }, lamp)),
    ),
    at(x, y, scale, lamp),
    ellipse(x, y + 14 * scale, 74 * scale, 8 * scale, '#ffc27a', {
      opacity: 0.34,
      style: 'mix-blend-mode:screen',
      ...blur(4),
    }),
  ].join('');
}

function fleet(seed: number, count: number, from: number, to: number): string {
  const next = random(seed);
  const lamp = lotus();
  return Array.from({ length: count }, () => {
    const depth = next() ** 1.7;
    return { x: 40 + next() * (WIDTH - 80), y: from + depth * (to - from), depth };
  })
    .sort((one, other) => one.y - other.y)
    .map(({ x, y, depth }) => floating(x, y, 0.13 + depth * 0.62, lamp))
    .join('');
}

/** 放灯节的渡口：满河纸灯，石桥，两岸的木楼。lamps 是河上有多少盏灯。 */
export function ferry({ lamps = 62, seed = 11 } = {}): string {
  const horizon = 590;
  const left = [
    [70, 1.5, 3, 1],
    [300, 1.22, 2, 2],
    [492, 1, 3, 3],
    [640, 0.8, 2, 4],
  ] as const;
  const right = [
    [1850, 1.55, 3, 5],
    [1610, 1.25, 2, 6],
    [1420, 1, 3, 7],
    [1280, 0.78, 2, 8],
  ] as const;
  const upper = [
    sky(1130, 190, 74, horizon),
    ridge(horizon, 300, '#4b5298', 21, 210),
    mist(horizon - 210, 190, '#c3bfe9', 0.55, 7),
    ridge(horizon, 190, '#2e3474', 9, 170),
    mist(horizon - 120, 150, '#b9b2e2', 0.6, 9),
    ridge(horizon, 92, '#1b1f52', 14, 120),
    at(960, horizon, 0.74, bridge()),
    ...[...left, ...right]
      .toReversed()
      .map(([x, scale, floors, which]) => at(x, horizon + 6, scale, house(which, floors))),
    halo(200, horizon - 90, 520, '#ff8f45', 0.3),
    halo(1740, horizon - 90, 520, '#ff8f45', 0.3),
    mist(horizon - 70, 90, '#ffcfa4', 0.28, 4),
  ].join('');
  return [
    reflection(upper, horizon),
    mist(horizon - 24, 74, '#d9cdf0', 0.5, 12),
    fleet(seed, lamps, horizon + 14, 1010),
  ].join('');
}

/** 一丛芦苇。 */
function reeds(seed: number, x: number, base: number, count: number, tall: number, color: string) {
  const next = random(seed);
  return Array.from({ length: count }, () => {
    const [dx, height, lean] = [
      (next() - 0.5) * 340,
      tall * (0.55 + next() * 0.6),
      (next() - 0.4) * 130,
    ];
    const [from, top] = [x + dx, base - height];
    const tip = from + lean;
    return (
      line(
        `M${from},${base} C${from},${base - height * 0.5} ${tip - lean * 0.4},${top + 40} ${tip},${top}`,
        color,
        3.4,
      ) +
      path(
        `M${tip - 2},${top + 34} C${tip - 12},${top - 8} ${tip + 2},${top - 44} ${tip + 12},${top - 62} C${tip + 16},${top - 30} ${tip + 12},${top + 6} ${tip + 2},${top + 34}Z`,
        color,
      )
    );
  }).join('');
}

/** 废渡口：芦苇荡里一条旧木船，月亮很大。 */
export function marsh({ boat = true, fireflies = 46 } = {}): string {
  const horizon = 640;
  const next = random(77);
  const upper = [
    sky(1210, 330, 150, horizon, 8),
    ridge(horizon, 170, '#353d80', 31, 230),
    mist(horizon - 190, 210, '#c9cdf3', 0.62, 17),
    ridge(horizon, 70, '#20265c', 33, 150),
    ...[120, 420, 760, 1500, 1800].map((x, index) =>
      group({ opacity: 0.9 }, reeds(40 + index, x, horizon + 8, 26, 170, '#1a2050')),
    ),
  ].join('');
  return [
    reflection(upper, horizon, { strength: 26, dark: 0.34, seed: 8 }),
    mist(horizon - 50, 150, '#d3d8fa', 0.55, 23),
    boat ? at(1120, 842, 1.25, oldBoat()) : '',
    reeds(61, 90, 1120, 34, 560, '#0a0e2b'),
    reeds(62, 380, 1150, 22, 400, '#0c1132'),
    reeds(63, 1800, 1120, 34, 600, '#0a0e2b'),
    ...Array.from({ length: fireflies }, () => {
      const [x, y, size] = [next() * WIDTH, 380 + next() * 620, 2 + next() * 3];
      return (
        halo(x, y, size * 9, '#e6ff9a', 0.7) + ellipse(x, y, size * 0.7, size * 0.7, '#f9ffe0')
      );
    }),
  ].join('');
}

/** 旧木船，原点在船中间的水线。 */
export function oldBoat(): string {
  const wood = linear([
    [0, '#6a5a6e'],
    [0.5, '#3b3048'],
    [1, '#191530'],
  ]);
  return [
    wood.defs,
    ellipse(0, 8, 340, 18, '#050823', { opacity: 0.6, ...blur(8) }),
    path(
      'M-352,-72 C-300,-40 -180,-30 0,-30 C180,-30 290,-42 366,-96 C350,-30 300,10 210,12 L-220,12 C-300,10 -340,-26 -352,-72Z',
      wood.fill,
    ),
    line('M-350,-70 C-300,-38 -180,-28 0,-28 C180,-28 290,-40 364,-94', '#a79ac0', 5, {
      opacity: 0.8,
    }),
    line('M-322,-34 C-200,-8 180,-6 318,-46', '#15112a', 3, { opacity: 0.7 }),
    line('M-290,-12 C-180,6 170,6 280,-22', '#15112a', 3, { opacity: 0.6 }),
    ...[-170, -20, 140].map((x) => rectangle(x - 22, -40, 44, 12, '#524565')),
  ].join('');
}
