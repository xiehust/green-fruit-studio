import type { ImagePurpose } from '@green-fruit/shared';
import sharp from 'sharp';

type Color = readonly [number, number, number];

/** 画一个示例人物需要的几种颜色和发型。 */
export interface Figure {
  skin: Color;
  hair: Color;
  clothes: Color;
  longHair: boolean;
}

/** 用简单的形状画图：先画大一倍，再缩小，边缘就不会有锯齿。 */
class Canvas {
  readonly width: number;
  readonly height: number;
  private readonly pixels: Buffer;

  constructor(width: number, height: number, top: Color, bottom: Color) {
    this.width = width * 2;
    this.height = height * 2;
    this.pixels = Buffer.alloc(this.width * this.height * 3);
    for (let y = 0; y < this.height; y += 1) {
      const part = y / this.height;
      const color = top.map((from, index) => from + ((bottom[index] ?? 0) - from) * part);
      for (let x = 0; x < this.width; x += 1) this.pixels.set(color, (y * this.width + x) * 3);
    }
  }

  /** 位置和大小都是相对画面的比例，圆心加半径。 */
  ellipse(x: number, y: number, radiusX: number, radiusY: number, color: Color) {
    this.fill(x - radiusX, y - radiusY, x + radiusX, y + radiusY, color, (px, py) => {
      return ((px - x) / radiusX) ** 2 + ((py - y) / radiusY) ** 2 <= 1;
    });
  }

  rectangle(left: number, top: number, right: number, bottom: number, color: Color) {
    this.fill(left, top, right, bottom, color, () => true);
  }

  private fill(
    left: number,
    top: number,
    right: number,
    bottom: number,
    color: Color,
    inside: (x: number, y: number) => boolean,
  ) {
    const clamp = (value: number, max: number) => Math.min(max, Math.max(0, Math.round(value)));
    const [endX, endY] = [
      clamp(right * this.width, this.width),
      clamp(bottom * this.height, this.height),
    ];
    for (let y = clamp(top * this.height, this.height); y < endY; y += 1) {
      for (let x = clamp(left * this.width, this.width); x < endX; x += 1) {
        if (!inside(x / this.width, y / this.height)) continue;
        this.pixels.set(color, (y * this.width + x) * 3);
      }
    }
  }

  toPng(): Promise<Buffer> {
    const { width, height } = this;
    return sharp(this.pixels, { raw: { width, height, channels: 3 } })
      .resize(width / 2, height / 2)
      .png()
      .toBuffer();
  }
}

const darker = (color: Color, by = 0.75): Color => [color[0] * by, color[1] * by, color[2] * by];
const EYE: Color = [40, 36, 40];

/** 一个人物的正面、侧面或脸部特写。完全是虚构的，也不联网。 */
export function drawFigure(figure: Figure, purpose: ImagePurpose): Promise<Buffer> {
  const { skin, hair, clothes, longHair } = figure;
  const canvas = new Canvas(720, 1080, [236, 238, 234], [206, 212, 208]);
  const close = purpose === 'face';
  const side = purpose === 'side';
  const [headY, radius] = close ? [0.45, 0.3] : [0.22, 0.12];
  // 画面是 2:3，竖直方向的比例要乘上宽高比，头才是圆的。
  const tall = radius * (2 / 3) * 1.2;

  if (longHair) {
    const length = close ? 0.5 : 0.24;
    canvas.rectangle(0.5 - radius * 1.12, headY, 0.5 + radius * 1.12, headY + length, hair);
  }
  canvas.ellipse(0.5, headY - tall * 0.12, radius * 1.14, tall * 1.12, hair);
  if (!close) {
    canvas.ellipse(0.5, 0.46, side ? 0.13 : 0.21, 0.13, clothes);
    canvas.rectangle(side ? 0.38 : 0.31, 0.44, side ? 0.62 : 0.69, 0.76, clothes);
    canvas.rectangle(side ? 0.42 : 0.35, 0.74, side ? 0.58 : 0.65, 0.98, darker(clothes, 0.6));
    if (!side) {
      canvas.rectangle(0.24, 0.42, 0.31, 0.7, darker(clothes));
      canvas.rectangle(0.69, 0.42, 0.76, 0.7, darker(clothes));
    }
  } else {
    canvas.ellipse(0.5, 1.02, 0.5, 0.2, clothes);
  }
  canvas.rectangle(
    0.5 - radius * 0.3,
    headY + tall * 0.7,
    0.5 + radius * 0.3,
    headY + tall * 1.35,
    darker(skin, 0.88),
  );
  const faceX = side ? 0.5 + radius * 0.18 : 0.5;
  canvas.ellipse(faceX, headY + tall * 0.1, radius * 0.9, tall * 0.92, skin);
  // 刘海。
  canvas.ellipse(
    side ? 0.5 : 0.5 - radius * 0.2,
    headY - tall * 0.62,
    radius * 0.95,
    tall * 0.42,
    hair,
  );
  const eyes = side ? [faceX + radius * 0.45] : [0.5 - radius * 0.38, 0.5 + radius * 0.38];
  for (const x of eyes) {
    canvas.ellipse(x, headY + tall * 0.12, radius * 0.12, tall * 0.12, [250, 250, 250]);
    canvas.ellipse(x, headY + tall * 0.13, radius * 0.075, tall * 0.1, EYE);
  }
  const mouth = side ? faceX + radius * 0.5 : 0.5;
  canvas.ellipse(mouth, headY + tall * 0.62, radius * 0.2, tall * 0.045, [178, 84, 84]);
  return canvas.toPng();
}

