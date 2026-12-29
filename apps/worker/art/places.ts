import {
  between,
  blur,
  ellipse,
  group,
  LIGHT,
  lerp,
  line,
  linear,
  type Point,
  path,
  picture,
  polygon,
  radial,
  random,
  rectangle,
  SHADE,
  type Stop,
  segment,
  tag,
  text,
} from './svg.ts';

/** 地点图。坐标都按画面大小的比例写，V 是远处的消失点，近处的线都指向它。 */

const pick = <T>(list: readonly T[], part: number) => list[Math.floor(part * list.length)] as T;
const NIGHT_LIGHTS = ['#ffcf7a', '#8fc2ff', '#ff9f6b', '#fff1c9', '#7fe0d0'];

function rain(width: number, height: number, count: number): string {
  const next = random(2);
  const drops = Array.from({ length: count }, () => {
    const [x, y] = [next() * width * 1.2, next() * height * 1.1 - height * 0.1];
    const length = 24 + next() * 90;
    return segment(
      [x, y],
      [x - length * 0.13, y + length],
      '#d6e6ff',
      0.8 + next() * 1.8,
      0.06 + next() * 0.3,
    );
  });
  return group({ 'stroke-linecap': 'round' }, ...drops);
}

interface City {
  from: number;
  to: number;
  base: number;
  low: number;
  high: number;
  fill: string;
  lit?: string;
  /** 亮灯的窗户占多少。 */
  density?: number;
  seed: number;
}
function city({ from, to, base, low, high, fill, lit = '#ffd58a', density = 0, seed }: City) {
  const next = random(seed);
  const parts: string[] = [];
  for (let x = from; x < to; ) {
    const [width, height] = [34 + next() * 64, low + next() * (high - low)];
    parts.push(rectangle(x, base - height, width, height + 4, fill));
    if (density > 0) {
      for (let row = base - height + 12; row < base - 10; row += 15) {
        for (let column = x + 7; column < x + width - 8; column += 12) {
          if (next() > density) continue;
          const color = next() < 0.8 ? lit : '#a9cbff';
          parts.push(rectangle(column, row, 5, 7, color, { opacity: 0.35 + next() * 0.6 }));
        }
      }
    }
    x += width + next() * 7;
  }
  return parts.join('');
}

