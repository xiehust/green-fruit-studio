import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { IMAGE_LIMITS, type ThumbnailWidth } from '@green-fruit/shared';
import sharp from 'sharp';
import { runFfmpeg } from './audio-video.ts';
import { limitConcurrency } from './limit.ts';
import type { MediaStore } from './store.ts';

/** 声音之类的文件没有画面。message 可以直接显示给用户。 */
export class NoPictureError extends Error {}

/** 最多同时做几张。第一次打开一集时会一下子要几十张，视频每张都要启动一次 FFmpeg。 */
const AT_ONCE = 4;

/**
 * 图片缩小之后的样子，或者视频开头的一帧。做好的存在磁盘上，同一张同时有几个人要时只做一次。
 */
export function createThumbnails(media: MediaStore) {
  const limited = limitConcurrency(AT_ONCE);
  const making = new Map<string, Promise<Buffer>>();
  const never = new AbortController().signal;

  async function make(file: { id: string; contentType: string }, width: ThumbnailWidth) {
    const bytes = await limited(() => render(media, file, width), never);
    // 存不下也照样给看，下次再做。
    await media.writeThumbnail(file.id, width, bytes).catch(() => {});
    return bytes;
  }

  return {
    async read(file: { id: string; contentType: string }, width: ThumbnailWidth): Promise<Buffer> {
      const saved = await media.readThumbnail(file.id, width);
      if (saved) return saved;
      const key = `${file.id} ${width}`;
      const running = making.get(key) ?? make(file, width).finally(() => making.delete(key));
      making.set(key, running);
      return running;
    },
  };
}

async function render(
  media: MediaStore,
  { id, contentType }: { id: string; contentType: string },
  width: ThumbnailWidth,
): Promise<Buffer> {
  if (contentType.startsWith('image/')) return shrink(media.localPath(id), width);
  if (!contentType.startsWith('video/')) throw new NoPictureError('这个文件没有画面');
  const directory = await media.createTemporary();
  try {
    const frame = join(directory, 'frame.png');
    // 从开头一点点的地方取一帧，避免有的视频第一帧是黑的。
    const input = ['-ss', '0.1', '-protocol_whitelist', 'file', '-i', media.localPath(id)];
    await runFfmpeg([...input, '-map', '0:v:0', '-frames:v', '1'], frame);
    return await shrink(frame, width);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const shrink = (path: string, width: ThumbnailWidth) =>
  sharp(path, { limitInputPixels: IMAGE_LIMITS.maxPixels })
    .autoOrient()
    .resize({ width, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();
