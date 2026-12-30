import type { AspectRatio } from './works.ts';

/*
 * 字幕怎样断行、放在哪里。预览、导出和 SRT 都用这一份：文字在这里就断好，画的时候一行一行照着画，所以三处一定
 * 一样。宽度按字体里真的字宽算，不用等浏览器排版。
 */

export const CAPTION_SIZES = ['small', 'medium', 'large'] as const;
export type CaptionSize = (typeof CAPTION_SIZES)[number];
export const CAPTION_SIZE_LABELS: Record<CaptionSize, string> = {
  small: '小',
  medium: '中',
  large: '大',
};
export const CAPTION_PLACES = ['low', 'middle', 'high'] as const;
export type CaptionPlace = (typeof CAPTION_PLACES)[number];
export const CAPTION_PLACE_LABELS: Record<CaptionPlace, string> = {
  low: '靠下',
  middle: '居中',
  high: '靠上',
};

/** 导出的画面多大，单位是像素。 */
export const FRAME_SIZES: Record<AspectRatio, { width: number; height: number }> = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
};

/**
 * 字号和最宽多少，单位是导出画面的像素。竖屏的左右各空出一块：短视频平台把点赞、评论的按钮放在右边，标题和
 * 账号放在最下面，字幕不能压在上面。
 */
const LAYOUTS: Record<
  AspectRatio,
  { sizes: Record<CaptionSize, number>; maxWidth: number; places: Record<CaptionPlace, number> }
> = {
  // places 是字幕块的位置：靠下的写下边在哪里，靠上的写上边，居中的写中线，都是画面高度的几分之几。
  '9:16': {
    sizes: { small: 52, medium: 62, large: 74 },
    maxWidth: 800,
    places: { low: 0.76, middle: 0.5, high: 0.14 },
  },
  '16:9': {
    sizes: { small: 44, medium: 54, large: 66 },
    maxWidth: 1440,
    places: { low: 0.93, middle: 0.5, high: 0.07 },
  },
};
/** 一行有多高，是字号的几倍。 */
export const CAPTION_LINE_HEIGHT = 1.32;
/** 字的四周留出描边和阴影，是字号的几倍。 */
export const CAPTION_MARGIN = 0.25;
export const CAPTION_LINES_MAX = 2;

export const captionFontSize = (aspectRatio: AspectRatio, size: CaptionSize) =>
  LAYOUTS[aspectRatio].sizes[size];
/** 一行最多几个字宽。 */
export const captionWidth = (aspectRatio: AspectRatio, size: CaptionSize) =>
  LAYOUTS[aspectRatio].maxWidth / captionFontSize(aspectRatio, size);

/** 一张字幕图放在画面的哪里，单位是导出画面的像素。图和画面一样宽，字在中间。 */
export function captionBox(
  aspectRatio: AspectRatio,
  { size, place }: { size: CaptionSize; place: CaptionPlace },
  lineCount: number,
): { top: number; width: number; height: number } {
  const frame = FRAME_SIZES[aspectRatio];
  const fontSize = captionFontSize(aspectRatio, size);
  const margin = Math.round(fontSize * CAPTION_MARGIN);
  // 高度取偶数：叠到视频上时，颜色是两行两行存的。
  const height = 2 * Math.ceil((lineCount * fontSize * CAPTION_LINE_HEIGHT) / 2 + margin);
  const line = frame.height * LAYOUTS[aspectRatio].places[place];
  const top = { low: line - height + margin, middle: line - height / 2, high: line - margin }[
    place
  ];
  return { top: 2 * Math.round(top / 2), width: frame.width, height };
}

/** 字体里从空格到 ~ 每个字符的宽度，单位是千分之一个字宽。取自 Noto Sans SC 粗体。 */
const ASCII_WIDTHS = [
  227, 370, 574, 590, 590, 963, 740, 325, 378, 378, 507, 590, 325, 370, 325, 387, 590, 590, 590,
  590, 590, 590, 590, 590, 590, 590, 325, 325, 590, 590, 590, 514, 1007, 641, 681, 656, 714, 615,
  585, 717, 757, 330, 568, 686, 578, 853, 749, 770, 667, 770, 682, 624, 625, 748, 619, 915, 627,
  580, 613, 378, 387, 378, 590, 567, 626, 591, 644, 527, 644, 581, 372, 597, 640, 304, 306, 604,
  315, 964, 641, 626, 644, 644, 436, 495, 421, 637, 576, 863, 562, 574, 511, 378, 296, 378, 590,
];
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u;
/** 表情比汉字略宽一点，画的时候两边也留了空。 */
export const EMOJI_WIDTH = 1.15;
export const isEmoji = (grapheme: string) => EMOJI.test(grapheme);

