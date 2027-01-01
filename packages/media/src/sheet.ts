import sharp from 'sharp';
import { drawTag } from './caption.ts';

/** 一格：一张图，和写在它上面的是第几张。 */
export interface SheetTile {
  image: Buffer | RawImage;
  label: string;
}
/** 几张图排成一行。高度一样，各按自己的比例。 */
export interface SheetRow {
  tiles: SheetTile[];
  height: number;
}
/** 刚画好、还没有压缩的一张，一个点四个字节。 */
export interface RawImage {
  data: Uint8Array;
  width: number;
  height: number;
}
const GAP = 8;
/** 两行之间隔开一些，看得出是两份。 */
const ROW_GAP = 24;
const BACKGROUND = { r: 24, g: 26, b: 30 };

/**
 * 字有多大，跟着整张图走：图大了，模型看之前会先缩小，写死的字号那时就看不清了。
 */
const tagSize = (width: number, height: number) =>
  Math.round(Math.min(48, Math.max(22, Math.sqrt(width * height) / 45)));

const open = (image: Buffer | RawImage) =>
  Buffer.isBuffer(image)
    ? sharp(image)
    : sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } });

/**
 * 把几行图拼成一张 JPEG，给模型一眼看完。每一格是哪一张，写在画面上面紧挨着的一条里，不挡住画面：只靠文字说明“第几行是第几张”，模型会数错，
 * 把两张说反。
 */
export async function composeSheet(rows: readonly SheetRow[]): Promise<Buffer> {
  const sized = await Promise.all(
    rows.map(({ tiles, height }) =>
      Promise.all(
        tiles.map(async ({ image, label }) => {
          const { data, info } = await open(image)
            .rotate()
            .resize({ height })
            .png()
            .toBuffer({ resolveWithObject: true });
          return { data, label, width: info.width, height: info.height };
        }),
      ),
    ),
  );
  const width = Math.max(
    ...sized.map((row) => row.reduce((sum, one) => sum + one.width + GAP, GAP)),
  );
  const pictures = rows.reduce((sum, { height }) => sum + height + ROW_GAP, 0);
  const fontSize = tagSize(width, pictures);
  const strip = Math.ceil(fontSize * 1.5);
  let top = GAP;
  const placed: { input: Buffer; left: number; top: number }[] = [];
  for (const row of sized) {
    let left = GAP;
    for (const one of row) {
      const tag = await drawTag(one.label, fontSize, { width: one.width, height: strip });
      placed.push({ input: tag, left, top }, { input: one.data, left, top: top + strip });
      left += one.width + GAP;
    }
    top += strip + Math.max(0, ...row.map((one) => one.height)) + ROW_GAP;
  }
  return sharp({
    create: { width, height: top - ROW_GAP + GAP, channels: 3, background: BACKGROUND },
  })
    .composite(placed)
    .jpeg({ quality: 80 })
    .toBuffer();
}
