import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 用程序生成一张纯色图片。每次颜色不同，方便在界面上分辨。 */
export function makeImage({
  width = 600,
  height = 800,
  format = 'png' as 'png' | 'jpeg' | 'webp' | 'gif' | 'tiff' | 'avif',
  color = '#3f7a28',
} = {}): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } })
    .toFormat(format)
    .toBuffer();
}

/** 很小的 PNG，声称的画面却很大，也就是“解压炸弹”。画面数据全是 0，压缩后几乎不占空间。 */
export function makePngBomb(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([1, 0], 8); // 每像素 1 位，灰度
  const pixels = deflateSync(Buffer.alloc((1 + Math.ceil(width / 8)) * height), { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', pixels),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 两帧的动态 PNG。只认识普通 PNG 的程序会把它当成静态图片。 */
export async function makeAnimatedPng(): Promise<Buffer> {
  const [first, second] = await Promise.all(
    ['#ff0000', '#00ff00'].map(async (color) => readPngChunks(await makeImage({ color }))),
  );
  const frame = (sequence: number) => {
    const control = Buffer.alloc(26);
    control.writeUInt32BE(sequence, 0);
    control.set(first?.header.subarray(0, 8) ?? [], 4); // 宽和高
    control.writeUInt16BE(1, 20); // 每帧 1/2 秒
    control.writeUInt16BE(2, 22);
    return pngChunk('fcTL', control);
  };
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', first?.header ?? Buffer.alloc(0)),
    pngChunk('acTL', Buffer.from([0, 0, 0, 2, 0, 0, 0, 0])), // 2 帧，一直循环
    frame(0),
    pngChunk('IDAT', first?.pixels ?? Buffer.alloc(0)),
    frame(1),
    pngChunk('fdAT', Buffer.concat([Buffer.from([0, 0, 0, 2]), second?.pixels ?? Buffer.alloc(0)])),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 在画面数据之前加一段文字说明的 PNG。 */
export async function makePngWithText(text: string): Promise<Buffer> {
  const { header, pixels } = readPngChunks(await makeImage());
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('tEXt', Buffer.from(`Comment\0${text}`)),
    pngChunk('IDAT', pixels),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function readPngChunks(png: Buffer) {
  const pixels: Buffer[] = [];
  let header = Buffer.alloc(0);
  for (let offset = 8; offset < png.length; ) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('latin1', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') header = Buffer.from(data);
    if (type === 'IDAT') pixels.push(data);
    offset += length + 12;
  }
  return { header, pixels: Buffer.concat(pixels) };
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}
