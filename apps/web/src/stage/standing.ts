import type { SegmentStanding, StandingSource } from '@green-fruit/shared';

/*
 * 站位图旁边写的那几句：图发不发给模型，站位靠什么告诉它。照接口真的拼出来的说，不在这里猜，见 standings.ts。
 */

/** 哪种情况都对：拍视频时从来不带站位图。出开场图是把它交给图片模型，能出的时候才提。 */
export const describePicture = (canDraw: boolean) =>
  canDraw
    ? '这张图只给你看，不会发给视频模型；出开场图时，图片模型才照着它画。'
    : '这张图只给你看，不会发给模型。';

/** 引用的开场站位最多这么长，全文在镜头页。 */
const QUOTE_MAX = 80;
const quote = (text: string) =>
  `“${text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX)}…` : text}”`;

/** 舞台上的一个镜头，站位怎样告诉模型。first 是这一段第一个镜头的编号，它自己就是第一个时为 null。 */
export function describeStanding(
  { source, inEnglish, blocking, opening }: Omit<SegmentStanding, 'shotIds'>,
  { shotId, first, hasCast }: { shotId: string; first: number | null; hasCast: boolean },
): string {
  if (source === 'opening') {
    return `这个镜头从选好的开场图${opening === null ? '' : `（第 ${opening} 张）`}开始拍，站位照那张图。`;
  }
  if (source === 'previz') return '这一段照白模拍，站位照白模，不照这里。';
  if (first !== null) {
    const joined = `它和镜头 ${first} 合成一段拍，`;
    if (inEnglish.includes(shotId)) {
      return `${joined}站位照它自己的英文的拍摄说明，那里没写的由模型自己定。`;
    }
    if (source === 'text' || source === 'textAndEnglish') {
      return `${joined}只发镜头 ${first} 的“开场站位”，这个镜头站哪里不发。`;
    }
    return hasCast ? `${joined}这个镜头站哪里没有告诉模型，由它自己定。` : NOBODY;
  }
  if (source === 'text') {
    return `站位只用“开场站位”这句话告诉它：${quote(blocking)}图上的姿势和机位不发。`;
  }
  if (source === 'textAndEnglish') {
    return `发给它的是“开场站位”这句话：${quote(blocking)}还有英文的拍摄说明。姿势和机位照英文里写的，不照图。`;
  }
  if (source === 'english') {
    return '站位照英文的拍摄说明，“开场站位”那句中文这一次不发。要改站位，改英文里的。';
  }
  if (!hasCast) return NOBODY;
  return source === 'englishOnly'
    ? '站位照英文的拍摄说明，那里没写的由模型自己定。“开场站位”空着就行，要改站位，改英文里的。'
    : '“开场站位”还是空的，谁站哪里没有告诉模型，由它自己定。';
}
const NOBODY = '这个镜头没有人出场，没有站位要告诉模型。';

/** 镜头页上，图就在“开场站位”那句话的上面。用着英文的，改了那句英文就对不上了，都要写明。 */
export const BLOCKING_SENT: Record<StandingSource, string> = {
  opening: '图只给你看，不会发给模型。这个镜头从选好的开场图开始拍，站位照那张图，下面这句也不发。',
  previz: '图只给你看，不会发给模型。这一段照白模拍，站位照白模，下面这句也不发。',
  text: '图只给你看，不会发给模型。发给它的是下面这句话。',
  textAndEnglish:
    '图只给你看，不会发给模型。发给它的是下面这句话和英文的拍摄说明。改了这句，英文就对不上了，重新看过之前不会拿去拍。',
  english:
    '图只给你看，不会发给模型。站位照英文的拍摄说明，下面这句这一次不发。改了这句，英文就对不上了，重新看过之前不会拿去拍。',
  englishOnly:
    '图只给你看，不会发给模型。站位照英文的拍摄说明，那里没写的由模型自己定。这里空着就行：写了它，英文就对不上了，重新看过之前不会拿去拍。',
  empty: '图只给你看，不会发给模型。下面写了话，才会告诉它谁站哪里。',
};
/** 用着英文的拍摄说明。这时舞台不会替人写“开场站位”，见 scene-stages.ts 的 planSpots。 */
export const isInEnglish = (source: StandingSource | undefined) =>
  source === 'textAndEnglish' || source === 'english' || source === 'englishOnly';