/** 雨夜的站台：顶棚、立柱、暖黄的灯和长椅。 */
export function drawPlatform(): Promise<Buffer> {
  const canvas = new Canvas(960, 1280, [28, 40, 58], [64, 74, 88]);
  canvas.rectangle(0, 0.7, 1, 1, [70, 72, 78]);
  canvas.rectangle(0, 0.7, 1, 0.715, [214, 190, 92]);
  canvas.rectangle(0, 0.16, 1, 0.22, [46, 50, 58]);
  for (const x of [0.14, 0.5, 0.86]) {
    canvas.rectangle(x - 0.02, 0.2, x + 0.02, 0.72, [54, 58, 66]);
    canvas.ellipse(x, 0.27, 0.09, 0.05, [120, 104, 70]);
    canvas.ellipse(x, 0.26, 0.045, 0.025, [255, 218, 130]);
  }
  canvas.rectangle(0.58, 0.6, 0.8, 0.625, [112, 78, 52]);
  canvas.rectangle(0.6, 0.625, 0.62, 0.7, [60, 48, 40]);
  canvas.rectangle(0.76, 0.625, 0.78, 0.7, [60, 48, 40]);
  for (let index = 0; index < 160; index += 1) {
    const [x, y] = [(index * 0.618) % 1, (index * 0.377) % 1];
    canvas.rectangle(x, y, x + 0.0015, y + 0.03, [150, 166, 188]);
  }
  return canvas.toPng();
}

/** 清晨的码头：天空、水面、集装箱和湿水泥地。 */
export function drawDock(): Promise<Buffer> {
  const canvas = new Canvas(1280, 860, [196, 204, 212], [164, 172, 178]);
  canvas.rectangle(0, 0.44, 1, 0.58, [96, 118, 130]);
  canvas.rectangle(0, 0.58, 1, 1, [132, 132, 128]);
  const boxes: [number, number, Color][] = [
    [0.04, 0.36, [156, 72, 56]],
    [0.04, 0.2, [62, 98, 130]],
    [0.68, 0.36, [78, 118, 92]],
    [0.68, 0.2, [186, 148, 70]],
  ];
  for (const [left, top, color] of boxes) {
    canvas.rectangle(left, top, left + 0.28, top + 0.155, color);
    for (let line = 1; line < 12; line += 1) {
      const x = left + (0.28 * line) / 12;
      canvas.rectangle(x, top + 0.01, x + 0.003, top + 0.145, darker(color));
    }
  }
  canvas.rectangle(0.46, 0.08, 0.475, 0.58, [108, 104, 98]);
  canvas.rectangle(0.3, 0.08, 0.64, 0.1, [108, 104, 98]);
  canvas.ellipse(0.5, 0.82, 0.24, 0.035, [156, 162, 166]);
  return canvas.toPng();
}
