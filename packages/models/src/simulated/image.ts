import { hash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp, { type Sharp } from 'sharp';
import { type ImageRequest, sheetCells } from '../image.ts';

const LABEL_IMAGE = fileURLToPath(new URL('../../assets/simulated-label.png', import.meta.url));

type Color = readonly [number, number, number];
/** 底图里每种灰色是什么，见 apps/worker/art/sheets.ts。 */
const LEVELS = {
  ink: 0x1c,
  shoe: 0x5c,
  hair: 0x6e,
  lower: 0x8f,
  cloth: 0xb9,
  paper: 0xdc,
  skin: 0xf1,
};
const HAIR: Color[] = [
  [38, 34, 40],
  [84, 56, 40],
  [44, 58, 104],
  [150, 104, 60],
  [120, 52, 44],
];
const CLOTHES: Color[] = [
  [206, 178, 140],
  [92, 122, 160],
  [150, 74, 78],
  [108, 134, 96],
  [196, 196, 204],
  [176, 140, 184],
];
const LOWERS: Color[] = [
  [58, 64, 88],
  [96, 82, 70],
  [70, 70, 74],
  [120, 128, 140],
];

/**
 * 画一张模拟的图：三视图是给底图上颜色，地点是把画风图换个色调裁成要的画幅，换颜色是把整张图的色相转一转。
 * 都标明是模拟的。提示词一样时颜色一样，种子只让它稍微不同，所以同一个角色几次出的图看得出是一个人。
 */
export async function drawImage(request: ImageRequest): Promise<Buffer> {
  const { operation, images, aspectRatio, prompt, seed } = request;
  const [image = Buffer.alloc(0)] = images;
  const digest = hash('sha256', prompt, 'buffer');
  const pick = <T>(list: readonly T[], at: number): T => list[(digest[at] ?? 0) % list.length] as T;
  if (operation === 'recolor') {
    // 原来那张上已经有标记了。
    return sharp(image)
      .modulate({ hue: 40 + ((digest[0] ?? 0) % 280) })
      .png()
      .toBuffer();
  }
  if (operation === 'place') {
    const [width, height] = aspectRatio === '9:16' ? [768, 1365] : [1365, 768];
    const placed = sharp(image)
      .resize(width, height, { fit: 'cover' })
      .modulate({ hue: (digest[0] ?? 0) + (seed % 40), brightness: 0.85 + (seed % 7) / 20 });
    const size = Math.round(Math.min(width, height) * 0.26);
    return withLabels(placed, [width - size - 24], size);
  }
  const tint = (color: Color): Color => {
    const by = 1 + ((seed % 9) - 4) / 60;
    return color.map((value) => Math.min(255, Math.round(value * by))) as unknown as Color;
  };
  const table = colorTable({
    ink: [40, 34, 44],
    shoe: [66, 52, 48],
    hair: tint(pick(HAIR, 1)),
    lower: tint(pick(LOWERS, 2)),
    cloth: tint(pick(CLOTHES, 3)),
    paper: [222, 225, 231],
    skin: [247, 222, 207],
  });
  const { data, info } = await sharp(image).grayscale().raw().toBuffer({ resolveWithObject: true });
  const colored = Buffer.alloc(info.width * info.height * 3);
  for (let at = 0; at < info.width * info.height; at += 1) {
    colored.set(table[data[at * info.channels] as number] as Color, at * 3);
  }
  const { width, height } = info;
  return withLabels(
    sharp(colored, { raw: { width, height, channels: 3 } }),
    sheetCells(width, height).map(({ left }) => left + 10),
    Math.round(width * 0.075),
  );
}

/** 每种灰色换成一种颜色，中间的灰色是边缘，按远近混合。 */
function colorTable(colors: Record<keyof typeof LEVELS, Color>): Color[] {
  const stops = Object.entries(LEVELS)
    .map(([name, level]) => ({ level, color: colors[name as keyof typeof LEVELS] }))
    .sort((a, b) => a.level - b.level);
  return Array.from({ length: 256 }, (_, level) => {
    const next = stops.findIndex((stop) => stop.level >= level);
    const [from, to] = [stops[Math.max(0, next - 1)], stops[next === -1 ? stops.length - 1 : next]];
    if (!from || !to || from === to || next <= 0) return (to ?? from)?.color ?? [0, 0, 0];
    const part = (level - from.level) / (to.level - from.level);
    return from.color.map((value, channel) =>
      Math.round(value + ((to.color[channel] ?? 0) - value) * part),
    ) as unknown as Color;
  });
}

/** 每一格都标明是模拟的，裁开之后也在。lefts 是各个标记的左边。 */
async function withLabels(picture: Sharp, lefts: readonly number[], size: number): Promise<Buffer> {
  const input = await sharp(LABEL_IMAGE).resize({ width: size }).png().toBuffer();
  return picture
    .composite(lefts.map((left) => ({ input, left: Math.round(left), top: 70 })))
    .png()
    .toBuffer();
}
