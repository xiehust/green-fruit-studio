import type { CameraMove, ShotSize } from '@green-fruit/shared';
import sharp from 'sharp';
import { cutOut, type Figure, type Layer } from './cut-out.ts';
import type { Direction, PersonImages } from './direction.ts';

/** 静止的画面，之后由 FFmpeg 移动取景框。 */
export interface Picture {
  /** 跟着取景框移动的一层。推近和拉远时，人物也画在这一层里。 */
  scene: Layer;
  /** 平移时，镜头跟着人物走：人物不动，只有背景往旁边滑，就有了远近。没有时为 null。 */
  people: Layer | null;
  /** 没有雨时为 null。高度是画面加一个周期，往下滚动时首尾相接。 */
  rain: Layer | null;
  view: View;
}

/** 取景框的位置：四边各往里收多少，从开头到结尾。都是相对画面的比例。 */
export interface View {
  start: Inset;
  end: Inset;
  /** 手持时轻轻晃动的幅度。 */
  sway: number;
}
interface Inset {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Take {
  zoom: number;
  x: number;
  tone: readonly [number, number, number];
  move: CameraMove;
}
/** 同一个镜头的几个候选依次用这几种拍法，取景、位置和色调都不同，并排时一眼能分清。 */
const TAKES: readonly Take[] = [
  { zoom: 1, x: 0, tone: [1, 1, 1], move: 'push_in' },
  { zoom: 1.2, x: -0.08, tone: [1.08, 0.99, 0.87], move: 'truck_right' },
  { zoom: 0.88, x: 0.09, tone: [0.9, 0.98, 1.07], move: 'truck_left' },
  { zoom: 1.08, x: 0.06, tone: [1.05, 0.94, 1.03], move: 'pull_out' },
  { zoom: 1.3, x: 0.03, tone: [0.86, 0.9, 0.96], move: 'push_in' },
  { zoom: 0.94, x: -0.09, tone: [1.12, 1.12, 1.06], move: 'truck_right' },
];

/**
 * 第几个候选用什么拍法，从 0 开始。用完一轮再从头来，但取景、位置和色调都稍微变一点，
 * 每一轮变得都不同，所以永远不会和前面的一模一样。
 */
export function takeOf(index: number): Take {
  const base = TAKES[index % TAKES.length] as Take;
  const round = Math.floor(index / TAKES.length);
  if (round === 0) return base;
  // 黄金分割的倍数，小数部分不会重复，而且分得很开。
  const vary = (step: number) => ((round * step) % 1) - 0.5;
  const [size, side, warmth] = [vary(0.618034), vary(0.754878), vary(0.56984)];
  return {
    ...base,
    zoom: base.zoom * (1 + size * 0.12),
    x: base.x + side * 0.06,
    tone: [base.tone[0] + warmth * 0.1, base.tone[1], base.tone[2] - warmth * 0.1],
  };
}

/**
 * 人物有多大、头顶在哪里、背景虚化多少。height 是整个人（或图里画到的部分）相对画面高度的比例，
 * 分成从脸部特写取的，和从全身图取的。
 */
const FRAMINGS: Record<
  ShotSize,
  { source: 'face' | 'front'; face: number; body: number; top: number; blur: number }
> = {
  extreme_close: { source: 'face', face: 1.3, body: 3.4, top: -0.06, blur: 12 },
  close: { source: 'face', face: 1.02, body: 2.6, top: 0.08, blur: 9 },
  medium_close: { source: 'face', face: 0.8, body: 1.9, top: 0.2, blur: 5 },
  medium: { source: 'front', face: 0.62, body: 1.35, top: 0.2, blur: 2.5 },
  wide: { source: 'front', face: 0.52, body: 0.62, top: 0.33, blur: 0 },
  extreme_wide: { source: 'front', face: 0.34, body: 0.36, top: 0.52, blur: 0 },
};

/** 参考图先缩到这么大再处理，够清楚，也不用等很久。 */
const WORKING_SIDE = 1200;

interface Frame {
  width: number;
  height: number;
}

/** 按提示词和参考图画出一个候选。take 是这个镜头的第几个候选，从 0 开始。 */
export async function compose(
  paths: string[],
  direction: Direction,
  frame: Frame,
  take: number,
): Promise<Picture> {
  const style = takeOf(take);
  const count = direction.people.length;
  const size = direction.size ?? (count > 1 ? 'medium' : 'medium_close');
  const framing = FRAMINGS[size];
  const slot = frame.width / Math.max(1, count);
  // 竖屏里两个人并排，脸部特写放不下，改用全身图取上半身。
  const source = slot < frame.height * 0.45 ? 'front' : framing.source;
  const place = direction.place === null ? undefined : paths[direction.place];

  const move = direction.move ?? style.move;
  const standing = size === 'wide' || size === 'extreme_wide';
  // 站在地上的人要和地面一起动，不然像在滑。
  const layered = count > 0 && !standing && isSideways(move);
  // 单独的背景是虚的，用一半大小处理，移动起来快得多，看不出差别。
  const behind = layered ? { width: frame.width / 2, height: frame.height / 2 } : frame;

  const [scene, people] = await Promise.all([
    paintPlace(place, behind, { ...style, blur: count > 0 ? framing.blur : 0 }),
    Promise.all(direction.people.map((images) => readPerson(images, paths, source))),
  ]);
  const light = measureLight(scene);
  const canvas: Layer = layered
    ? { data: Buffer.alloc(frame.width * frame.height * 4), ...frame }
    : scene;
  for (const [index, person] of people.entries()) {
    const middle = slot * (index + 0.5) + style.x * slot;
    const placed =
      person.kind === 'figure'
        ? await placeFigure(person.figure, person.source, {
            ...{ frame, framing, slot, middle, light },
            zoom: style.zoom,
            tone: style.tone,
            alone: count === 1,
          })
        : await placeCard(person.picture, { frame, slot, middle, zoom: style.zoom });
    for (const { layer, left, top } of placed) lay(canvas, layer, left, top);
  }

  return {
    scene,
    people: layered ? canvas : null,
    rain: direction.rain ? paintRain(frame) : null,
    view: viewOf(move),
  };
}

// ---- 取景 ----

const LEFTWARD: CameraMove[] = ['pan_left', 'truck_left', 'arc_left'];
const RIGHTWARD: CameraMove[] = ['pan_right', 'truck_right', 'arc_right', 'tracking'];
const isSideways = (move: CameraMove) => LEFTWARD.includes(move) || RIGHTWARD.includes(move);

function viewOf(move: CameraMove): View {
  const inset = (zoom: number, x = 0, y = 0): Inset => ({
    left: zoom + x,
    right: zoom - x,
    top: zoom + y,
    bottom: zoom - y,
  });
  const between = (start: Inset, end: Inset, sway = 0): View => ({ start, end, sway });
  const [far, near, middle, shift] = [0.004, 0.06, 0.04, 0.036];
  if (LEFTWARD.includes(move)) return between(inset(middle, shift), inset(middle, -shift));
  if (RIGHTWARD.includes(move)) return between(inset(middle, -shift), inset(middle, shift));
  switch (move) {
    case 'pull_out':
    case 'zoom_out':
      return between(inset(near), inset(far));
    case 'tilt_up':
    case 'pedestal_up':
      return between(inset(middle, 0, shift), inset(middle, 0, -shift));
    case 'tilt_down':
    case 'pedestal_down':
      return between(inset(middle, 0, -shift), inset(middle, 0, shift));
    // 固定镜头也留一点点动，看得出是视频，不是图片。
    case 'static':
      return between(inset(far), inset(far * 3.5));
    case 'handheld':
      return between(inset(0.014), inset(0.036), 0.008);
    default:
      return between(inset(far), inset(near));
  }
}

// ---- 背景 ----

async function paintPlace(
  path: string | undefined,
  { width, height }: Frame,
  { zoom, x, tone, blur }: { zoom: number; x: number; tone: readonly number[]; blur: number },
): Promise<Layer> {
  if (!path) return paintNothing(width, height, tone);
  // 取景越近，背景也放得越大，再往反方向错开一点。
  const scale = Math.max(1.06, 0.6 + zoom * 0.55);
  const [wide, tall] = [Math.round(width * scale), Math.round(height * scale)];
  const resized = await sharp(path)
    .autoOrient()
    .flatten({ background: '#20252e' })
    .toColourspace('srgb')
    .resize(wide, tall, { fit: 'cover' })
    .removeAlpha()
    .raw()
    .toBuffer();
  let cropped = sharp(resized, { raw: { width: wide, height: tall, channels: 3 } }).extract({
    left: Math.round((wide - width) * Math.min(1, Math.max(0, 0.5 - x * 5))),
    top: Math.round((tall - height) * 0.6),
    width,
    height,
  });
  if (blur > 0) cropped = cropped.blur((blur * Math.min(width, height)) / 768);
  const data = await cropped
    .linear([...tone], [0, 0, 0])
    .ensureAlpha()
    .raw()
    .toBuffer();
  return { data, width, height };
}

/** 没有地点图时，用一片安静的深色。 */
function paintNothing(width: number, height: number, tone: readonly number[]): Layer {
  const data = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y += 1) {
    const part = y / height;
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      data[at] = (38 + part * 26) * (tone[0] as number);
      data[at + 1] = (46 + part * 26) * (tone[1] as number);
      data[at + 2] = (62 + part * 24) * (tone[2] as number);
    }
  }
  return { data, width, height };
}

