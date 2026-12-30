import sharp from 'sharp';

/** 几张图排成一行。高度一样，各按自己的比例。 */
export interface SheetRow {
  images: (Buffer | RawImage)[];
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

const open = (image: Buffer | RawImage) =>
  Buffer.isBuffer(image)
    ? sharp(image)
    : sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } });

/** 把几行图拼成一张 JPEG，给模型一眼看完。图里不写字：服务器上不一定有字体，哪一行是什么由文字说明。 */
export async function composeSheet(rows: readonly SheetRow[]): Promise<Buffer> {
  const sized = await Promise.all(
    rows.map(({ images, height }) =>
      Promise.all(
        images.map(async (image) => {
          const { data, info } = await open(image)
            .rotate()
            .resize({ height })
            .png()
            .toBuffer({ resolveWithObject: true });
          return { data, width: info.width, height: info.height };
        }),
      ),
    ),
  );
  const width = Math.max(
    ...sized.map((row) => row.reduce((sum, one) => sum + one.width + GAP, GAP)),
  );
  let top = GAP;
  const placed = sized.flatMap((row) => {
    let left = GAP;
    const own = row.map((one) => {
      const at = { input: one.data, left, top };
      left += one.width + GAP;
      return at;
    });
    top += Math.max(0, ...row.map((one) => one.height)) + ROW_GAP;
    return own;
  });
  return sharp({
    create: { width, height: top - ROW_GAP + GAP, channels: 3, background: BACKGROUND },
  })
    .composite(placed)
    .jpeg({ quality: 80 })
    .toBuffer();
}
