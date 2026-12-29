import { mediaUrl, type TimelinePicture, thumbnailUrl } from '@green-fruit/shared';

/** 时间条里的小图。够在高分屏上看清，每张只占几十 KB。 */
const POSTER_HEIGHT = 124;
/** 记住这么多张，再多就忘掉最久没用的。一集最多约 60 个镜头。 */
const KEPT = 160;
/** 一张最多等这么久，坏文件不能挡住后面的。 */
const PATIENCE_MS = 8000;
/** 两张之间歇一下，不和正在放的画面抢着解码。 */
const REST_MS = 30;

const kept = new Map<string, ImageBitmap>();
const waiting = new Map<
  string,
  { picture: TimelinePicture; aspect: number; done: Set<() => void> }
>();
let isWorking = false;

/** 视频从自己那一截的三分之一处取，开头常常还没有动作。 */
const momentOf = ({ fromMs, toMs }: { fromMs: number; toMs: number }) =>
  fromMs + (toMs - fromMs) / 3;

function keyOf(picture: TimelinePicture, aspect: number): string | null {
  if (picture.kind === 'blank') return null;
  if (picture.kind === 'still') return `${picture.imageId}:${aspect}`;
  return `${picture.mediaId}:${momentOf(picture)}`;
}

/** 已经取好的小图。没有时返回 null，用 requestPoster 去取。 */
export function posterOf(picture: TimelinePicture, aspect: number): ImageBitmap | null {
  const key = keyOf(picture, aspect);
  const found = key && kept.get(key);
  if (!key || !found) return null;
  // 移到最后，表示刚用过。
  kept.delete(key);
  kept.set(key, found);
  return found;
}

/**
 * 取一张小图，好了就调用 done。返回一个函数，不要了时调用。所有的小图共用一个看不见的播放器，一张一张
 * 地取，取完就放掉，所以镜头再多，也不会每个都留着一个视频。
 */
export function requestPoster(picture: TimelinePicture, aspect: number, done: () => void) {
  const key = keyOf(picture, aspect);
  if (!key) return () => {};
  const task = waiting.get(key) ?? { picture, aspect, done: new Set() };
  task.done.add(done);
  waiting.set(key, task);
  void work();
  return () => {
    task.done.delete(done);
    if (task.done.size === 0) waiting.delete(key);
  };
}

async function work() {
  if (isWorking) return;
  isWorking = true;
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  try {
    for (let next = waiting.entries().next(); !next.done; next = waiting.entries().next()) {
      const [key, { picture, aspect, done }] = next.value;
      // 取不到就空着，那一格仍然有编号和颜色。
      const poster = await grab(video, picture, aspect).catch(() => null);
      if (poster) keep(key, poster);
      waiting.delete(key);
      for (const listener of done) listener();
      await new Promise((resolve) => setTimeout(resolve, REST_MS));
    }
  } finally {
    video.removeAttribute('src');
    video.load();
    isWorking = false;
  }
}

function keep(key: string, poster: ImageBitmap) {
  kept.set(key, poster);
  const [oldest] = kept.keys();
  if (kept.size <= KEPT || oldest === undefined) return;
  kept.get(oldest)?.close();
  kept.delete(oldest);
}

async function grab(
  video: HTMLVideoElement,
  picture: TimelinePicture,
  aspect: number,
): Promise<ImageBitmap | null> {
  if (picture.kind === 'blank') return null;
  // 从头开始的用服务器做好的小图。合成一段的后几个镜头，要的是视频中间的画面，小图只有开头一帧。
  if (picture.kind === 'video' && picture.fromMs > 0) {
    video.src = mediaUrl(picture.mediaId);
    await happened(video, 'loadedmetadata');
    video.currentTime = momentOf(picture) / 1000;
    await happened(video, 'seeked');
    return shrink(video, video.videoWidth, video.videoHeight, video.videoWidth / video.videoHeight);
  }
  const image = new Image();
  image.src = thumbnailUrl(picture.kind === 'video' ? picture.mediaId : picture.imageId, 320);
  await image.decode();
  return shrink(image, image.naturalWidth, image.naturalHeight, aspect);
}

function happened(video: HTMLVideoElement, event: 'loadedmetadata' | 'seeked') {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const stop = new AbortController();
  const { signal } = stop;
  video.addEventListener(event, () => resolve(), { signal });
  video.addEventListener('error', () => reject(new Error('读不出画面')), { signal });
  const timer = setTimeout(() => reject(new Error('等得太久')), PATIENCE_MS);
  return promise.finally(() => {
    stop.abort();
    clearTimeout(timer);
  });
}

/** 按比例裁掉多余的边，再缩小。 */
function shrink(
  source: CanvasImageSource,
  width: number,
  height: number,
  aspect: number,
): ImageBitmap | null {
  const target = new OffscreenCanvas(Math.round(POSTER_HEIGHT * aspect), POSTER_HEIGHT);
  const pen = target.getContext('2d');
  if (!pen || width === 0 || height === 0) return null;
  const [cutWidth, cutHeight] =
    width / height > aspect ? [height * aspect, height] : [width, width / aspect];
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(
    source,
    (width - cutWidth) / 2,
    (height - cutHeight) / 2,
    cutWidth,
    cutHeight,
    0,
    0,
    target.width,
    target.height,
  );
  return target.transferToImageBitmap();
}
