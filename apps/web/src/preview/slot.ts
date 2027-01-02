import {
  type AspectRatio,
  type Clip,
  fillsFrame,
  mediaUrl,
  SHOT_SIZE_LABELS,
} from '@green-fruit/shared';

/** 差得不多就不再定位。 */
const AIM_TOLERANCE_MS = 20;
/** 24 帧时的一帧。结尾早停一帧，不会露出视频里后面那个镜头。 */
const FRAME_MS = 42;
/** 画面和时钟差这么多以内不用管。 */
const IN_SYNC_MS = 12;
/** 差到这么多就直接跳过去，再少就用快一点或慢一点追上，看不出来。 */
const JUMP_MS = 150;
const CATCH_UP_MS = 250;
const MAX_RATE_CHANGE = 0.25;
/** 地点图从多大慢慢推到多大。 */
const PUSH_FROM = 1.02;
const PUSH_BY = 0.08;
/** 在系统里选了减少动态效果的，地点图不推近。样式里的规则管不到程序改的大小。 */
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string) => {
  const created = document.createElement(tag);
  created.className = className;
  return created;
};

/**
 * 画面的一层，能放视频、图片或文字。几层叠在一起，换镜头时只把准备好的那一层放到最上面，所以没有黑屏。
 * 等着的那几层盖在下面，不能用 display: none，否则浏览器不解码。
 */
export class Slot {
  readonly root = element('div', 'preview-slot');
  readonly #video = element('video', 'preview-video');
  readonly #image = element('img', 'preview-image');
  readonly #card = element('div', 'preview-card');
  readonly #size = element('strong', 'preview-card-size');
  readonly #action = element('span', 'preview-card-action');
  readonly #onSettled: (slot: Slot) => void;
  clip: Clip | null = null;
  /** 画面停在要的地方，马上能放。 */
  isReady = false;
  hasFailed = false;
  #aimMs = 0;
  /** 和导出来的一样：图不推近，也不写字。 */
  readonly #isExact: boolean;
  #load = 0;