interface Light {
  /** 环境光让人物的三种颜色各变暗多少。 */
  ambient: [number, number, number];
  /** 最亮的地方的颜色，用来勾边。 */
  bright: [number, number, number];
  /** 亮的一侧。 */
  side: -1 | 1;
  /** 勾边有多明显。越暗的地方，边缘的光越显眼。 */
  rim: number;
}

function measureLight({ data, width, height }: Layer): Light {
  const sum = [0, 0, 0];
  const halves = [0, 0];
  const pixels: { light: number; at: number }[] = [];
  for (let y = 4; y < height; y += 12) {
    for (let x = 4; x < width; x += 12) {
      const at = (y * width + x) * 4;
      let light = 0;
      for (let channel = 0; channel < 3; channel += 1) {
        const value = data[at + channel] as number;
        sum[channel] = (sum[channel] as number) + value;
        light += value;
      }
      const half = x < width / 2 ? 0 : 1;
      halves[half] = (halves[half] as number) + light;
      pixels.push({ light, at });
    }
  }
  const mean = sum.map((value) => value / pixels.length / 255);
  const strongest = Math.max(...mean, 0.01);
  const luminance = mean.reduce((total, value) => total + value, 0) / 3;
  const brightest = pixels.toSorted((one, other) => other.light - one.light).slice(0, 40);
  const average = (channel: number) =>
    brightest.reduce((total, { at }) => total + (data[at + channel] as number), 0) / 40;
  const strength = 0.4;
  const dim = (channel: number) =>
    1 - strength + strength * ((mean[channel] as number) / strongest) * (0.4 + 0.8 * luminance);
  return {
    ambient: [dim(0), dim(1), dim(2)],
    bright: [average(0), average(1), average(2)],
    rim: Math.max(0.12, 0.6 - luminance),
    side: (halves[0] as number) >= (halves[1] as number) ? -1 : 1,
  };
}

