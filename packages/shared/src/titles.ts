import { z } from 'zod';
import { FRAME_SIZES } from './caption.ts';
import type { TimeSpan } from './timeline.ts';
import type { AspectRatio } from './works.ts';

/*
 * 片名和片尾的名单：几行字，写明几时出来、放在哪里。和字幕一样由服务器画成图，预览显示的和导出叠上去的是同一张。
 * 见 ADR 0038。
 */

/** title 是片名，大字、字距拉开；credits 是名单，一行一项，冒号前面是做什么，后面是谁。 */
export const TITLE_KINDS = ['title', 'credits'] as const;
export type TitleKind = (typeof TITLE_KINDS)[number];
export const TITLE_KIND_LABELS: Record<TitleKind, string> = { title: '片名', credits: '名单' };
export const TITLE_PLACES = ['low', 'middle', 'high', 'left', 'right'] as const;
export type TitlePlace = (typeof TITLE_PLACES)[number];
export const TITLE_PLACE_LABELS: Record<TitlePlace, string> = {
  low: '靠下',
  middle: '正中',
  high: '靠上',
  left: '左边',
  right: '右边',
};

export const TITLES_MAX = 30;
export const TITLE_TEXT_MAX_LENGTH = 300;
export const TITLE_LINES_MAX = 8;
/** 太短的看不清，两头还要渐变。 */
export const TITLE_MIN_MS = 500;
/** 两头各用这么久渐渐出来、渐渐消失。 */
const TITLE_FADE_MS = 600;

const ms = z
  .int()
  .min(0)
  .max(24 * 60 * 60_000);
/** 去掉每行两头的空格和空行。 */
export const titleLinesOf = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');

export const titleTextSchema = z
  .string()
  .max(TITLE_TEXT_MAX_LENGTH, `最多 ${TITLE_TEXT_MAX_LENGTH} 个字`)
  // 数据库存不了，也画不出来。
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 就是要挡住它们
  .refine((text) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text), '有不能用的字符')
  .refine((text) => text.isWellFormed(), '有不完整的字符')
  .refine((text) => titleLinesOf(text).length > 0, '请写上要显示的字')
  .refine((text) => titleLinesOf(text).length <= TITLE_LINES_MAX, `最多 ${TITLE_LINES_MAX} 行`);

export const titleSchema = z
  .strictObject({
    id: z.uuid(),
    kind: z.enum(TITLE_KINDS),
    text: titleTextSchema,
    place: z.enum(TITLE_PLACES),
    /** 从成片的开头算起。 */
    startMs: ms,
    endMs: ms,
  })
  .refine(
    ({ startMs, endMs }) => endMs - startMs >= TITLE_MIN_MS,
    `至少要显示 ${TITLE_MIN_MS / 1000} 秒`,
  );
export type Title = z.infer<typeof titleSchema>;
export const titlesSchema = z
  .array(titleSchema)
  .max(TITLES_MAX, `最多 ${TITLES_MAX} 条`)
  .refine((all) => new Set(all.map(({ id }) => id)).size === all.length, '有两条是同一个编号');

/** 计划里的一条。 */
export interface FinalTitle extends TimeSpan {
  key: string;
  kind: TitleKind;
  place: TitlePlace;
  lines: string[];
}

/** 超过结尾的收到结尾，整条都在结尾之后的不要。 */
export const titlesOf = (titles: readonly Title[], durationMs: number): FinalTitle[] =>
  titles.flatMap(({ id, kind, place, text, startMs, endMs }) => {
    const lines = titleLinesOf(text);
    // 字还没有写好的先不画。
    return startMs < durationMs && lines.length > 0
      ? [
          {
            ...{ key: id, kind, place, lines },
            ...{ startMs, endMs: Math.min(endMs, durationMs) },
          },
        ]
      : [];
  });

