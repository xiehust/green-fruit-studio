import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { IMAGE_LIMITS, type ThumbnailWidth } from '@green-fruit/shared';
import sharp from 'sharp';
import { runFfmpeg } from './audio-video.ts';
import { limitConcurrency } from './limit.ts';
import type { MediaStore, ThumbnailFrame } from './store.ts';

/** 声音之类的文件没有画面。message 可以直接显示给用户。 */
export class NoPictureError extends Error {}

/** 最多同时做几张。第一次打开一集时会一下子要几十张，视频每张都要启动一次 FFmpeg。 */
const AT_ONCE = 4;

interface Making {
  bytes: Promise<Buffer>;
  /** 还有几个人在等。都走了、又还没轮到它时，就不做了。 */
  waiting: number;
  stop: AbortController;
}

/**
 * 图片缩小之后的样子，或者视频里的一帧。做好的存在磁盘上，同一张同时有几个人要时只做一次。
 */
export function createThumbnails(media: MediaStore) {
  const limited = limitConcurrency(AT_ONCE);
  const making = new Map<string, Making>();

  function make(key: string, file: MediaFile, frame: ThumbnailFrame): Making {
    const stop = new AbortController();
    const work = async () => {
      try {
        const bytes = await limited(() => render(media, file, frame), stop.signal);
        // 存不下也照样给看，下次再做。
        await media.writeThumbnail(file.id, frame, bytes).catch(() => {});
        return bytes;
      } finally {
        if (making.get(key)?.stop === stop) making.delete(key);
      }
    };
    return { bytes: work(), waiting: 0, stop };
  }

  return {
    /** signal 中断表示这个人不等了，例如关掉了页面。 */
    async read(file: MediaFile, frame: ThumbnailFrame, signal: AbortSignal): Promise<Buffer> {
      const saved = await media.readThumbnail(file.id, frame);
      if (saved) return saved;
      signal.throwIfAborted();
      const key = `${file.id} ${frame.width} ${frame.atMs}`;
      const current = making.get(key) ?? make(key, file, frame);
      making.set(key, current);
      current.waiting += 1;
      const leave = () => {
        current.waiting -= 1;
        if (current.waiting > 0) return;
        // 马上拿掉：之后再有人要，重新做一张，不接着等一个已经不做的。
        if (making.get(key) === current) making.delete(key);
        current.stop.abort();
      };
      signal.addEventListener('abort', leave, { once: true });
      try {
        return await current.bytes;
      } finally {
        signal.removeEventListener('abort', leave);
      }
    },
  };
}

interface MediaFile {
  id: string;
  contentType: string;
}

async function render(
  media: MediaStore,
  { id, contentType }: MediaFile,
  { width, atMs }: ThumbnailFrame,
): Promise<Buffer> {
  if (contentType.startsWith('image/')) return shrink(media.localPath(id), width);
  if (!contentType.startsWith('video/')) throw new NoPictureError('这个文件没有画面');
  const directory = await media.createTemporary();
  try {
    const frame = join(directory, 'frame.png');
    // 从开头一点点的地方取一帧，避免有的视频第一帧是黑的。
    const input = [
      '-ss',
      String((atMs + 100) / 1000),
      '-protocol_whitelist',
      'file',
      '-i',
      media.localPath(id),
    ];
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
