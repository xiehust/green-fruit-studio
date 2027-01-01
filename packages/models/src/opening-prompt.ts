import {
  type PlateSide,
  STAGE_ITEM_LABELS,
  STAGE_POSE_LABELS,
  type StageItem,
  type StagePose,
  type StyleType,
} from '@green-fruit/shared';

/*
 * 空景和开场图的提示词，见 ADR 0034。骨架用英文，是在真的机器上试过的说法；人的外貌、动作和画风直接用主人写的中文，
 * 模型看得懂。图的编号写成“图1”，发出去之前由 markPictures 换成机器认的写法。
 */

const PLACE_STYLE: Record<StyleType, string> = {
  anime: 'a clean two-dimensional anime background painting',
  anime_3d:
    'a background from a 3D animated feature film, with fully modelled sets, tactile materials and cinematic lighting, not a flat drawing and not a photograph',
  realistic: 'a photorealistic live-action film still',
};
const PEOPLE_STYLE: Record<StyleType, string> = {
  anime: 'characters drawn in the art style of the background',
  anime_3d:
    'fully modelled 3D characters of a 3D animated feature film (rendered with the same kind of materials and lighting as the background)',
  realistic: 'real people',
};
const FRAME_STYLE: Record<StyleType, string> = {
  anime: 'A clean two-dimensional anime film frame',
  anime_3d:
    'A frame from a 3D animated feature film: modelled characters with rendered skin, hair and cloth, tactile materials and cinematic lighting, not a flat drawing and not a photograph',
  realistic: 'A photorealistic live-action film still',
};
const lines = (...parts: (string | false)[]) => parts.filter(Boolean).join('\n');
const styleOf = (style: string) => style.trim() !== '' && `Art style: ${style.trim()}`;

/**
 * 用着这一场自己的空景时，光线和天色只照它。人的定稿图多半是灰底、平光，画风的描述里也可能写着别的天气，不写明就会把黄昏
 * 画回阴天。
 */
const otherLight = (what: string) =>
  `If ${what} suggests another light, sky, weather or time of day, ignore that and follow 图1.`;

/** 空景。正面照着地点的定稿图，反方向照着正面的空景。 */
export function platePrompt({
  side,
  time,
  isFrontOwn = false,
  style,
  note,
}: {
  side: PlateSide;
  /** 这一场的时间和光线。 */
  time: string;
  /** 照着的正面是这一场自己的空景，不是地点的定稿图。只有反方向的才有。 */
  isFrontOwn?: boolean;
  style: { type: StyleType; description: string };
  note: string;
}): string {
  return lines(
    side === 'front'
      ? 'Edit 图1: the same place seen from the same camera position, with nobody in it. Remove every person and animal; keep the same floor, walls, objects, materials, colours and art style.'
      : 'Show the same place as 图1, seen from the opposite side: the camera stands where the background of 图1 is and looks back towards the spot where 图1 was taken. The same floor, materials, objects, colours, art style, weather and time of day; the light now comes from the other side. What was on the left is now on the right.',
    isFrontOwn
      ? 'The sky, the weather, the time of day, the brightness and the colours are exactly those of 图1.'
      : time.trim() !== '' && `Time and light: ${time.trim()}.`,
    note.trim() !== '' && `Also: ${note.trim()}`,
    styleOf(style.description),
    isFrontOwn && otherLight('the art style'),
    `An empty place, ${PLACE_STYLE[style.type]}, everything in focus. Nobody in the picture, no text, no watermark.`,
  );
}

/** 画面里的一个人。 */
export interface OpeningFigure {
  name: string;
  /** 小人的颜色，英文。 */
  color: string;
  pose: StagePose;
  /** 姿势是自己摆的，没有名字能说。 */
  isOwnPose: boolean;
  item?: StageItem | undefined;
  /** 角色的关键外貌，和造型的描述，都是定稿里的。 */
  appearance: string;
  look: string;
  /** 他的参考图有几张，接在图1 后面，按先后。 */
  images: number;
}

const ORDER = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];
/** 从左边数第几个。接在前面的话后面写，只有一个人时是空的。 */
export function placeOf(index: number, count: number): string {
  if (count === 1) return '';
  if (count === 2) return index === 0 ? ' on the left' : ' on the right';
  return `, ${ORDER[index] ?? `number ${index + 1}`} from the left`;
}
const COUNTS = ['Nobody', 'Exactly one person', 'Exactly two people', 'Exactly three people'];
const countOf = (count: number) => COUNTS[count] ?? `Exactly ${count} people`;