function widthOf(grapheme: string): number {
  if (isEmoji(grapheme)) return EMOJI_WIDTH;
  const code = grapheme.codePointAt(0) ?? 0;
  if (code >= 0x20 && code < 0x7f) return (ASCII_WIDTHS[code - 0x20] ?? 1000) / 1000;
  // 带声调的拉丁字母、希腊和俄文字母，最宽的也不到 0.9。
  return code < 0x500 ? 0.9 : 1;
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
/** 分成一个一个看得见的字。几个字符合成一个表情的，算一个。 */
export const graphemesOf = (text: string) =>
  Array.from(segmenter.segment(text), ({ segment }) => segment);

/** 不能放在一行开头的，和不能放在一行结尾的。 */
const NOT_FIRST = /^[，。！？、；：”’）》」』】〉…—～·,.!?;:%)\]}'"]/u;
const NOT_LAST = /[“‘（《「『【〈([{#$￥]$/u;
/** 一句话说完了，或者停一下，断在这里最好。 */
const SENTENCE_END = /[。！？!?…；;][”’」』）)]*$/u;
const PAUSE_END = /(?:[，、：,:]|——|…)[”’」』）)]*$/u;

interface Piece {
  text: string;
  width: number;
}

/** 分成不能再拆开的小块：汉字一个一块，英文一个词一块，标点跟着它前面或后面的字。 */
function piecesOf(text: string, maxWidth: number): Piece[] {
  const pieces: Piece[] = [];
  let isWord = false;
  for (const grapheme of graphemesOf(text)) {
    const width = widthOf(grapheme);
    const last = pieces.at(-1);
    const isLetter = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Nd}'’\-_@/&+]/u.test(
      grapheme,
    );
    const isSpace = /^\s/.test(grapheme);
    const joins =
      last &&
      ((isWord && isLetter) || isSpace || NOT_FIRST.test(grapheme) || NOT_LAST.test(last.text));
    // 一个词比一行还长，或者一直是标点，只好从中间断开。
    if (last && joins && last.width + width <= maxWidth) {
      last.text += grapheme;
      last.width += width;
    } else pieces.push({ text: grapheme, width });
    isWord = isLetter;
  }
  return pieces;
}

const textOf = (pieces: readonly Piece[]) =>
  pieces
    .map(({ text }) => text)
    .join('')
    .trim();
/** 行尾的空格不占地方。 */
function widthOfAll(pieces: readonly Piece[]): number {
  const last = pieces.at(-1);
  const spaces = last ? last.text.length - last.text.trimEnd().length : 0;
  return pieces.reduce((sum, { width }) => sum + width, 0) - spaces * widthOf(' ');
}

/** 断在这里有多好，越大越好。 */
const breakScore = ({ text }: Piece) => {
  const end = text.trimEnd();
  return SENTENCE_END.test(end) ? 2 : PAUSE_END.test(end) ? 1 : 0;
};

/**
 * 放得下一行就一行，否则断成差不多长的两行，有标点的地方优先。放不进两行时返回 null。不按词断开：分词的词典各个
 * 浏览器和服务器不一定一样，断得不一样，预览和导出就对不上了。
 */
function toLines(pieces: readonly Piece[], maxWidth: number): string[] | null {
  if (widthOfAll(pieces) <= maxWidth) return [textOf(pieces)];
  let best: { lines: string[]; cost: number } | null = null;
  for (let at = 1; at < pieces.length; at += 1) {
    const [head, tail] = [pieces.slice(0, at), pieces.slice(at)];
    const [first, second] = [widthOfAll(head), widthOfAll(tail)];
    if (first > maxWidth || second > maxWidth) continue;
    const bonus = breakScore(head.at(-1) as Piece) > 0 ? maxWidth * 0.6 : 0;
    // “整整”“谢谢”不从中间断开。
    const isTwin = head.at(-1)?.text.at(-1) === tail[0]?.text.at(0);
    const cost = Math.abs(first - second) - bonus + (isTwin ? 3 : 0);
    if (!best || cost < best.cost) best = { lines: [textOf(head), textOf(tail)], cost };
  }
  return best?.lines ?? null;
}

/** 不到这么多个字的，念的时间太短，看不清。 */
const CAPTION_SHORT = 6;

/** 一条字幕：几行，以及它的字占这句话的多少，用来分时间。 */
export interface CaptionPart {
  lines: string[];
  share: number;
}

/**
 * 把一句台词分成一条或者前后几条字幕，每条最多两行。maxWidth 是一行最多几个字宽。除了断开处的空格，一个字都不会少。
 */
export function breakCaption(text: string, maxWidth: number): CaptionPart[] {
  let rest = piecesOf(text.replace(/\s+/g, ' ').trim(), maxWidth);
  const groups: { lines: string[]; width: number }[] = [];
  while (rest.length > 0) {
    const all = toLines(rest, maxWidth);
    if (all) {
      groups.push({ lines: all, width: widthOfAll(rest) });
      break;
    }
    // 放不完。在放得下的里面找一个最好的地方断开，太短的不好，会一闪而过；只剩最后几个字的也一样。
    const total = widthOfAll(rest);
    let best: { at: number; lines: string[]; score: number } | null = null;
    for (let at = 1; at < rest.length; at += 1) {
      const head = rest.slice(0, at);
      const width = widthOfAll(head);
      if (width > maxWidth * CAPTION_LINES_MAX) break;
      const lines = toLines(head, maxWidth);
      if (!lines) continue;
      const fill = width / (maxWidth * CAPTION_LINES_MAX);
      const isTailShort = total - width < CAPTION_SHORT;
      const score =
        fill + (fill > 0.35 ? breakScore(head.at(-1) as Piece) * 0.6 : 0) - (isTailShort ? 1.5 : 0);
      if (!best || score >= best.score) best = { at, lines, score };
    }
    const at = best?.at ?? 1;
    const head = rest.slice(0, at);
    groups.push({ lines: best?.lines ?? [textOf(head)], width: widthOfAll(head) });
    rest = rest.slice(at);
  }
  const total = groups.reduce((sum, { width }) => sum + width, 0);
  return groups.map(({ lines, width }) => ({ lines, share: total > 0 ? width / total : 1 }));
}

/** 左上角的“AI 生成”，单位是导出画面的像素。 */
export const LABEL_TEXT = 'AI 生成';
export function labelBox(aspectRatio: AspectRatio): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  // 竖屏最上面一条会被手机的状态栏和平台的标签盖住。
  return aspectRatio === '9:16'
    ? { left: 40, top: 150, width: 176, height: 60 }
    : { left: 40, top: 40, width: 176, height: 60 };
}
