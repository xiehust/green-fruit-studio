import type { ImagePurpose } from '@green-fruit/shared';
import {
  type Body,
  linWorkwearFront,
  linWorkwearSide,
  luTrenchFront,
  luTrenchSide,
  zhiCoatFront,
  zhiCoatSide,
  zhouRaincoatFront,
  zhouRaincoatSide,
} from './bodies.ts';
import {
  type Head,
  linFront,
  linSide,
  luFront,
  luSide,
  zhiFront,
  zhiSide,
  zhouFront,
  zhouSide,
} from './heads.ts';
import { at, blur, ellipse, group, linear, picture, rectangle, text } from './svg.ts';

/** 角色的定稿图：同一个人的正面、侧面和脸部特写用同一套画法，所以前后一致。 */

interface Person {
  front: () => [Head, Body];
  side: () => [Head, Body];
  /** 影棚背景从上到下的颜色。 */
  backdrop: [string, string];
  /** 画风是真人的作品里，图上写明只是示意。 */
  sketch: boolean;
}

export const PEOPLE = {
  zhi: {
    front: () => [zhiFront(), zhiCoatFront()],
    side: () => [zhiSide(), zhiCoatSide()],
    backdrop: ['#e2e7f0', '#bcc6d6'],
    sketch: false,
  },
  lu: {
    front: () => [luFront(), luTrenchFront()],
    side: () => [luSide(), luTrenchSide()],
    backdrop: ['#d9e0eb', '#aab6cb'],
    sketch: false,
  },
  lin: {
    front: () => [linFront(), linWorkwearFront()],
    side: () => [linSide(), linWorkwearSide()],
    backdrop: ['#e4e2dd', '#bfbcb5'],
    sketch: true,
  },
  zhou: {
    front: () => [zhouFront(), zhouRaincoatFront()],
    side: () => [zhouSide(), zhouRaincoatSide()],
    backdrop: ['#cfdbe1', '#a3b2ba'],
    sketch: true,
  },
} satisfies Record<string, Person>;
export type PersonName = keyof typeof PEOPLE;

export function person(name: PersonName, purpose: ImagePurpose): string {
  const { front, side, backdrop, sketch }: Person = PEOPLE[name];
  const [head, body] = purpose === 'side' ? side() : front();
  const [width, height] = [1200, 1800];
  const close = purpose === 'face';
  const wall = linear([
    [0, backdrop[0]],
    [1, backdrop[1]],
  ]);
  const [top, bottom] = [height * 0.075, height * 0.945];
  const scale = close ? width / 412 : (bottom - top) / (body.feet + 165);
  const middle = close ? height * 0.415 : bottom - body.feet * scale;
  // 地上的影子很淡，抠图时会当成背景去掉。
  const ground = close
    ? ''
    : group(blur(14), ellipse(width / 2, bottom - 4, 210, 20, '#5d6675', { opacity: 0.32 }));
  return picture(
    width,
    height,
    [
      wall.defs,
      rectangle(0, 0, width, height, wall.fill),
      ground,
      at(
        width / 2,
        middle,
        scale,
        [head.behind, body.drawing, head.front, body.over ?? ''].join(''),
      ),
      sketch ? text('示意图', width - 100, 78, 42, '#6b7075') : '',
    ].join(''),
    { vignette: 0.06, grain: 0.04 },
  );
}
