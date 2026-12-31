import sharp from 'sharp';
import type { RawImage } from './sheet.ts';

/**
 * 从空景里取一块当背景，把画好的小人贴上去，存成 JPEG。crop 按空景的宽和高算，0 到 1；高照要的画幅算。figures 除了人
 * 都是透明的，没有人时是 null。
 */
export async function composeStill(
  plate: string,
  crop: { x: number; y: number; width: number },
  size: { width: number; height: number },
  figures: RawImage | null,
): Promise<Buffer> {
  const { data, info } = await sharp(plate, { failOn: 'error' })
    .autoOrient()
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const width = Math.max(1, Math.min(info.width, Math.round(crop.width * info.width)));
  const height = Math.max(1, Math.min(info.height, Math.round((width * size.height) / size.width)));
  const region = {
    ...{ width, height },
    left: Math.min(info.width - width, Math.round(crop.x * info.width)),
    top: Math.min(info.height - height, Math.round(crop.y * info.height)),
  };
  const { width: wide, height: tall, channels } = info;
  return sharp(data, { raw: { width: wide, height: tall, channels } })
    .extract(region)
    .resize(size.width, size.height, { fit: 'fill' })
    .composite(
      figures
        ? [
            {
              input: figures.data as Buffer,
              raw: { width: figures.width, height: figures.height, channels: 4 },
            },
          ]
        : [],
    )
    .jpeg({ quality: 94 })
    .toBuffer();
}
