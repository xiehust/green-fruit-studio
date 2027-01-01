import {
  type AspectRatio,
  type ImageTarget,
  SHEET_LABELS,
  type SheetChoice,
  type StyleType,
} from '@green-fruit/shared';

/**
 * 图片模型看得懂中文，能按编号看几张参考图，所以提示词直接用主人写的中文拼。图1 总是要照着画的那一张：三视图是只管
 * 分格的底图，地点是画风，修改时是要改的那张。
 */
type Figure = SheetChoice['figure'];

/** 照着哪几段中文写。以后再改过，就提示自己改过的提示词没有跟着变。 */
export interface ImagePromptBasis {
  /** 角色的关键外貌。地点没有。 */
  appearance: string | null;
  description: string;
  style: { type: StyleType; description: string };
}
export const isSameBasis = (one: ImagePromptBasis, other: ImagePromptBasis) =>
  one.appearance === other.appearance &&
  one.description === other.description &&
  one.style.type === other.style.type &&
  one.style.description === other.style.description;

const VIEWS = '左边是正面全身，中间是侧面全身，右边是脸部特写';
const PAINTING: Record<StyleType, string> = {
  // 试出来的：只写“赛璐璐，线条干净”，会画成底图那种粗线稿。
  anime:
    '现代日本动画电影的精致画面：五官细腻有神，头发一缕一缕有柔和的高光，衣服有自然的褶皱和细腻的明暗，线条细而有轻重变化。图1 是粗糙的草图，不要照它的画法',
  anime_3d:
    '三维动画电影的精致画面：三维建模的角色，五官细腻有神，头发一缕一缕，皮肤、布料和金属各有真实的材质，布光柔和有层次。不是二维手绘，也不是真人照片。图1 是粗糙的草图，不要照它的画法',
  realistic: '真人写实照片，皮肤质感自然，人体比例真实，光线柔和',
};
const PLACE_PAINTING: Record<StyleType, string> = {
  anime: '二维动漫背景插画，赛璐璐上色，线条干净，前后都清楚',
  anime_3d:
    '三维动画电影的场景，整个地方都是三维建模的，材质和布光细致，前后都清楚，不是二维手绘，也不是照片',
  realistic: '写实照片，35 毫米镜头，前后都清楚',
};
const SHEET_LAYOUT = (figure: Figure) =>
  `画一张角色三视图：同一个虚构的人（${SHEET_LABELS.figure[figure]}），横着分成三格，${VIEWS}。图1 只用来定三格的位置和站姿，不要照它的长相、头发和衣服画`;
const PLACE_LAYOUTS: Record<Exclude<ImageTarget, 'sheet'>, string> = {
  wide: '画一张没有人的场景大全景，看得出整个地方的样子。图1 只学画法和颜色，不要照它的内容画',
  other:
    '图1 是这个地方的全景。换一个角度画同一个地方：建筑、摆设、颜色和光线都和图1 一样，画面里没有人',
};
const OWN_STYLE_FIRST = '画风以上面写的“画风”为准，它没有写到的才照这样画：';
const SHEET_FINISH = '三格里是同一个人、同一套衣服，背景是纯浅灰色';
const SHEET_AVOID = '多出来的人、背面、文字、水印、标志';
const PLACE_AVOID = '人、文字、水印、标志、虚化的背景';

/** 一种要画的图默认的写法。style 是作品的画风，主人自己写了的比默认的重要。 */
export function recipeOf(
  target: ImageTarget,
  { type: style, description }: ImagePromptBasis['style'],
) {
  const isSheet = target === 'sheet';
  // 默认的动画画法写得很具体，可能和主人写的画风冲突，所以写明先听谁的。
  const isSecond = style !== 'realistic' && description.trim() !== '';
  const painting = `${isSecond ? OWN_STYLE_FIRST : ''}${PAINTING[style]}`;
  const layoutFor = (figure: Figure) => (isSheet ? SHEET_LAYOUT(figure) : PLACE_LAYOUTS[target]);
  return {
    operation: isSheet ? ('sheet' as const) : ('place' as const),
    layouts: { woman: layoutFor('woman'), man: layoutFor('man'), child: layoutFor('child') },
    finish: isSheet ? `${painting}。${SHEET_FINISH}` : PLACE_PAINTING[style],
    avoid: isSheet ? SHEET_AVOID : PLACE_AVOID,
  };
}

/** 主人写的几段中文，合成要画的内容。空的不写。 */
export const describeBasis = ({ appearance, description, style }: ImagePromptBasis): string =>
  [
    ['长相', appearance],
    [appearance === null ? '地方' : '造型', description],
    ['画风', style.description],
  ]
    .flatMap(([name, text]) => (text?.trim() ? [`${name}：${text.trim()}`] : []))
    .join('\n');

/** 图2 往后是同一个人已经定稿的样子。 */
const describePeople = (count: number) => {
  const names = Array.from({ length: count }, (_, index) => `图${index + 2}`).join('、');
  return `${names} 是这个人已经定稿的样子：脸、发型、年龄和体型都照着画，看得出是同一个人；衣服不要照它，按下面写的画`;
};

const paragraphs = (...parts: string[]) =>
  parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join('\n');

/** 发出去的完整提示词。people 是另外带了几张这个人的图。 */
export const joinPrompt = (
  {
    layout,
    description,
    finish,
    avoid,
  }: Record<'layout' | 'description' | 'finish' | 'avoid', string>,
  people = 0,
) =>
  paragraphs(
    layout,
    people > 0 ? describePeople(people) : '',
    description,
    finish,
    avoid.trim() && `画面里不要出现：${avoid.trim()}`,
  );

const KEEPS_CELLS = `仍然是横着的三格，${VIEWS}，三格要一起改，还是同一个人`;
/** 在一张图上改，其余不变。 */
export const editPrompt = (target: ImageTarget, change: string) =>
  paragraphs(
    `只改图1 里的这一处：${change}`,
    `其余的都和图1 一模一样，包括构图、${target === 'sheet' ? '长相、站姿' : '摆设、光线'}和画法${target === 'sheet' ? `。${KEEPS_CELLS}` : ''}`,
  );

/** 出多大的图，都是 2K。三视图的比例要和底图一样，才裁得准。 */
export const sizeOf = (target: ImageTarget, aspectRatio: AspectRatio): string => {
  if (target === 'sheet') return '2496x1664';
  return aspectRatio === '16:9' ? '2720x1536' : '1536x2720';
};