// ---- 人物 ----

interface Placed {
  layer: Layer;
  left: number;
  top: number;
}
type Source = 'face' | 'body';

async function readPerson(
  images: PersonImages,
  paths: string[],
  wanted: 'face' | 'front',
): Promise<{ kind: 'figure'; figure: Figure; source: Source } | { kind: 'card'; picture: string }> {
  const { face, front, side } = images;
  const order =
    wanted === 'face'
      ? ([
          ['face', face],
          ['body', front],
          ['body', side],
        ] as const)
      : ([
          ['body', front],
          ['face', face],
          ['body', side],
        ] as const);
  let picture = '';
  for (const [source, index] of order) {
    const path = index === undefined ? undefined : paths[index];
    if (!path) continue;
    picture ||= path;
    const { data, info } = await sharp(path)
      .autoOrient()
      .toColourspace('srgb')
      .resize({
        width: WORKING_SIDE,
        height: WORKING_SIDE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const figure = cutOut({ data, width: info.width, height: info.height });
    if (figure) return { kind: 'figure', figure, source };
  }
  return { kind: 'card', picture };
}

interface FigurePlacement {
  frame: Frame;
  framing: (typeof FRAMINGS)[ShotSize];
  slot: number;
  middle: number;
  light: Light;
  zoom: number;
  tone: readonly [number, number, number];
  alone: boolean;
}

async function placeFigure(
  figure: Figure,
  source: Source,
  { frame, framing, slot, middle, light, zoom, tone, alone }: FigurePlacement,
): Promise<Placed[]> {
  const [wide, tall] = [figure.right - figure.left, figure.bottom - figure.top];
  // 全身图里身体没有画完的，和脸部特写一样当成半身。
  const half = source === 'face' || figure.cropped;
  const standing = framing.body < 1 && !half;
  // 横屏里站着的人可以占得更高。
  const grown = standing && frame.width > frame.height ? 1.2 : 1;
  let height = frame.height * (half ? framing.face : framing.body) * zoom * grown;
  // 全景要看得到整个人，放得再大也不能把头切掉。
  if (standing) height = Math.min(height, frame.height * 0.84);
  // 几个人并排时，每个人最多比自己的位置宽一点，肩膀可以稍微重叠。
  // 宽度到顶时也要看得出远近，所以跟着取景变一点。
  const nearness = Math.min(1, Math.max(0, (zoom - 0.88) / 0.42));
  const widest = slot * (alone ? 1.7 : 1.12 + nearness * 0.3);
  const narrowed = (widest / wide) * tall < height;
  if (narrowed) height = (widest / wide) * tall;
  const scale = height / tall;
  // 放大时往上移一点。因为太宽已经缩小过的不用移，否则头会出画面。
  let top = frame.height * framing.top + (narrowed ? 0 : (1 - zoom) * height * 0.3);
  // 只有一个人的大特写可以切掉一点头发，其他时候头都要完整，几个人时还要让开右上角的标记。
  const cut = alone && framing.top < 0 ? -0.12 * height : 0;
  top = Math.max(top, cut || frame.height * (alone ? 0.04 : 0.1));
  // 整个人都画得下时要站在地上，不能悬在半空。
  const grounded = standing || (!half && top + height < frame.height);
  if (grounded) top = frame.height * (frame.width > frame.height ? 0.95 : 0.93) - height;
  // 下面没有画的，要一直伸到画面外，不能悬在半空。
  if (half) top = Math.max(top, frame.height * 1.01 - height);

  const [left, right] = [
    Math.max(0, Math.floor((middle - figure.headX * scale) * -1) / scale),
    Math.min(figure.width, (frame.width - (middle - figure.headX * scale)) / scale),
  ];
  const [upper, lower] = [
    Math.max(0, -(top - figure.top * scale)) / scale,
    Math.min(figure.height, (frame.height - (top - figure.top * scale)) / scale),
  ];
  const area = {
    left: Math.floor(left),
    top: Math.floor(upper),
    width: Math.max(1, Math.ceil(right) - Math.floor(left)),
    height: Math.max(1, Math.ceil(lower) - Math.floor(upper)),
  };
  const { data, info } = await sharp(figure.data, {
    raw: { width: figure.width, height: figure.height, channels: 4 },
  })
    .extract(area)
    .resize(
      Math.max(1, Math.ceil(area.width * scale)),
      Math.max(1, Math.ceil(area.height * scale)),
      { fit: 'fill' },
    )
    .raw()
    .toBuffer({ resolveWithObject: true });
  const layer = { data, width: info.width, height: info.height };
  relight(layer, light, tone, Math.round(Math.min(frame.width, frame.height) / 190));
  const place = {
    layer,
    left: Math.round(middle - figure.headX * scale + area.left * scale),
    top: Math.round(top - figure.top * scale + area.top * scale),
  };
  if (!grounded) return [place];
  const [shadowWidth, shadowHeight] = [Math.round(height * 0.42), Math.round(height * 0.05)];
  return [
    {
      layer: softEllipse(shadowWidth, shadowHeight, 0.6),
      left: Math.round(middle - shadowWidth / 2),
      top: Math.round(top + height - shadowHeight * 0.62),
    },
    place,
  ];
}

/** 让人物和背景像在同一处光里：跟着环境变暗、偏色，朝着亮的一侧勾一道亮边。 */
function relight(layer: Layer, light: Light, tone: readonly number[], rim: number) {
  const { data, width, height } = layer;
  const factors = light.ambient.map(
    (value, channel) => value * (1 + ((tone[channel] as number) - 1) * 0.6),
  );
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const opacity = data[at + 3] as number;
      if (opacity === 0) continue;
      const beside = x + light.side * rim;
      const outside =
        beside < 0 || beside >= width ? 255 : (data[(y * width + beside) * 4 + 3] as number);
      const edge = (1 - outside / 255) * light.rim;
      for (let channel = 0; channel < 3; channel += 1) {
        const value = (data[at + channel] as number) * (factors[channel] as number);
        const lit = value + ((light.bright[channel] as number) - value) * edge;
        data[at + channel] = Math.min(255, Math.max(0, lit));
      }
    }
  }
}