/**
 * 开场图：图1 是小人贴在空景上的样子，把小人换成定稿的人，别的都不动。people 从左到右。没有人的，照空景取景，另外说的物件画
 * 进去。
 */
export function openingPrompt({
  people,
  action,
  style,
  note,
  hasOwnPlate = false,
  peopleCount = null,
}: {
  people: readonly OpeningFigure[];
  /** 镜头的动作，里面写着称呼。 */
  action: string;
  style: { type: StyleType; description: string };
  note: string;
  /** 背景是这一场自己的空景，不是地点的定稿图。 */
  hasOwnPlate?: boolean;
  /** 画面里一共几个人。比小人多的，是谁写在 note 里。不写就是小人有几个算几个。 */
  peopleCount?: number | null;
}): string {
  const total = Math.max(people.length, peopleCount ?? 0);
  const more = total - people.length;
  const others = more === 1 ? 'the other one is' : `the other ${more} are`;
  let picture = 2;
  const figures = people.map(({ name, color, appearance, look, images, ...one }, index) => {
    const own = Array.from({ length: images }, (_, at) => `图${picture + at}`).join(' and ');
    picture += images;
    const pose = one.isOwnPose
      ? 'exactly the gesture of the mannequin'
      : `${STAGE_POSE_LABELS[one.pose]}, exactly the gesture of the mannequin`;
    const item = one.item
      ? ` What the mannequin holds becomes a real ${STAGE_ITEM_LABELS[one.item]} that fits the story.`
      : '';
    return `- The ${color} mannequin${placeOf(index, people.length)} becomes ${name}, the person of ${own}: the same face, hair, age, body and clothes. ${[appearance, look].filter((text) => text.trim() !== '').join('；')}. Pose: ${pose}.${item}`;
  });
  const count = countOf(total);
  if (people.length === 0) {
    return lines(
      'Edit 图1: the same picture, identical framing, content, light and colours, with fine sharp detail.',
      note.trim() !== '' && `Also: ${note.trim()}`,
      note.trim() !== '' &&
        'What is described after “Also” is the only change: draw it into the picture, with the size, light and shadow it would really have there.',
      styleOf(style.description),
      hasOwnPlate && otherLight('the art style'),
      // 这里只写地方：写了角色的皮肤、头发，空镜头里会冒出人来。
      style.type === 'anime_3d' && `This is ${PLACE_STYLE[style.type]}.`,
      `${count} in the picture, no text, no watermark.`,
    );
  }
  return lines(
    `Edit 图1: replace the plastic mannequins with ${PEOPLE_STYLE[style.type]} and keep everything else of 图1 exactly as it is: the same framing, the same background, the same position, size, left and right order, facing direction and gesture of every figure. A figure cut off by the edge of the picture stays cut off at the same place.`,
    hasOwnPlate &&
      '图1 alone decides the light: keep its sky, weather, time of day, brightness, contrast and colours exactly as they are. Every other picture only shows what a person looks like: take nothing of its background, its light or its colour cast.',
    ...figures,
    more > 0 &&
      `There are ${total} people in the picture. 图1 only shows where ${people.length} of them ${people.length === 1 ? 'stands' : 'stand'}; ${others} not in 图1: add them as described after “Also”, without moving the figures of 图1.`,
    action.trim() !== '' &&
      `This is the very first moment of the shot, before the action happens. The action that will follow, only to get the mood and the faces right: ${action.trim()}`,
    note.trim() !== '' && `Also: ${note.trim()}`,
    hasOwnPlate
      ? 'The light on the people is the light of 图1: their skin, hair and clothes take the same direction, brightness and colour of light as the place around them, with soft shadows where they touch the ground. Under that light the hair and clothes of every person keep the colours they have in the pictures of that person; they never take on the colour of the mannequin.'
      : `The figures are lit by the same light as the place around them, with soft shadows where they touch the ground.`,
    styleOf(style.description),
    hasOwnPlate && otherLight('the description of a person, the action or the art style'),
    `${FRAME_STYLE[style.type]}. ${count} in the picture. No mannequins, no plastic, no text, no watermark.`,
  );
}

/** 照着出好的一张，只改一处。改了人数的，写明改完一共几个。 */
export const reviseOpeningPrompt = (note: string, peopleCount: number | null = null): string =>
  `Edit 图1: change only this: ${note.trim()}\nKeep everything else of 图1 exactly the same: the framing, the background, the light, the faces, the clothes, and the position, size and direction of every figure.${peopleCount === null ? '' : ` ${countOf(peopleCount)} in the picture afterwards.`} No text, no watermark.`;
