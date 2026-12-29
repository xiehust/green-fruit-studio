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
 * 取一张小图，好了就调用 done。返回一个函数，不要了时调用。取完就放掉，所以镜头再多，也不会每个都
 * 留着一个视频。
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

/**
 * 平时一张一张地取：同时取几张会和正在放的画面抢着解码，换镜头会晚。一张过了 SLOW_MS 还没有取到时，才让
 * 后面的先取，最多同时等这么多张。
 */
const LANES = 3;
const SLOW_MS = 1000;
let lanes = 0;
/** 正在取的。 */
const taken = new Set<string>();
/** 其中很久没有取到的。 */
const slow = new Set<string>();

async function work() {
  // 有一条正常在取的就够了。
  if (lanes > slow.size || lanes >= LANES || !nextTask()) return;
  lanes += 1;
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  try {
    for (let next = nextTask(); next; next = nextTask()) {
      const [key, { picture, aspect }] = next;
      taken.add(key);
      const timer = setTimeout(() => {
        slow.add(key);
        void work();
      }, SLOW_MS);
      // 取不到就空着，那一格仍然有编号和颜色。
      const poster = kept.get(key) ?? (await grab(video, picture, aspect).catch(() => null));
      clearTimeout(timer);
      slow.delete(key);
      taken.delete(key);
      if (poster) keep(key, poster);
      // 取的途中可能有人不要了又重新登记，例如改了窗口大小，所以取完再看现在是谁在等。
      const task = waiting.get(key);
      waiting.delete(key);
      for (const listener of task?.done ?? []) listener();
      // 等它的时候已经有别的接着取了。
      if (lanes - slow.size > 1) break;
      await new Promise((resolve) => setTimeout(resolve, REST_MS));
    }
  } finally {
    video.removeAttribute('src');
    video.load();
    lanes -= 1;
  }
}

const nextTask = () => [...waiting].find(([key]) => !taken.has(key));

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
  try {
    await within(image.decode());
  } catch (error) {
    // 不要了，别再占着连接。
    image.src = '';
    throw error;
  }
  return shrink(image, image.naturalWidth, image.naturalHeight, aspect);
}

/** 等得太久就算取不到。 */
function within<T>(work: Promise<T>): Promise<T> {
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => late.reject(new Error('等得太久')), PATIENCE_MS);
  return Promise.race([work, late.promise]).finally(() => clearTimeout(timer));
}

function happened(video: HTMLVideoElement, event: 'loadedmetadata' | 'seeked') {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const stop = new AbortController();
  const { signal } = stop;
  video.addEventListener(event, () => resolve(), { signal });
  video.addEventListener('error', () => reject(new Error('读不出画面')), { signal });
  return within(promise).finally(() => stop.abort());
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
