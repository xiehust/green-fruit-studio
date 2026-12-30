import {
  type AspectRatio,
  captionAt,
  captionBox,
  type FinalPlan,
  FRAME_SIZES,
  labelBox,
  levelAt,
} from '@green-fruit/shared';

/** 提前这么久把字幕的图下载好，放到时马上能换上。 */
const AHEAD_MS = 15_000;

const captionUrl = (lines: readonly string[], size: string, aspect: AspectRatio) =>
  `/api/captions?${new URLSearchParams({ text: lines.join('\n'), size, aspect })}`;

/**
 * 成片页里盖在画面上的：字幕、“AI 生成”，和渐入渐出的黑。字幕是服务器画好的图，和导出时叠上去的是同一张。
 * 每一帧都可能变，所以直接改页面，不经过 React。
 */
export class Overlays {
  readonly root = document.createElement('div');
  readonly #label = document.createElement('img');
  readonly #black = document.createElement('div');
  /** 已经下载的字幕，按地址。 */
  readonly #images = new Map<string, HTMLImageElement>();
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
    this.move(this.#at, this.#isPlaying);
  }

  /** 放到了哪里。停着时不盖黑：开头结尾本来就是黑的，盖上就看不到裁在哪里，也像坏了。 */
  move(atMs: number, isPlaying: boolean) {
    this.#at = atMs;
    this.#isPlaying = isPlaying;
    const plan = this.#plan;
    if (!plan) return;
    const { captions, captionStyle, brightness, timeline } = plan;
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