function softEllipse(width: number, height: number, strength: number): Layer {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [across, down] = [(2 * x) / width - 1, (2 * y) / height - 1];
      const near = Math.max(0, 1 - Math.hypot(across, down));
      data[(y * width + x) * 4 + 3] = 255 * strength * Math.min(1, near * 1.6);
    }
  }
  return { data, width, height };
}

/** 抠不出人的图，做成一张立在前面的相片：圆角、白边和柔和的影子。整张图都看得到。 */
async function placeCard(
  picture: string,
  { frame, slot, middle, zoom }: { frame: Frame; slot: number; middle: number; zoom: number },
): Promise<Placed[]> {
  if (!picture) return [];
  const unit = Math.min(frame.width, frame.height) / 768;
  const image = sharp(picture).autoOrient();
  const { data, info } = await image
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .resize({
      width: Math.round(slot * Math.min(0.9, 0.74 * zoom)),
      height: Math.round(frame.height * 0.66 * zoom),
      fit: 'inside',
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const [border, radius, spread] = [7 * unit, 22 * unit, 46 * unit];
  const margin = Math.ceil(border + spread);
  const [width, height] = [info.width + margin * 2, info.height + margin * 2];
  const card: Layer = { data: Buffer.alloc(width * height * 4), width, height };
  /** 到圆角矩形边缘的距离，里面是负数。 */
  const distance = (x: number, y: number, grow: number, corner: number) => {
    const across = Math.abs(x - width / 2) - info.width / 2 - grow + corner;
    const down = Math.abs(y - height / 2) - info.height / 2 - grow + corner;
    const outside = Math.hypot(Math.max(across, 0), Math.max(down, 0));
    return outside + Math.min(Math.max(across, down), 0) - corner;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const outer = distance(x + 0.5, y + 0.5, border, radius + border);
      if (outer > 0.5) {
        const shade = Math.max(0, 1 - distance(x, y - 12 * unit, border, radius + border) / spread);
        card.data[at + 3] = 255 * 0.5 * shade * shade;
        continue;
      }
      const inner = Math.min(1, Math.max(0, 0.5 - distance(x + 0.5, y + 0.5, 0, radius)));
      const column = Math.min(info.width - 1, Math.max(0, x - margin));
      const row = Math.min(info.height - 1, Math.max(0, y - margin));
      for (let channel = 0; channel < 3; channel += 1) {
        const value = data[(row * info.width + column) * 3 + channel] as number;
        card.data[at + channel] = 244 + (value - 244) * inner;
      }
      card.data[at + 3] = 255 * Math.min(1, 0.5 - outer);
    }
  }
  return [
    {
      layer: card,
      left: Math.round(middle - width / 2),
      top: Math.round(frame.height * 0.53 - height / 2),
    },
  ];
}

/** 把一层叠到画面上，超出画面的部分不画。 */
function lay(canvas: Layer, layer: Layer, left: number, top: number) {
  const [startX, endX] = [Math.max(0, -left), Math.min(layer.width, canvas.width - left)];
  const [startY, endY] = [Math.max(0, -top), Math.min(layer.height, canvas.height - top)];
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const from = (y * layer.width + x) * 4;
      const above = (layer.data[from + 3] as number) / 255;
      if (above === 0) continue;
      const to = ((y + top) * canvas.width + x + left) * 4;
      const below = ((canvas.data[to + 3] as number) / 255) * (1 - above);
      const total = above + below;
      for (let channel = 0; channel < 3; channel += 1) {
        const mixed =
          (layer.data[from + channel] as number) * above +
          (canvas.data[to + channel] as number) * below;
        canvas.data[to + channel] = mixed / total;
      }
      canvas.data[to + 3] = total * 255;
    }
  }
}