  constructor(
    onSettled: (slot: Slot) => void,
    onProgress: (slot: Slot) => void,
    { isExact, aspectRatio }: { isExact: boolean; aspectRatio: AspectRatio },
  ) {
    this.#onSettled = onSettled;
    this.#isExact = isExact;
    const video = this.#video;
    // 声音都由 Sounds 放，包括视频自己的：这里的画面要追赶声音，会调快调慢，声音不能跟着变。
    video.muted = true;
    video.playsInline = true;
    video.disablePictureInPicture = true;
    video.tabIndex = -1;
    this.#image.alt = '';
    // 空着的样式里就不显示。
    if (!isExact) this.#card.append(this.#size, this.#action);
    this.root.append(video, this.#image, this.#card);
    this.root.setAttribute('aria-hidden', 'true');
    // 知道视频多大之后，才知道要不要铺满。写在 #check 前面：标成准备好时已经放对了。
    video.addEventListener('loadedmetadata', () => {
      const { videoWidth: width, videoHeight: height } = video;
      video.classList.toggle('fills', fillsFrame({ width, height }, aspectRatio));
    });
    for (const event of ['loadedmetadata', 'loadeddata', 'canplay', 'seeked'] as const) {
      video.addEventListener(event, () => this.#check());
    }
    // 收到了新的内容才有，断着的时候没有。
    video.addEventListener('progress', () => onProgress(this));
    video.addEventListener('error', () => {
      if (this.clip?.picture.kind === 'video' && video.getAttribute('src')) this.fail();
    });
  }

  /** 准备好这一截，停在 mediaMs（视频里的时间）。 */
  load(clip: Clip, mediaMs: number) {
    this.clip = clip;
    this.isReady = false;
    this.hasFailed = false;
    this.#load += 1;
    const load = this.#load;
    const { picture, first } = clip;
    this.root.dataset.kind = picture.kind;
    this.root.dataset.shot = first.shotId;
    this.#size.textContent = first.size ? SHOT_SIZE_LABELS[first.size] : '';
    this.#action.textContent = first.action;
    if (picture.kind !== 'video') this.#releaseVideo();
    if (picture.kind !== 'still') this.#image.removeAttribute('src');
    if (picture.kind === 'blank') return this.#settle();
    const url = mediaUrl(picture.kind === 'video' ? picture.mediaId : picture.imageId);
    if (picture.kind === 'video') {
      if (this.#video.getAttribute('src') !== url) {
        this.#video.preload = 'auto';
        this.#video.src = url;
      }
      return this.aim(mediaMs);
    }
    this.#image.src = url;
    // 图片没有读到时，照样有纯色和文字，不用跳过。
    void this.#image
      .decode()
      .catch(() => {
        // 途中换了别的，前一次也会算作没有读到，不能标到后一次上。
        if (load === this.#load) this.root.dataset.kind = 'blank';
      })
      .then(() => {
        if (load === this.#load) this.#settle();
      });
  }

  /** 停在视频里的这个时间，准备从这里放。 */
  aim(mediaMs: number) {
    if (this.clip?.picture.kind !== 'video' || this.hasFailed) return;
    const video = this.#video;
    video.pause();
    video.playbackRate = 1;
    this.#aimMs = mediaMs;
    // 已经停在那里，不用再定位一次。
    const isThere = Math.abs(video.currentTime * 1000 - mediaMs) <= AIM_TOLERANCE_MS;
    if (this.isReady && isThere && !video.seeking) return;
    this.isReady = false;
    this.#check();
  }

  #check() {
    const video = this.#video;
    if (this.clip?.picture.kind !== 'video' || this.isReady || this.hasFailed) return;
    if (video.readyState < HTMLMediaElement.HAVE_METADATA || video.seeking) return;
    // 正好在两帧之间时可能算到前一帧，所以多 1 毫秒。
    const wanted = Math.min((this.#aimMs + 1) / 1000, video.duration);
    if (Math.abs(video.currentTime - wanted) * 1000 > AIM_TOLERANCE_MS) {
      video.currentTime = wanted;
      return;
    }
    const isNearEnd = video.duration - wanted < 0.2;
    const enough = isNearEnd
      ? HTMLMediaElement.HAVE_CURRENT_DATA
      : HTMLMediaElement.HAVE_FUTURE_DATA;
    if (video.readyState >= enough) this.#settle();
  }

  #settle() {
    this.isReady = true;
    this.#onSettled(this);
  }

  /** 标成没有读到。写明是哪一截时，换成显示那一截的说明。 */
  fail(clip = this.clip) {
    if (clip !== this.clip) this.release();
    this.clip = clip;
    this.hasFailed = true;
    this.isReady = false;
    this.root.dataset.kind = 'failed';
    this.#onSettled(this);
  }

  /** 开始放，或者接着放。 */
  start() {
    if (this.clip?.picture.kind !== 'video') return;
    // 还没真的开始就又停了，浏览器会报错，不用管。真的放不了时，由 sync 发现画面没有动。
    if (this.#video.paused && !this.#video.ended) this.#video.play().catch(() => {});
  }

  /**
   * 从停着的地方开始放。返回一个函数，说画面已经动了多久，毫秒；还没有动时是 0。这一截没有会动的画面时
   * 为 null。
   */
  launch(elapsedMs: number): (() => number) | null {
    const picture = this.clip?.picture;
    if (picture?.kind !== 'video' || this.#isPast(elapsedMs)) return null;
    const from = this.#video.currentTime;
    this.start();
    return () => Math.max(0, this.#video.currentTime - from) * 1000;
  }

  /** 视频比镜头短，已经放完自己的那一截。一样长的不算，正好换下一个。 */
  #isPast(elapsedMs: number): boolean {
    if (this.clip?.picture.kind !== 'video') return false;
    const { picture, startMs, endMs } = this.clip;
    const lengthMs = picture.toMs - picture.fromMs;
    return endMs - startMs > lengthMs && elapsedMs >= lengthMs - FRAME_MS;
  }

  stop() {
    this.#video.pause();
  }

  /**
   * 让画面跟上时钟。elapsedMs 是这一截已经放了多久。返回 false 表示下载跟不上，画面停住了，
   * 要让声音也停下来等。
   */
  sync(elapsedMs: number, isPlaying: boolean): boolean {
    if (!this.clip) return true;
    const { picture, startMs, endMs } = this.clip;
    if (picture.kind === 'still') {
      const pushed = PUSH_FROM + PUSH_BY * Math.min(1, elapsedMs / (endMs - startMs));
      const scale = reducedMotion.matches || this.#isExact ? 1 : pushed;
      this.#image.style.transform = `scale(${scale.toFixed(4)})`;
    }
    if (picture.kind !== 'video' || !isPlaying) return true;
    const video = this.#video;
    const expected = picture.fromMs + elapsedMs;
    if (this.#isPast(elapsedMs)) {
      // 停在最后一帧。
      video.pause();
      return true;
    }
    this.start();
    const drift = video.currentTime * 1000 - expected;
    if (drift < -JUMP_MS && video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) return false;
    if (Math.abs(drift) > JUMP_MS) {
      if (!video.seeking) video.currentTime = expected / 1000;
      return true;
    }
    const change = Math.abs(drift) < IN_SYNC_MS ? 0 : -drift / CATCH_UP_MS;
    const rate = 1 + Math.max(-MAX_RATE_CHANGE, Math.min(MAX_RATE_CHANGE, change));
    if (Math.abs(video.playbackRate - rate) > 0.01) video.playbackRate = rate;
    return true;
  }

  #releaseVideo() {
    if (!this.#video.hasAttribute('src')) return;
    this.#video.pause();
    // 只去掉地址，浏览器不会放掉已经下载和解码的内容，要再 load 一次。
    this.#video.removeAttribute('src');
    this.#video.load();
  }

  /** 放掉占用的内存。 */
  release() {
    this.#load += 1;
    this.clip = null;
    this.isReady = false;
    this.hasFailed = false;
    this.#releaseVideo();
    this.#image.removeAttribute('src');
    delete this.root.dataset.kind;
    delete this.root.dataset.shot;
  }
}
