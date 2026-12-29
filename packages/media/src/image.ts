import { stat } from 'node:fs/promises';
import { IMAGE_LIMITS, type ImageInfo, imageProblem } from '@green-fruit/shared';
import sharp from 'sharp';

// 只保留这三种格式的解码器，其他格式（包括 SVG）在读取时就会被拒绝。对整个进程生效。
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({
  operation: ['VipsForeignLoadPng', 'VipsForeignLoadJpeg', 'VipsForeignLoadWebp'],
});

const CONTENT_TYPES = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
} as const;

/** 图片不能用。message 可以直接显示给用户。 */
export class UnsuitableImageError extends Error {}

/**
 * 按内容判断是不是能用的图片，不看文件名和请求头。先只读文件头里的尺寸，合格后才完整解码，
 * 所以很小的文件声称有巨大的画面时，不会占用内存。
 */
export async function inspectImage(bytes: Uint8Array): Promise<ImageInfo> {
  const notAnImage = () =>
    new UnsuitableImageError('这不是能识别的图片。请上传 PNG、JPEG 或 WebP 图片');
  const metadata = await readHeader(bytes).catch(() => {
    throw notAnImage();
  });
  const contentType = CONTENT_TYPES[metadata.format as keyof typeof CONTENT_TYPES];
  if (!contentType) throw notAnImage();
  if ((metadata.pages ?? 1) > 1 || (metadata.format === 'png' && isAnimatedPng(bytes))) {
    throw new UnsuitableImageError('不能使用动图，请上传静态图片');
  }

  const { width, height } = metadata.autoOrient;
  const problem = imageProblem({ width, height });
  if (problem) throw new UnsuitableImageError(problem);

  try {
    await sharp(bytes, {
      failOn: 'error',
      sequentialRead: true,
      limitInputPixels: IMAGE_LIMITS.maxPixels,
    })
      .resize(16)
      .raw()
      .toBuffer();
  } catch {
    throw new UnsuitableImageError('图片不完整或已损坏，请换一张');
  }
  return { contentType, byteSize: bytes.byteLength, width, height };
}

/**
 * 只读文件头，所以不限制像素，尺寸由 imageProblem 判断。
 * 写成 async，因为内容为空时 sharp() 会直接抛错，而不是返回失败的 Promise。
 */
async function readHeader(bytes: Uint8Array) {
  return sharp(bytes, { limitInputPixels: false }).metadata();
}

/** 动态 PNG 在画面数据（IDAT）之前有一个 acTL 块。sharp 只读第一帧，不会说明它是动图。 */
function isAnimatedPng(bytes: Uint8Array): boolean {
  const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 前 8 个字节是文件标识。之后每块依次是长度、类型、内容和校验码。
  for (let offset = 8; offset + 8 <= png.length; offset += png.readUInt32BE(offset) + 12) {
    const type = png.toString('latin1', offset + 4, offset + 8);
    if (type === 'acTL') return true;
    if (type === 'IDAT') return false;
  }
  return false;
}

/** 供应商对一张图片的上限。 */
export interface ImageFit {
  maxSide: number;
  /** 没有限制时为 null。 */
  maxPixels: number | null;
  /** 文件要小于这么多字节。 */
  maxBytes: number;
}

/**
 * 按方向信息转正，边长、总像素或文件大小超过上限时等比缩小。本来就合适的返回 null，直接用原图。
 * 原图不改，结果另存一份。
 */
export async function fitImage(
  path: string,
  { maxSide, maxPixels, maxBytes }: ImageFit,
): Promise<Buffer | null> {
  const open = () => sharp(path, { failOn: 'error', limitInputPixels: IMAGE_LIMITS.maxPixels });
  const { orientation = 1, format, autoOrient } = await open().metadata();
  const { width, height } = autoOrient;
  const scale = Math.min(
    1,
    maxSide / Math.max(width, height),
    Math.sqrt((maxPixels ?? Number.POSITIVE_INFINITY) / (width * height)),
  );
  if (orientation === 1 && scale === 1 && (await stat(path)).size < maxBytes) return null;

  // 重新编码后文件仍然可能太大，主要是 PNG，再缩小一些，直到放得下。
  for (let smaller = scale; ; smaller *= 0.8) {
    const fitted = open()
      .autoOrient()
      .resize({
        width: Math.max(1, Math.floor(width * smaller)),
        height: Math.max(1, Math.floor(height * smaller)),
        fit: 'fill',
      });
    // 有损格式用高质量重新编码，尽量不损失细节。
    const encoded =
      format === 'jpeg'
        ? fitted.jpeg({ quality: 95 })
        : format === 'webp'
          ? fitted.webp({ quality: 95 })
          : fitted.png();
    const bytes = await encoded.toBuffer();
    if (bytes.byteLength < maxBytes) return bytes;
  }
}

/** 从一张图里裁出一块，存成 PNG，不再损失细节。 */
export const cropImage = (
  path: string,
  region: { left: number; top: number; width: number; height: number },
): Promise<Buffer> =>
  sharp(path, { failOn: 'error', limitInputPixels: IMAGE_LIMITS.maxPixels })
    .extract(region)
    .png()
    .toBuffer();
