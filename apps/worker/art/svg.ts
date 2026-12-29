import { GLYPHS } from './glyphs.ts';

/** 画图用的小工具：都返回一段 SVG 文字，拼起来就是一张图。 */

export type Point = readonly [number, number];
/** 位置、颜色，以及可选的不透明度。 */
export type Stop = readonly [number, string, number?];

/** 固定的随机数：同样的种子每次画出来都一样。 */
export function random(seed: number): () => number {
  let state = (seed * 7919 + 13) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const round = (value: number) => Math.round(value * 100) / 100;
export const lerp = (from: number, to: number, part: number) => from + (to - from) * part;
export const between = (from: Point, to: Point, part: number): Point => [
  lerp(from[0], to[0], part),
  lerp(from[1], to[1], part),
];

/** 颜色和渐变的编号在一张图里不能重复。 */
let used = 0;
export function uniqueId(): string {
  used += 1;
  return `g${used}`;
}

type Attributes = Record<string, string | number | undefined>;

export function tag(name: string, attributes: Attributes, body = ''): string {
  const written = Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ` ${key}="${typeof value === 'number' ? round(value) : value}"`)
    .join('');
  return `<${name}${written}>${body}</${name}>`;
}

export const group = (attributes: Attributes, ...body: string[]) =>
  tag('g', attributes, body.join(''));
export const path = (d: string, fill: string, more: Attributes = {}) =>
  tag('path', { d, fill, ...more });
/** 只描边，不填色。 */
export const line = (d: string, stroke: string, width: number, more: Attributes = {}) =>
  tag('path', {
    d,
    fill: 'none',
    stroke,
    'stroke-width': width,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    ...more,
  });
export const polygon = (points: readonly Point[], fill: string, more: Attributes = {}) =>
  tag('polygon', {
    points: points.map(([x, y]) => `${round(x)},${round(y)}`).join(' '),
    fill,
    ...more,
  });
export const segment = (from: Point, to: Point, stroke: string, width: number, opacity = 1) =>
  tag('line', {
    x1: from[0],
    y1: from[1],
    x2: to[0],
    y2: to[1],
    stroke,
    'stroke-width': width,
    opacity,
  });
export const rectangle = (
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
  more: Attributes = {},
) => tag('rect', { x, y, width, height, fill, ...more });
export const ellipse = (
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  fill: string,
  more: Attributes = {},
) => tag('ellipse', { cx, cy, rx, ry, fill, ...more });

/** 光叠加在画面上，只会变亮。 */
export const LIGHT = { style: 'mix-blend-mode:screen' };
export const SHADE = { style: 'mix-blend-mode:multiply' };

const stops = (list: readonly Stop[]) =>
  list
    .map(([offset, color, opacity = 1]) =>
      tag('stop', {
        offset: String(offset),
        'stop-color': color,
        'stop-opacity': String(opacity),
      }),
    )
    .join('');

/** 渐变：写进 defs，用的地方填 fill。方向默认从上到下。 */
export function linear(list: readonly Stop[], [x1, y1, x2, y2] = [0, 0, 0, 1]) {
  const id = uniqueId();
  const at = { x1: String(x1), y1: String(y1), x2: String(x2), y2: String(y2) };
  return { defs: tag('linearGradient', { id, ...at }, stops(list)), fill: `url(#${id})` };
}
export function radial(list: readonly Stop[], [cx, cy, r] = [0.5, 0.5, 0.5]) {
  const id = uniqueId();
  const at = { cx: String(cx), cy: String(cy), r: String(r) };
  return { defs: tag('radialGradient', { id, ...at }, stops(list)), fill: `url(#${id})` };
}
/** 只在这个形状里面画。 */
export function clip(d: string, ...body: string[]): string {
  const id = uniqueId();
  return (
    tag('clipPath', { id }, tag('path', { d })) + group({ 'clip-path': `url(#${id})` }, ...body)
  );
}

const BLURS = [2, 4, 8, 14, 26, 50] as const;
/** 模糊。每张图都带着这几档。 */
export const blur = (size: (typeof BLURS)[number]) => ({ filter: `url(#blur${size})` });

export const at = (x: number, y: number, scale: number, body: string, flip = false) =>
  group({ transform: `translate(${x},${y}) scale(${flip ? -scale : scale},${scale})` }, body);

/** 一行字，x 是中间，y 是基线。 */
export function text(words: string, x: number, y: number, size: number, fill: string): string {
  const characters = [...words];
  const outlines = characters.map((character, index) => {
    const outline = GLYPHS[character];
    if (!outline) throw new Error(`还没有“${character}”的轮廓`);
    return tag('path', { d: outline, transform: `translate(${index * 100},0)` });
  });
  const left = x - (characters.length * size) / 2;
  const transform = `translate(${round(left)},${round(y)}) scale(${size / 100})`;
  return group({ transform, fill }, ...outlines);
}

/** 完整的一张图：四角压暗一点，再加一层很淡的颗粒，大块颜色就不会显得塑料。 */
export function picture(
  width: number,
  height: number,
  body: string,
  { vignette = 0.5, grain = 0.08 } = {},
): string {
  const edge = radial(
    [
      [0.45, '#000', 0],
      [1, '#02040c', vignette],
    ],
    [0.5, 0.46, 0.78],
  );
  const noise = uniqueId();
  const defs = [
    ...BLURS.map((size) =>
      tag(
        'filter',
        { id: `blur${size}`, x: '-300%', y: '-300%', width: '700%', height: '700%' },
        `<feGaussianBlur stdDeviation="${size}"/>`,
      ),
    ),
    edge.defs,
    tag(
      'filter',
      { id: noise },
      '<feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="4"/>' +
        '<feColorMatrix values="0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 0.5  0.9 0 0 0 -0.12"/>',
    ),
  ];
  return tag(
    'svg',
    { xmlns: 'http://www.w3.org/2000/svg', width, height, viewBox: `0 0 ${width} ${height}` },
    [
      tag('defs', {}, defs.join('')),
      body,
      rectangle(0, 0, width, height, edge.fill),
      tag('rect', {
        width,
        height,
        filter: `url(#${noise})`,
        opacity: String(grain),
        style: 'mix-blend-mode:overlay',
      }),
    ].join(''),
  );
}
