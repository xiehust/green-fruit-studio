import { mediaUrl } from '@green-fruit/shared';

/**
 * 列表里的小画面：从视频开头取一帧画下来，之后不再留着那个视频。
 *
 * 一页里能同时有的视频是有限的（Chrome 是 75 个），一集几十个镜头，再加上候选和预演就会超过，后面的
 * 都打不开。画下来的只有很小一张，记在内存里，换页面再回来不用重新读。
 */
const HEIGHT = 160;
const AT_ONCE = 4;
const LIMIT_MS = 15_000;

const frames = new Map<string, Promise<ImageBitmap | null>>();
const waiting: (() => void)[] = [];
let running = 0;

/** 没读到时是 null，下次再要会重新读。 */
export function frameOf(videoId: string): Promise<ImageBitmap | null> {
  const known = frames.get(videoId);
  if (known) return known;
  const frame = inTurn(() => draw(videoId)).catch(() => null);
  frames.set(videoId, frame);
  void frame.then((bitmap) => {
    if (!bitmap) frames.delete(videoId);
  });
  return frame;
}

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else running += 1;
  try {
    return await work();
  } finally {
    // 直接把位置让给下一个，数目不变。
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

async function draw(videoId: string): Promise<ImageBitmap> {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  video.playsInline = true;
  // 从开头一点点的地方取，避免有的视频第一帧是黑的。
  video.src = `${mediaUrl(videoId)}#t=0.1`;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('读得太久')), LIMIT_MS);
      video.addEventListener('loadeddata', () => {
        clearTimeout(timer);
        resolve();
      });
      video.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('没有读到'));
      });
    });
    const resizeWidth = Math.round((HEIGHT * video.videoWidth) / video.videoHeight);
    return await createImageBitmap(video, { resizeWidth, resizeHeight: HEIGHT });
  } finally {
    // 去掉地址才会马上放掉这个视频。
    video.removeAttribute('src');
    video.load();
  }
}