/** 雨夜的旧站台：铁皮顶棚、站灯、售货机、站名牌、木长椅和积水。 */
export function station(): string {
  const [w, h] = [1280, 1600];
  const V: Point = [w * 0.68, h * 0.53];
  const near = (x: number, y: number): Point => [x * w, y * h];
  const sky = linear([
    [0, '#060b1c'],
    [0.42, '#132648'],
    [0.56, '#35568a'],
    [1, '#0b1428'],
  ]);
  const floor = linear([
    [0, '#3a4d70'],
    [0.35, '#26354f'],
    [1, '#141d30'],
  ]);
  const roof = linear([
    [0, '#0a101f'],
    [1, '#1c2740'],
  ]);
  const glow = radial([
    [0, '#fff0c4', 0.95],
    [0.18, '#ffd480', 0.62],
    [0.5, '#ffb04d', 0.2],
    [1, '#ff9a3c', 0],
  ]);
  const cone = linear([
    [0, '#ffe2a0', 0.42],
    [1, '#ffd27a', 0],
  ]);
  const rail = linear([
    [0, '#8fb0dd', 0.1],
    [1, '#a9c4ea', 0.75],
  ]);
  const wood = linear([
    [0, '#8a6242'],
    [1, '#4a3428'],
  ]);

  const track = [
    polygon([V, near(0.86, 1), near(1.6, 1), near(1.6, 0.54)], '#0c1526'),
    ...[1, 1.22].map((x) => polygon([V, near(x, 1), near(x + 0.018, 1)], rail.fill)),
  ];
  const ground = [
    polygon([V, near(0.86, 1), near(-0.4, 1), near(-0.4, 0.64)], floor.fill),
    polygon([V, near(0.86, 1), near(0.93, 1)], '#070d1a'),
    polygon([V, near(0.68, 1), near(0.77, 1)], '#e0ad3a', { opacity: 0.8 }),
    polygon([V, near(0.835, 1), near(0.86, 1)], '#dfe8f6', { opacity: 0.55 }),
    ...Array.from({ length: 10 }, (_, index) => {
      const part = 1 - 1 / (1 + (index + 1) * 0.36);
      const [from, to] = [near(-0.4, 1), near(0.86, 1)].map((end) => between(end, V, part));
      return segment(from as Point, to as Point, '#0b1324', 3.4 * (1 - part) + 0.4, 0.5);
    }),
  ];
  const canopy = [
    polygon([V, near(0.98, -0.02), near(-0.4, -0.02), near(-0.4, 0.36)], roof.fill),
    ...Array.from({ length: 9 }, (_, index) => {
      const part = 1 - 1 / (1 + index * 0.42);
      const [from, to] = [near(-0.4, 0.36), near(0.98, -0.02)].map((end) => between(end, V, part));
      return segment(from as Point, to as Point, '#33456b', 12 * (1 - part) + 1, 0.6);
    }),
    segment(V, near(0.98, -0.02), '#5a77ab', 5, 0.7),
    polygon([near(-0.4, 0.36), V, near(-0.4, 0.64)], '#17233c'),
  ];

  // 自动售货机靠着后墙，冷白的光落在地上。
  const [mx, my] = between(near(-0.02, 0.63), V, 0.2);
  const [mw, mh] = [104, 196];
  const machine = [
    rectangle(mx, my - mh, mw, mh * 1.04, '#a93c46', { rx: 5 }),
    rectangle(mx + mw, my - mh + 6, 12, mh * 0.98, '#6d2430'),
    rectangle(mx + 7, my - mh * 0.94, mw - 14, mh * 0.56, '#e6f4ff', { rx: 3 }),
    ...[0, 1, 2].flatMap((row) =>
      [0, 1, 2, 3, 4].map((column) =>
        rectangle(
          mx + 13 + column * 16.5,
          my - mh * 0.9 + row * mh * 0.175,
          10,
          mh * 0.12,
          pick(
            ['#e2574c', '#3f8ae0', '#48b27a', '#f0b43c', '#7a5bd0'],
            ((row * 2 + column) % 5) / 5,
          ),
          { rx: 2 },
        ),
      ),
    ),
    rectangle(mx + 12, my - mh * 0.24, mw - 24, mh * 0.12, '#3a1820', { rx: 3 }),
    ellipse(mx + mw / 2, my - mh * 0.6, mw * 1.5, mh * 0.85, '#bfe3ff', {
      opacity: 0.2,
      ...blur(50),
      ...LIGHT,
    }),
    rectangle(mx + 4, my + mh * 0.06, mw * 0.9, mh * 0.8, '#bfe0ff', {
      opacity: 0.22,
      ...blur(14),
      ...LIGHT,
    }),
  ];

  const pillars = [0.72, 0.52, 0.2].map((part) => {
    const bottom = between(near(0.16, 0.95), V, part);
    const top = between(near(0.16, 0.06), V, part);
    const width = w * 0.062 * (1 - part);
    const height = bottom[1] - top[1];
    const x = bottom[0] - width / 2;
    return [
      rectangle(x, top[1], width, height, '#22314f'),
      rectangle(x + width * 0.68, top[1], width * 0.32, height, '#f2c477', {
        opacity: part < 0.6 ? 0.34 : 0.16,
      }),
      ...[0.3, 0.62].map((down) =>
        rectangle(x - width * 0.12, top[1] + height * down, width * 1.24, width * 0.16, '#1a2742'),
      ),
    ].join('');
  });

  const [sx, sy, sw] = [w * 0.575, h * 0.3, w * 0.19];
  const sign = [
    segment([sx + sw * 0.18, sy - h * 0.09], [sx + sw * 0.18, sy], '#5a77ab', 3),
    segment([sx + sw * 0.82, sy - h * 0.06], [sx + sw * 0.82, sy], '#5a77ab', 3),
    rectangle(sx, sy, sw, sw * 0.36, '#f3f7ff', { rx: 4 }),
    rectangle(sx, sy + sw * 0.27, sw, sw * 0.045, '#2f6fd6'),
    text('栀子站', sx + sw / 2, sy + sw * 0.21, sw * 0.18, '#1b2a47'),
  ];

  // 木长椅，靠背朝后墙。
  const bench = [
    ellipse(w * 0.36, h * 0.795, 190, 14, '#050914', { opacity: 0.55, ...blur(8) }),
    ...[0, 26].map((y) => rectangle(w * 0.24, h * 0.7 + y, 310, 18, wood.fill, { rx: 3 })),
    rectangle(w * 0.225, h * 0.742, 350, 20, '#a87a52', { rx: 3 }),
    rectangle(w * 0.225, h * 0.7545, 350, 7, '#3b2a22'),
    ...[0.245, 0.475].map((x) => rectangle(w * x, h * 0.755, 12, 66, '#1b2438')),
    ...[0.245, 0.475].map((x) => rectangle(w * x, h * 0.69, 9, 90, '#1b2438')),
  ];

  const [lx, ly] = [w * 0.34, h * 0.285];
  const lamp = [
    segment([lx, ly - h * 0.12], [lx, ly], '#46608f', 5),
    polygon(
      [
        [lx - 32, ly + 14],
        [lx + 32, ly + 14],
        [lx + 14, ly - 12],
        [lx - 14, ly - 12],
      ],
      '#2a3a5c',
    ),
    polygon(
      [
        [lx - 28, ly + 14],
        [lx + 28, ly + 14],
        [lx + w * 0.36, h * 0.94],
        [lx - w * 0.34, h * 0.94],
      ],
      cone.fill,
      { ...blur(26), ...LIGHT },
    ),
    ellipse(lx, ly + 18, w * 0.42, w * 0.42, glow.fill, LIGHT),
    ellipse(lx, ly + 18, 27, 11, '#fffbe8'),
    ellipse(lx + w * 0.03, h * 0.87, w * 0.3, h * 0.045, '#ffcd7a', {
      opacity: 0.3,
      ...blur(26),
      ...LIGHT,
    }),
    rectangle(lx - 16, h * 0.8, 40, h * 0.2, '#ffe0a0', { opacity: 0.28, ...blur(14), ...LIGHT }),
  ];

  const next = random(41);
  const puddles = Array.from({ length: 26 }, () => {
    const part = next();
    const color = next() < 0.6 ? '#ffd996' : '#9cc3ff';
    return ellipse(
      next() * w * 0.66,
      lerp(h * 0.78, h * 0.99, part),
      (24 + next() * 80) * (0.5 + part),
      2 + part * 5,
      color,
      { opacity: 0.1 + next() * 0.22, ...LIGHT },
    );
  });

  return picture(
    w,
    h,
    [
      ...[sky, floor, roof, glow, cone, rail, wood].map(({ defs }) => defs),
      rectangle(0, 0, w, h, sky.fill),
      ellipse(w * 0.8, h * 0.53, w * 0.6, h * 0.09, '#5b84c4', { opacity: 0.35, ...blur(50) }),
      group(
        blur(2),
        city({
          from: w * 0.42,
          to: w * 1.05,
          base: V[1] + 8,
          low: h * 0.03,
          high: h * 0.15,
          fill: '#101c38',
          density: 0.32,
          seed: 4,
        }),
      ),
      ...track,
      ...ground,
      ...canopy,
      ...machine,
      ...pillars.slice(0, 2),
      ...sign,
      ...bench,
      // 最近的柱子在长椅前面。
      ...pillars.slice(2),
      ...lamp,
      ...puddles,
      rain(w, h, 210),
    ].join(''),
  );
}

