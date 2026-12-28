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
  // 这一步只读文件头，所以不限制像素，尺寸由下面的 imageProblem 判断。
  const metadata = await sharp(bytes, { limitInputPixels: false })
    .metadata()
    .catch(() => {
      throw notAnImage();
    });
  const contentType = CONTENT_TYPES[metadata.format as keyof typeof CONTENT_TYPES];
  if (!contentType) throw notAnImage();
  if ((metadata.pages ?? 1) > 1) throw new UnsuitableImageError('不能使用动图，请上传静态图片');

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