/** 一头渐变多久。很短的，一半用来出来，一半用来消失。 */
export const titleFadeMs = ({ startMs, endMs }: TimeSpan) =>
  Math.min(TITLE_FADE_MS, (endMs - startMs) / 2);
/** 这一刻有多清楚，0 是看不见。 */
export function titleLevelAt(title: TimeSpan, atMs: number): number {
  const fadeMs = titleFadeMs(title);
  const level = Math.min((atMs - title.startMs) / fadeMs, (title.endMs - atMs) / fadeMs);
  return Math.min(1, Math.max(0, level));
}

/** 单位都是导出画面的像素。竖屏的右边和最下面要让开平台的按钮，见 caption.ts。 */
interface Layout {
  fontSize: Record<TitleKind, number>;
  maxWidth: number;
  /** 靠左、靠右的离画面的边多远。 */
  side: { left: number; right: number };
  /** 靠上的写上边在哪里，靠下的写下边，居中的写中线，是画面高度的几分之几。 */
  places: Record<'low' | 'middle' | 'high', number>;
}
const LAYOUTS: Record<AspectRatio, Layout> = {
  '16:9': {
    fontSize: { title: 104, credits: 46 },
    maxWidth: 1600,
    side: { left: 120, right: 120 },
    places: { low: 0.9, middle: 0.5, high: 0.12 },
  },
  '9:16': {
    fontSize: { title: 96, credits: 46 },
    maxWidth: 840,
    side: { left: 80, right: 180 },
    places: { low: 0.74, middle: 0.46, high: 0.16 },
  },
};
/** 一行有多高，是字号的几倍。名单的行距大一点，一项一项分得清。 */
const LINE_HEIGHTS: Record<TitleKind, number> = { title: 1.36, credits: 1.62 };
/** 字的四周留给影子的，是字号的几倍。 */
const MARGINS: Record<TitleKind, number> = { title: 0.7, credits: 1 };

export interface TitleBox {
  top: number;
  width: number;
  height: number;
  fontSize: number;
  lineHeight: number;
  margin: number;
  maxWidth: number;
  /** 左右两边各留多少，居中的两边一样。 */
  left: number;
  right: number;
  align: 'left' | 'center' | 'right';
}

/** 一条的图放在画面的哪里。图和画面一样宽。 */
export function titleBox(
  aspectRatio: AspectRatio,
  { kind, place }: { kind: TitleKind; place: TitlePlace },
  lineCount: number,
): TitleBox {
  const frame = FRAME_SIZES[aspectRatio];
  const layout = LAYOUTS[aspectRatio];
  const fontSize = layout.fontSize[kind];
  const lineHeight = fontSize * LINE_HEIGHTS[kind];
  const margin = fontSize * MARGINS[kind];
  // 高度取偶数，见 captionBox。
  const height = Math.min(frame.height, 2 * Math.ceil((lineCount * lineHeight) / 2 + margin));
  const vertical = place === 'left' || place === 'right' ? 'middle' : place;
  const line = frame.height * layout.places[vertical];
  const wanted = { low: line - height + margin, middle: line - height / 2, high: line - margin };
  const top = Math.min(frame.height - height, Math.max(0, wanted[vertical]));
  const centered = (frame.width - layout.maxWidth) / 2;
  const sides =
    place === 'left' || place === 'right' ? layout.side : { left: centered, right: centered };
  return {
    ...{ top: 2 * Math.round(top / 2), width: frame.width, height, fontSize, lineHeight, margin },
    ...sides,
    maxWidth: frame.width - sides.left - sides.right,
    align: place === 'left' || place === 'right' ? place : 'center',
  };
}

/** 名单的一行：冒号前面是做什么，后面是谁。没有冒号的整行都是名字。 */
export function splitCredit(line: string): { role: string; name: string } {
  const at = line.search(/[：:]/);
  const [role, name] = [line.slice(0, at).trim(), line.slice(at + 1).trim()];
  return at > 0 && name !== '' ? { role, name } : { role: '', name: line };
}