/** 末班车厢：绿色长座、吊环，窗外是夜里的灯。 */
export function carriage(): string {
  const [w, h] = [1280, 1600];
  const V: Point = [w * 0.5, h * 0.47];
  const near = (x: number, y: number): Point => [x * w, y * h];
  const wall = linear([
    [0, '#2b3d4f'],
    [1, '#54708a'],
  ]);
  const floor = linear([
    [0, '#6d7f86'],
    [1, '#2a3640'],
  ]);
  const ceiling = linear([
    [0, '#dce9ec'],
    [1, '#a9bdc4'],
  ]);
  const glass = linear([
    [0, '#0d1b38'],
    [1, '#2a4a7d'],
  ]);
  const seat = linear([
    [0, '#3c927d'],
    [1, '#23685a'],
  ]);

  const side = (mirrored: boolean) => {
    const place = (x: number, y: number) => near(mirrored ? 1 - x : x, y);
    const deep = (from: Point, part: number) => between(from, V, part);
    const quad = (upper: Point, lower: Point, from: number, to: number) => [
      deep(upper, from),
      deep(upper, to),
      deep(lower, to),
      deep(lower, from),
    ];
    const [top, bottom] = [place(-0.3, 0.2), place(-0.3, 0.63)];
    const windows = [
      [0.06, 0.36],
      [0.4, 0.57],
      [0.6, 0.71],
      [0.73, 0.79],
    ] as const;
    const next = random(mirrored ? 14 : 5);
    const outside = windows.flatMap(([from, to]) => [
      polygon(quad(top, bottom, from, to), glass.fill, {
        stroke: '#c9d8de',
        'stroke-width': 11 * (1 - from),
        'stroke-linejoin': 'round',
      }),
      ...Array.from({ length: 11 }, () => {
        const part = lerp(from + 0.01, to - 0.01, next());
        const spot = between(deep(top, part), deep(bottom, part), 0.42 + next() * 0.5);
        const radius = (5 + next() * 15) * (1 - from);
        return ellipse(spot[0], spot[1], radius, radius, pick(NIGHT_LIGHTS, next()), {
          opacity: 0.7,
          ...blur(4),
        });
      }),
      // 玻璃上的反光。
      polygon(
        quad(
          between(top, bottom, 0.04),
          between(top, bottom, 0.3),
          lerp(from, to, 0.1),
          lerp(from, to, 0.55),
        ),
        '#cfe6ff',
        { opacity: 0.1 },
      ),
    ]);
    const [back, front, edge, lip] = [
      place(-0.3, 0.72),
      place(-0.3, 0.98),
      place(0.12, 1.06),
      place(0.12, 1.16),
    ];
    const rings = [0.12, 0.33, 0.49, 0.61, 0.7].flatMap((part) => {
      const [x, y] = deep(place(0.24, -0.02), part);
      const size = 1 - part;
      return [
        segment([x, y], [x, y + h * 0.085 * size], '#e7eef0', 9 * size),
        ellipse(x, y + h * 0.108 * size, w * 0.045 * size, h * 0.024 * size, 'none', {
          stroke: '#fff',
          'stroke-width': 12 * size,
        }),
      ];
    });
    const lamp = quad(place(0.36, -0.02), place(0.45, -0.02), 0, 0.82);
    return [
      polygon([place(-0.3, -0.02), V, place(-0.3, 1.02)], wall.fill),
      ...outside,
      polygon(quad(back, front, 0, 0.78), seat.fill),
      polygon(quad(front, edge, 0, 0.78), '#4fae97'),
      polygon(quad(edge, lip, 0, 0.78), '#1f5a4e'),
      ...[0.1, 0.3, 0.46, 0.58, 0.67].map((part) =>
        segment(deep(back, part), deep(front, part), '#1c5548', 5 * (1 - part), 0.7),
      ),
      ...rings,
      // 扶手杆。
      ...[0.3, 0.56].map((part) => {
        const [x, y] = deep(place(0.1, -0.02), part);
        const [, end] = deep(place(0.1, 1.08), part);
        return rectangle(x - 6 * (1 - part), y, 12 * (1 - part), end - y, '#c4d2d8');
      }),
      polygon(lamp, '#fff', blur(4)),
      polygon(lamp, '#eafcff', { opacity: 0.7, ...blur(26), ...LIGHT }),
    ].join('');
  };

  const [dw, dh] = [w * 0.15, h * 0.19];
  const door = [
    rectangle(V[0] - dw / 2, V[1] - dh * 0.44, dw, dh, '#5b7280'),
    rectangle(V[0] - dw * 0.3, V[1] - dh * 0.34, dw * 0.6, dh * 0.42, '#152747', { rx: 6 }),
    segment([V[0], V[1] + dh * 0.12], [V[0], V[1] + dh * 0.56], '#46596a', 3),
  ];
  return picture(
    w,
    h,
    [
      ...[wall, floor, ceiling, glass, seat].map(({ defs }) => defs),
      rectangle(0, 0, w, h, '#93a9b2'),
      polygon([near(-0.3, -0.02), near(1.3, -0.02), V], ceiling.fill),
      polygon([near(-0.4, 1.02), near(1.4, 1.02), V], floor.fill),
      side(false),
      side(true),
      ...door,
      ellipse(w * 0.5, h * 0.9, w * 0.16, h * 0.1, '#dff4fb', {
        opacity: 0.22,
        ...blur(50),
        ...LIGHT,
      }),
      rectangle(0, 0, w, h, '#12305a', { opacity: 0.3, ...SHADE }),
    ].join(''),
  );
}

