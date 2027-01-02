import {
  type AspectRatio,
  captionAt,
  captionBox,
  type FinalPlan,
  type FinalTitle,
  FRAME_SIZES,
  labelBox,
  levelAt,
  titleBox,
  titleLevelAt,
} from '@green-fruit/shared';

/** 提前这么久把字幕的图下载好，放到时马上能换上。 */
const AHEAD_MS = 15_000;

const captionUrl = (lines: readonly string[], size: string, aspect: AspectRatio) =>
  `/api/captions?${new URLSearchParams({ text: lines.join('\n'), size, aspect })}`;

const titleUrl = ({ lines, kind, place }: FinalTitle, aspect: AspectRatio) =>
  `/api/captions/title?${new URLSearchParams({ text: lines.join('\n'), kind, place, aspect })}`;
/** 正在打字时，停下来这么久才去画。画一张要零点几秒，不能每个字都画。 */
const TYPING_MS = 350;

/**
 * 成片页里盖在画面上的：字幕、片名、“AI 生成”，和渐入渐出的黑。字幕和片名是服务器画好的图，和导出时叠上去的是同一张。
 * 每一帧都可能变，所以直接改页面，不经过 React。
 */
export class Overlays {
  readonly root = document.createElement('div');
  readonly #label = document.createElement('img');
  readonly #black = document.createElement('div');
  /** 已经下载的字幕，按地址。 */
  readonly #images = new Map<string, HTMLImageElement>();
  /** 片名和名单，按编号。 */
  readonly #titles = new Map<string, HTMLImageElement>();
  #drawing: ReturnType<typeof setTimeout> | undefined;
  #plan: FinalPlan | null = null;
  #shown: HTMLImageElement | null = null;
  #at = 0;
  #isPlaying = false;

  constructor() {
    this.root.className = 'final-overlays';
    this.#label.className = 'final-label';
    this.#label.alt = '';
    this.#black.className = 'final-black';
    this.root.append(this.#label, this.#black);
  }

  setPlan(plan: FinalPlan) {
    this.#plan = plan;
    const { aspectRatio } = plan.timeline;
    this.#label.classList.toggle('shown', plan.labeled);
    if (plan.labeled) {
      const url = `/api/captions/label?${new URLSearchParams({ aspect: aspectRatio })}`;
      if (this.#label.getAttribute('src') !== url) this.#label.src = url;
      place(this.#label, aspectRatio, labelBox(aspectRatio));
    }
    clearTimeout(this.#drawing);
    // 第一次、正放着的马上画，改字的时候等他停下来。
    if (this.#titles.size === 0 || this.#isPlaying) this.#loadTitles(plan);
    else this.#drawing = setTimeout(() => this.#loadTitles(plan), TYPING_MS);
    this.move(this.#at, this.#isPlaying);
  }

  #loadTitles({ titles, timeline: { aspectRatio } }: FinalPlan) {
    for (const [key, image] of this.#titles) {
      if (titles.some((title) => title.key === key)) continue;
      image.remove();
      this.#titles.delete(key);
    }
    for (const title of titles) {
      const url = titleUrl(title, aspectRatio);
      let image = this.#titles.get(title.key);
      if (!image) {
        image = document.createElement('img');
        image.className = 'final-caption';
        this.#titles.set(title.key, image);
      }
      // 先后和导出时一样：在字幕上面，在“AI 生成”下面。
      this.root.insertBefore(image, this.#label);
      if (image.getAttribute('src') === url) continue;
      image.src = url;
      image.alt = title.lines.join(' ');
      const { top, width, height } = titleBox(aspectRatio, title, title.lines.length);
      place(image, aspectRatio, { left: 0, top, width, height });
    }
    this.#fadeTitles();
  }

  #fadeTitles() {
    for (const title of this.#plan?.titles ?? []) {
      const image = this.#titles.get(title.key);
      if (!image) continue;
      const level = titleLevelAt(title, this.#at);
      image.classList.toggle('shown', level > 0);
      image.style.opacity = String(level);
    }
  }

  /** 放到了哪里。停着时不盖黑：开头结尾本来就是黑的，盖上就看不到裁在哪里，也像坏了。 */
  move(atMs: number, isPlaying: boolean) {
    this.#at = atMs;
    this.#isPlaying = isPlaying;
    const plan = this.#plan;
    if (!plan) return;
    const { captions, captionStyle, brightness, timeline } = plan;
    this.#fadeTitles();
    this.#black.style.opacity = isPlaying ? String(1 - levelAt(brightness, atMs)) : '0';
    const near = captions.filter(
      ({ startMs, endMs }) => endMs > atMs - 1000 && startMs < atMs + AHEAD_MS,
    );
    const { aspectRatio } = timeline;
    const urlOf = (lines: readonly string[]) => captionUrl(lines, captionStyle.size, aspectRatio);
    const wanted = new Map(near.map(({ lines }) => [urlOf(lines), lines]));
    for (const [url, image] of this.#images) {
      if (wanted.has(url)) continue;
      image.remove();
      this.#images.delete(url);
    }
    for (const [url, lines] of wanted) {
      if (this.#images.has(url)) continue;
      const image = document.createElement('img');
      image.className = 'final-caption';
      image.src = url;
      image.alt = lines.join('');
      this.#images.set(url, image);
      this.root.prepend(image);
    }
    const caption = captionAt(captions, atMs);
    const image = caption ? (this.#images.get(urlOf(caption.lines)) ?? null) : null;
    if (image && caption) {
      const box = captionBox(aspectRatio, captionStyle, caption.lines.length);
      place(image, aspectRatio, { ...box, left: 0 });
    }
    if (image === this.#shown) return;
    this.#shown?.classList.remove('shown');
    image?.classList.add('shown');
    this.#shown = image;
  }
}

/** 按导出画面的像素放，画面缩到多小都对得上。 */
function place(
  image: HTMLImageElement,
  aspectRatio: AspectRatio,
  { left, top, width, height }: { left: number; top: number; width: number; height: number },
) {
  const frame = FRAME_SIZES[aspectRatio];
  const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;
  Object.assign(image.style, {
    left: percent(left, frame.width),
    top: percent(top, frame.height),
    width: percent(width, frame.width),
    height: percent(height, frame.height),
  });
}
