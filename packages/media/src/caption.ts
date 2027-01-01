import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  type AspectRatio,
  CAPTION_LINE_HEIGHT,
  type CaptionSize,
  captionBox,
  captionFontSize,
  captionWidth,
  EMOJI_WIDTH,
  graphemesOf,
  isEmoji,
  LABEL_TEXT,
  labelBox,
} from '@green-fruit/shared';
import { Blob, Face, Font, shape, Buffer as TextBuffer } from 'harfbuzzjs';
import sharp from 'sharp';
import { createCanvas, grow, type Mask } from './raster.ts';

/*
 * 把字幕画成透明的 PNG，预览里显示的和导出时叠上去的是同一张。字形取自自己带的字体，自己画，不靠系统里
 * 装了什么字体，也不靠 FFmpeg 的字幕功能：机器上原来就有的 FFmpeg 不一定带它。
 */

const fontPath = (name: string) =>
  fileURLToPath(new URL(`../assets/fonts/${name}`, import.meta.url));

interface LoadedFont {
  font: Font;
  /** 字体里的多少个单位是一个字宽。 */
  unitsPerEm: number;
}
const load = (name: string): LoadedFont => {
  const face = new Face(new Blob(new Uint8Array(readFileSync(fontPath(name))).buffer));
  return { font: new Font(face), unitsPerEm: face.upem };
};
let fonts: { text: LoadedFont; emoji: LoadedFont } | null = null;
/** 用到时才读，两个一共 10 MB。 */
function getFonts() {
  fonts ??= { text: load('NotoSansSC-Bold.otf'), emoji: load('NotoEmoji.ttf') };
  return fonts;
}

/** 一行字的线条。原点在左边的基线上，一个字宽是 1，往下为正。 */
interface DrawnLine {
  paths: { d: string; x: number; y: number; scale: number }[];
  width: number;
}

/** 一段用同一种字体的字。 */
function addRun(line: DrawnLine, { font, unitsPerEm }: LoadedFont, text: string, scale: number) {
  const buffer = new TextBuffer();
  buffer.addText(text);
  buffer.guessSegmentProperties();
  shape(font, buffer);
  const positions = buffer.getGlyphPositions();
  const unit = scale / unitsPerEm;
  for (const [index, { codepoint: glyph }] of buffer.getGlyphInfos().entries()) {
    const { xAdvance = 0, xOffset = 0, yOffset = 0 } = positions[index] ?? {};
    const d = font.glyphToPath(glyph);
    if (d) line.paths.push({ d, x: line.width + xOffset * unit, y: -yOffset * unit, scale: unit });
    line.width += xAdvance * unit;
  }
}

function drawLine(text: string): DrawnLine {
  const { text: letters, emoji } = getFonts();
  const line: DrawnLine = { paths: [], width: 0 };
  /** 表情的字体里，一个表情有多宽。 */
  const emojiScale = EMOJI_WIDTH / (2600 / 2048);
  let run = '';
  let isRunEmoji = false;
  const flush = () => {
    if (run) addRun(line, isRunEmoji ? emoji : letters, run, isRunEmoji ? emojiScale : 1);
    run = '';
  };
  for (const grapheme of graphemesOf(text.toWellFormed())) {
    if (isEmoji(grapheme) !== isRunEmoji) flush();
    isRunEmoji = isEmoji(grapheme);
    run += grapheme;
  }
  flush();
  return line;
}

/** 把几行字画在一张图上，返回每个像素被盖住多少。 */
function toMask(
  { width, height }: { width: number; height: number },
  lines: readonly DrawnLine[],
  at: (line: DrawnLine, index: number) => { x: number; y: number; size: number },
): Mask {
  const canvas = createCanvas(width, height);
  for (const [index, line] of lines.entries()) {
    const { x, y, size } = at(line, index);
    for (const { d, scale, ...own } of line.paths) {
      canvas.draw(d, x + own.x * size, y + own.y * size, scale * size);
    }
  }
  return canvas.finish();
}