/** 清晨的医院天台：晾着白床单，栏杆外是城市和刚升起的太阳。 */
export function rooftop(): string {
  const [w, h] = [1280, 1600];
  const horizon = h * 0.58;
  const sky = linear([
    [0, '#7fa9d6'],
    [0.3, '#f0bfae'],
    [0.52, '#ffd9a6'],
    [1, '#ffe7c2'],
  ]);
  const sun = radial([
    [0, '#fff6d6', 1],
    [0.25, '#ffdf9e', 0.6],
    [1, '#ffb878', 0],
  ]);
  const cloth = linear([
    [0, '#ffffff'],
    [1, '#f0dade'],
  ]);
  const floor = linear([
    [0, '#c3a3ab'],
    [1, '#75637c'],
  ]);
  const next = random(11);
  const clouds = Array.from({ length: 12 }, () =>
    ellipse(
      next() * w,
      h * 0.08 + next() * h * 0.34,
      120 + next() * 260,
      9 + next() * 22,
      '#fff1e2',
      { opacity: 0.25 + next() * 0.4, ...blur(14) },
    ),
  );
  const rail = horizon - h * 0.055;
  const fence = group(
    { stroke: '#5c5470' },
    segment([0, rail], [w, rail], '#5c5470', 8),
    segment([0, rail + h * 0.03], [w, rail + h * 0.03], '#5c5470', 4),
    ...Array.from({ length: 17 }, (_, index) =>
      segment([index * 80, rail], [index * 80, horizon + h * 0.025], '#5c5470', 5),
    ),
  );
  const top = h * 0.3;
  const sheet = (x: number, width: number, lean: number) => {
    const [drop, sway] = [h * 0.3, lean * width * 0.2];
    const edge = x + width;
    const fold = (part: number) => {
      const start = x + width * part;
      return line(
        `M${start},${top + 6} C${start + sway},${top + drop * 0.4} ${start + sway * 0.3},${top + drop * 0.7} ${start + sway * 1.2},${top + drop * 0.97}`,
        '#c9b6c4',
        16,
        { opacity: 0.42, ...blur(4) },
      );
    };
    return [
      path(
        `M${x},${top} L${edge},${top - 8} C${edge + sway},${top + drop * 0.35} ${edge + sway * 0.2},${top + drop * 0.7} ${edge + sway * 1.4},${top + drop} C${x + width * 0.7 + sway},${top + drop * 1.08} ${x + width * 0.4 + sway},${top + drop * 0.92} ${x + sway * 1.2},${top + drop} C${x + sway * 0.3},${top + drop * 0.6} ${x + sway},${top + drop * 0.3} ${x},${top} Z`,
        cloth.fill,
      ),
      ...[0.16, 0.36, 0.58, 0.8].map(fold),
      ...[0.06, 0.94].map((part) =>
        rectangle(x + width * part - 5, top - 14, 10, 26, '#e59a6b', { rx: 3 }),
      ),
    ].join('');
  };
  return picture(
    w,
    h,
    [
      ...[sky, sun, cloth, floor].map(({ defs }) => defs),
      rectangle(0, 0, w, h, sky.fill),
      ...clouds,
      ellipse(w * 0.62, horizon - h * 0.05, w * 0.62, w * 0.62, sun.fill, LIGHT),
      ellipse(w * 0.62, horizon - h * 0.06, w * 0.055, w * 0.055, '#fffbe9'),
      group(
        { opacity: 0.55 },
        city({
          from: -10,
          to: w,
          base: horizon,
          low: h * 0.05,
          high: h * 0.16,
          fill: '#b98a98',
          seed: 12,
        }),
      ),
      city({
        from: -10,
        to: w,
        base: horizon + h * 0.015,
        low: h * 0.02,
        high: h * 0.09,
        fill: '#7d6684',
        lit: '#ffe9b8',
        density: 0.12,
        seed: 13,
      }),
      rectangle(0, horizon + h * 0.012, w, h, floor.fill),
      // 地砖的缝和朝阳照过来的光。
      ...[0.64, 0.7, 0.78, 0.89].map((y) => segment([0, h * y], [w, h * y], '#8a7088', 3, 0.35)),
      ...[-0.9, -0.4, 0, 0.36, 0.68, 1, 1.4, 1.9].map((x) =>
        segment([w * lerp(0.62, x, 0.12), horizon + h * 0.012], [w * x, h], '#8a7088', 3, 0.35),
      ),
      polygon(
        [
          [w * 0.54, horizon + h * 0.012],
          [w * 0.7, horizon + h * 0.012],
          [w * 1.02, h],
          [w * 0.2, h],
        ],
        '#ffe2b4',
        { opacity: 0.4, ...blur(50), ...LIGHT },
      ),
      fence,
      segment([0, top + 6], [w, top - 26], '#6d6480', 4),
      sheet(-w * 0.06, w * 0.34, 1),
      sheet(w * 0.76, w * 0.32, -1),
    ].join(''),
    { vignette: 0.25 },
  );
}

