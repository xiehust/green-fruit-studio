import {
  CAMERA_MOVES,
  type CameraMove,
  IMAGE_PURPOSE_LABELS,
  type ImagePurpose,
  SHOT_SIZE_LABELS,
  type ShotSize,
} from '@green-fruit/shared';
import { CAMERA_PHRASES } from '../minimax-h3.ts';

/** 参考图是第几张，从 0 开始。 */
export type PersonImages = Partial<Record<ImagePurpose, number>>;

/** 要画成什么样。 */
export interface Direction {
  /** 出场的人，从左到右。 */
  people: PersonImages[];
  /** 地点的图。没有时为 null。 */
  place: number | null;
  size: ShotSize | null;
  move: CameraMove | null;
  rain: boolean;
}

/**
 * 和真的供应商一样，只从提示词里得知每张图是什么、谁出场、什么景别。一次请求有几个镜头时只看第一个。
 * 看不懂时按最常见的排法猜：最后一张是地点，前面是人。模拟画面不准也不要紧，不能因此失败。
 */
export function readDirection(prompt: string, imageCount: number): Direction {
  const known = new Map<string, PersonImages>();
  let place: number | null = null;
  for (const [, refs = '', role = ''] of prompt.matchAll(
    /^((?:@图片\d+（[^）]*）、?)+)是(.*)$/gm,
  )) {
    const images = readImages(refs, imageCount);
    const identity = /^(.+?)的人物参考/.exec(role)?.[1];
    if (identity) known.set(identity, images);
    else if (role.startsWith('场景参考')) place = images.wide ?? images.other ?? null;
  }
  const shot = /^[\d.]+–[\d.]+ 秒：(.*)$/m.exec(prompt)?.[1] ?? '';
  const written = /画面里有([^。]+)。/.exec(shot)?.[1]?.split('、');
  const cast = shot.includes('画面里没有人。') ? [] : (written ?? [...known.keys()]);
  const people = arrange(cast, prompt).flatMap((identity) => known.get(identity) ?? []);
  if (known.size === 0 && place === null && imageCount > 0) {
    place = imageCount - 1;
    if (imageCount > 1) people.push({ front: 0 });
  }
  const light = /^时间和光线：(.*)$/m.exec(prompt)?.[1] ?? '';
  return {
    people,
    place,
    size:
      (Object.keys(SHOT_SIZE_LABELS) as ShotSize[]).find((size) =>
        shot.startsWith(`${SHOT_SIZE_LABELS[size]}。`),
      ) ?? null,
    move: CAMERA_MOVES.find((move) => shot.endsWith(`${CAMERA_PHRASES[move]}。`)) ?? null,
    rain: /雨/.test(light) && !/雨后|雨停|雨过|没有?下?雨|无雨/.test(light),
  };
}

function readImages(refs: string, imageCount: number): PersonImages {
  const images: PersonImages = {};
  for (const [, number, label] of refs.matchAll(/@图片(\d+)（([^）]*)）/g)) {
    const index = Number(number) - 1;
    const purpose = (Object.keys(IMAGE_PURPOSE_LABELS) as ImagePurpose[]).find(
      (one) => IMAGE_PURPOSE_LABELS[one] === label,
    );
    if (purpose && index < imageCount) images[purpose] ??= index;
  }
  return images;
}

/** 开场站位写了谁在左、谁在右时照着排，没写就按原来的先后。 */
function arrange(cast: string[], prompt: string): string[] {
  const blocking = /^开场站位：(.*)$/m.exec(prompt)?.[1] ?? '';
  const place = (identity: string) => {
    const side = new RegExp(
      `${RegExp.escape(identity)}(?!\\d)[^，。；人]*?在[^，。；人]*?([左右])`,
    ).exec(blocking)?.[1];
    return side === '左' ? -1 : side === '右' ? 1 : 0;
  };
  return cast.toSorted((one, other) => place(one) - place(other));
}