interface Layer {
  mask: Mask;
  /** 灰度，0 是黑。 */
  gray: number;
  opacity: number;
}
/** 从下往上叠起来，存成透明的 PNG。 */
function toPng(layers: readonly Layer[]): Promise<Buffer> {
  const [{ mask }] = layers as [Layer];
  const { width, height } = mask;
  const pixels = Buffer.alloc(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    let [alpha, light] = [0, 0];
    for (const layer of layers) {
      const own = (layer.mask.data[index] ?? 0) * layer.opacity;
      light = layer.gray * own + light * (1 - own);
      alpha = own + alpha * (1 - own);
    }
    if (alpha === 0) continue;
    const gray = Math.round(light / alpha);
    pixels.fill(gray, index * 4, index * 4 + 3);
    pixels[index * 4 + 3] = Math.round(alpha * 255);
  }
  return sharp(pixels, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 6 })
    .toBuffer();
}

/** 基线在一行的哪里：汉字的上边大约在基线以上 0.88，下边在基线以下 0.12。 */
const BASELINE = 0.88;

/**
 * 一条字幕。图和导出的画面一样宽，放在画面的哪里见 captionBox。白字，深色的描边和一圈淡影，亮的、暗的画面上都
 * 看得清。
 */
export async function drawCaption(
  lines: readonly string[],
  aspectRatio: AspectRatio,
  size: CaptionSize,
): Promise<Buffer> {
  const { width, height } = captionBox(aspectRatio, { size, place: 'low' }, lines.length);
  const fontSize = captionFontSize(aspectRatio, size);
  const widest = captionWidth(aspectRatio, size);
  const drawn = lines.map(drawLine);
  const lineHeight = fontSize * CAPTION_LINE_HEIGHT;
  const above = (height - lines.length * lineHeight) / 2;
  const letters = toMask({ width, height }, drawn, (line, index) => {
    // 断行时按最宽的算过，一般不会超。万一超了，把这一行缩小，不能画到画面外面去。
    const own = fontSize * Math.min(1, widest / Math.max(line.width, 0.01));
    return {
      x: (width - line.width * own) / 2,
      y: above + index * lineHeight + (lineHeight - own) / 2 + own * BASELINE,
      size: own,
    };
  });
  const outline = grow(letters, fontSize * 0.06);
  return toPng([
    { mask: grow(outline, fontSize * 0.05), gray: 0, opacity: 0.3 },
    { mask: outline, gray: 16, opacity: 0.92 },
    { mask: letters, gray: 255, opacity: 1 },
  ]);
}

/** 左上角的“AI 生成”。大小和位置见 labelBox。 */
export async function drawLabel(aspectRatio: AspectRatio): Promise<Buffer> {
  const box = labelBox(aspectRatio);
  const { width, height } = box;
  const line = drawLine(LABEL_TEXT);
  const fontSize = Math.min(34, (width * 0.76) / line.width);
  const letters = toMask(box, [line], () => ({
    x: (width - line.width * fontSize) / 2,
    y: (height - fontSize) / 2 + fontSize * BASELINE,
    size: fontSize,
  }));
  return toPng([
    { mask: roundedBox(width, height, height * 0.24), gray: 0, opacity: 0.5 },
    { mask: letters, gray: 255, opacity: 0.92 },
  ]);
}

/** 拼图里一格上面的那一条，写着是第几张。格子窄、写不下时缩小，不去掉字：少一个数字就成了另一张。 */
export async function drawTag(
  text: string,
  size: number,
  box: { width: number; height: number },
): Promise<Buffer> {
  const line = drawLine(text);
  const fontSize = Math.min(size, (box.width * 0.96) / Math.max(line.width, 0.01));
  const letters = toMask(box, [line], () => ({
    x: box.width * 0.02,
    y: (box.height - fontSize) / 2 + fontSize * BASELINE,
    size: fontSize,
  }));
  return toPng([{ mask: letters, gray: 255, opacity: 1 }]);
}

function roundedBox(width: number, height: number, radius: number): Mask {
  const data = Float32Array.from({ length: width * height }, (_, index) => {
    const [x, y] = [(index % width) + 0.5, Math.floor(index / width) + 0.5];
    const dx = Math.max(radius - x, x - (width - radius), 0);
    const dy = Math.max(radius - y, y - (height - radius), 0);
    return Math.min(1, Math.max(0, radius + 0.5 - Math.hypot(dx, dy)));
  });
  return { width, height, data };
}