// ---- 雨 ----

/** 雨丝往左下斜：每往下一个像素，往左多少。 */
export const RAIN_SLANT = 0.13;

function paintRain(frame: Frame): Layer {
  const period = frame.height;
  // 斜着落下，所以左右也要多画一段。
  const drift = period * RAIN_SLANT;
  const width = frame.width + Math.ceil(drift);
  const height = frame.height + period;
  const data = Buffer.alloc(width * height * 4, 255);
  for (let at = 3; at < data.length; at += 4) data[at] = 0;
  let state = 7;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const unit = Math.min(frame.width, frame.height) / 768;
  for (let drop = 0; drop < 150; drop += 1) {
    const [x, y] = [next() * (width + drift), next() * period];
    const near = next() ** 2;
    const [length, thick] = [(40 + near * 130) * unit, (0.8 + near * 1.6) * unit];
    const strength = 0.1 + near * 0.3;
    for (let down = 0; down < length; down += 1) {
      const fade = Math.sin((down / length) * Math.PI);
      const opacityAt = (across: number, center: number) =>
        Math.max(0, 1 - Math.abs(across + 0.5 - center) / thick) * fade * strength;
      // 同一滴在上下相邻的周期里各画一次，左右也跟着错开，滚动时才接得上。
      for (const copy of [-1, 0, 1]) {
        const row = Math.floor(y + down) + copy * period;
        if (row < 0 || row >= height) continue;
        const center = x - down * RAIN_SLANT - copy * drift;
        for (let across = Math.floor(center - thick); across <= center + thick; across += 1) {
          if (across < 0 || across >= width) continue;
          const at = (row * width + across) * 4 + 3;
          data[at] = Math.max(data[at] as number, opacityAt(across, center) * 255);
        }
      }
    }
  }
  return { data, width, height };
}
