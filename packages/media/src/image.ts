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

/**
 * 按方向信息转正，边长超过上限时等比缩小。本来就合适的返回 null，直接用原图。
 * 原图不改，结果另存一份。
 */
export async function fitImage(path: string, maxSide: number): Promise<Buffer | null> {
  const source = sharp(path, { failOn: 'error', limitInputPixels: IMAGE_LIMITS.maxPixels });
  const { width, height, orientation = 1, format } = await source.metadata();
  if (orientation === 1 && Math.max(width, height) <= maxSide) return null;
  const fitted = source
    .autoOrient()
    .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true });
  // 有损格式用高质量重新编码，尽量不损失细节。
  if (format === 'jpeg') return fitted.jpeg({ quality: 95 }).toBuffer();
  if (format === 'webp') return fitted.webp({ quality: 95 }).toBuffer();
  return fitted.png().toBuffer();
}