const CONTAINERS: readonly [string, string][] = [
  ['#9a4a3c', '#6c3029'],
  ['#3f6480', '#2a465c'],
  ['#5a7b68', '#3d5748'],
  ['#a98549', '#785c30'],
  ['#77828a', '#525c64'],
];

/** 阴天清晨的货运码头：两侧的集装箱、龙门吊、灰色的江面和潮湿的水泥地。 */
export function dock(): string {
  const [w, h] = [1600, 1100];
  const V: Point = [w * 0.5, h * 0.47];
  const near = (x: number, y: number): Point => [x * w, y * h];
  const sky = linear([
    [0, '#a3b3c0'],
    [0.3, '#c8d2d9'],
    [0.47, '#e3e6e4'],
    [1, '#e3e6e4'],
  ]);
  const river = linear([
    [0, '#c3ced3'],
    [1, '#6f8794'],
  ]);
  const floor = linear([
    [0, '#8c9192'],
    [0.5, '#6b7173'],
    [1, '#474d51'],
  ]);
  const shade = (list: readonly Stop[]) => linear(list, [0, 0, 1, 0]);
  const dark = shade([
    [0, '#0d151c', 0.3],
    [1, '#0d151c', 0],
  ]);
  const next = random(6);

  const clouds = Array.from({ length: 16 }, () =>
    ellipse(
      next() * w,
      next() * h * 0.36,
      140 + next() * 280,
      14 + next() * 26,
      next() < 0.5 ? '#dfe5e8' : '#7f92a2',
      { opacity: 0.2 + next() * 0.25, ...blur(26) },
    ),
  );
  /** 龙门吊的剪影。 */
  const crane = (x: number, size: number, opacity: number) =>
    group(
      { transform: `translate(${x},${h * 0.5}) scale(${size})`, opacity, stroke: '#4c5c68' },
      line('M-60,0 L-46,-190 M46,-190 L60,0 M-54,-80 L54,-80 M-54,-80 L50,-140', '#4c5c68', 9),
      line(
        'M-190,-196 L230,-196 M-46,-190 L0,-270 L46,-190 M0,-270 L-180,-196 M0,-270 L215,-196',
        '#4c5c68',
        6,
      ),
      line('M150,-194 L150,-120', '#4c5c68', 3),
      rectangle(128, -120, 44, 18, '#4c5c68'),
    );

  const stack = (mirrored: boolean) => {
    const place = (x: number, y: number) => near(mirrored ? 1 - x : x, y);
    const levels = [1.08, 0.79, 0.5, 0.21];
    const rows: (readonly [number, number])[] = [
      [0, 0.4],
      [0.42, 0.62],
      [0.635, 0.755],
      [0.765, 0.84],
    ];
    const corner = (level: number, part: number) =>
      between(place(-0.16, levels[level] ?? 0), V, part);
    const parts: string[] = [];
    for (const [row, [from, to]] of rows.entries()) {
      // 越往里堆得越矮，留出天空。
      const tall = row === 0 ? 3 : row === 1 ? (mirrored ? 2 : 3) : 2;
      for (let level = 0; level < tall; level += 1) {
        const [light, deep] = pick(
          CONTAINERS,
          ((row * 2 + level * 3 + (mirrored ? 1 : 0)) % 5) / 5,
        );
        const face: Point[] = [
          corner(level + 1, from),
          corner(level + 1, to),
          corner(level, to),
          corner(level, from),
        ];
        const [a, b, c, d] = face as [Point, Point, Point, Point];
        parts.push(polygon(face, light, { stroke: deep, 'stroke-width': 7 * (1 - from) }));
        const ribs = 22 - row * 4;
        for (let rib = 1; rib < ribs; rib += 1) {
          const part = lerp(from, to, rib / ribs);
          const [up, down] = [corner(level + 1, part), corner(level, part)];
          parts.push(
            segment(between(up, down, 0.07), between(up, down, 0.93), deep, 8 * (1 - part), 0.55),
          );
        }
        parts.push(
          polygon([a, b, between(b, c, 0.06), between(a, d, 0.06)], '#ffffff', { opacity: 0.16 }),
          polygon([between(a, d, 0.72), between(b, c, 0.72), c, d], '#10181e', { opacity: 0.2 }),
        );
      }
      // 每排靠里的一头被挡住光。
      parts.push(
        polygon(
          [corner(tall, to), corner(0, to), corner(0, to + 0.02), corner(tall, to + 0.02)],
          '#232d34',
        ),
      );
    }
    return parts.join('');
  };

  // 积水的边缘不规则，里面是天光。
  const puddle = (x: number, y: number, rx: number, ry: number) => {
    const edge = Array.from({ length: 9 }, (_, index): Point => {
      const [turn, reach] = [(index / 9) * Math.PI * 2, 0.72 + next() * 0.42];
      return [x + Math.cos(turn) * rx * reach, y + Math.sin(turn) * ry * reach];
    });
    const middles = edge.map((one, index) => between(one, edge[(index + 1) % 9] as Point, 0.5));
    const outline = `M${middles.at(-1)} ${edge.map((one, index) => `Q${one} ${middles[index]}`).join(' ')}Z`;
    return [
      path(outline, '#343c41', { opacity: 0.55, stroke: '#343c41', 'stroke-width': 5 }),
      path(outline, '#b7c5cb', { opacity: 0.75 }),
      ellipse(x - rx * 0.2, y + ry * 0.1, rx * 0.5, ry * 0.4, '#f1f4f3', {
        opacity: 0.6,
        ...blur(8),
      }),
    ].join('');
  };
  const bollard = (x: number, y: number, size: number) =>
    group(
      { transform: `translate(${x},${y}) scale(${size})` },
      ellipse(0, 4, 62, 12, '#1a2024', { opacity: 0.5, ...blur(4) }),
      path(
        'M-24,0 L-20,-56 L-34,-66 L-34,-80 C-20,-90 20,-90 34,-80 L34,-66 L20,-56 L24,0 Z',
        '#2f383e',
      ),
      path('M-34,-80 C-20,-90 20,-90 34,-80 C20,-72 -20,-72 -34,-80 Z', '#56626a'),
      ...[-44, -34, -24].map((up) =>
        line(`M-23,${up} C-8,${up + 8} 8,${up + 8} 23,${up}`, '#b79f74', 8),
      ),
      // 一圈圈盘好的缆绳。
      ...[0, 1, 2, 3].map((ring) =>
        ellipse(112, -2 - ring * 9, 62 - ring * 6, 18 - ring * 2, 'none', {
          stroke: ring % 2 ? '#a58c62' : '#c2ab80',
          'stroke-width': 10,
        }),
      ),
      line('M22,-30 C48,-16 52,-4 62,-6', '#b79f74', 8),
    );

  return picture(
    w,
    h,
    [
      ...[sky, river, floor, dark].map(({ defs }) => defs),
      rectangle(0, 0, w, h, sky.fill),
      ...clouds,
      group(
        { opacity: 0.5, ...blur(2) },
        city({
          from: w * 0.18,
          to: w * 0.82,
          base: h * 0.475,
          low: h * 0.01,
          high: h * 0.06,
          fill: '#8b9ba6',
          seed: 21,
        }),
      ),
      rectangle(0, h * 0.472, w, h * 0.1, river.fill),
      ...Array.from({ length: 34 }, () =>
        rectangle(
          w * 0.2 + next() * w * 0.6,
          h * (0.48 + next() * 0.07),
          20 + next() * 90,
          1.6,
          '#eef2f1',
          { opacity: 0.2 + next() * 0.4 },
        ),
      ),
      // 已经开远的船。
      group(
        { transform: `translate(${w * 0.47},${h * 0.486})`, opacity: 0.8 },
        path('M-62,-12 L66,-12 L54,6 L-52,6 Z', '#5b6b76'),
        rectangle(-46, -30, 26, 18, '#dfe4e4'),
        rectangle(-10, -22, 60, 10, '#8b5a4d'),
      ),
      crane(w * 0.6, 0.62, 0.6),
      crane(w * 0.4, 0.42, 0.38),
      rectangle(0, h * 0.4, w, h * 0.12, '#e6eaea', { opacity: 0.45, ...blur(26) }),
      polygon(
        [near(-0.2, 1.02), near(1.2, 1.02), near(0.86, 0.555), near(0.14, 0.555)],
        floor.fill,
      ),
      rectangle(w * 0.1, h * 0.551, w * 0.8, 9, '#c8a53c', { opacity: 0.75 }),
      ...[0.6, 0.66, 0.75, 0.88].map((y) => segment([0, h * y], [w, h * y], '#3c4246', 3, 0.35)),
      ...[-0.1, 0.22, 0.5, 0.78, 1.1].map((x) =>
        segment([w * lerp(0.5, x, 0.42), h * 0.56], [w * x, h], '#3c4246', 3, 0.35),
      ),
      stack(false),
      stack(true),
      // 箱子在湿地上的倒影和天光。
      polygon(
        [near(0, 1), near(0.2, 0.72), near(0.36, 0.56), near(0.4, 0.56), near(0.3, 1)],
        '#2b3439',
        {
          opacity: 0.35,
          ...blur(14),
        },
      ),
      polygon(
        [near(1, 1), near(0.8, 0.72), near(0.64, 0.56), near(0.6, 0.56), near(0.7, 1)],
        '#2b3439',
        {
          opacity: 0.35,
          ...blur(14),
        },
      ),
      ellipse(w * 0.5, h * 0.74, w * 0.13, h * 0.17, '#e9eeee', {
        opacity: 0.3,
        ...blur(50),
        ...LIGHT,
      }),
      puddle(w * 0.47, h * 0.85, 210, 26),
      puddle(w * 0.6, h * 0.7, 120, 11),
      puddle(w * 0.68, h * 0.93, 160, 20),
      bollard(w * 0.27, h * 0.86, 0.95),
      rectangle(0, 0, w * 0.16, h, dark.fill),
      tag(
        'g',
        { transform: `translate(${w},0) scale(-1,1)` },
        rectangle(0, 0, w * 0.16, h, dark.fill),
      ),
      rectangle(0, 0, w, h, '#a9bac6', { opacity: 0.12, ...SHADE }),
      // 写在最上边：封面和缩略图里看得到，铺满 16:9 的视频时正好裁掉。
      text('示意图', w - 96, 92, 48, '#3f4d58'),
    ].join(''),
    { vignette: 0.24 },
  );
}
