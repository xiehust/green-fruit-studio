import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';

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
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', pixels),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}
