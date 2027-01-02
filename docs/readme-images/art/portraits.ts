import { at, blur, ellipse, group, linear, rectangle } from '../../../apps/worker/art/svg.ts';
import { foxSide, foxSitting, girlBody, girlBodySide, girlFront, girlSide } from './people.ts';

/** 两个角色的定稿图：正面、侧面和脸部特写，1200×1800，干净的浅色背景。 */
const [WIDTH, HEIGHT] = [1200, 1800];

const DUSK = ['#4a558c', '#2a3264'] as const;

/** ground 是影子的高度，null 是不要影子。 */
function studio(
  top: string,
  bottom: string,
  figure: string,
  ground: number | null = HEIGHT * 0.944,
): string {
  const wall = linear([
    [0, top],
    [1, bottom],
  ]);
  return [
    wall.defs,
    rectangle(0, 0, WIDTH, HEIGHT, wall.fill),
    ground
      ? group(blur(14), ellipse(WIDTH / 2, ground, 250, 22, '#5d6675', { opacity: 0.34 }))
      : '',
    figure,
  ].join('');
}

function girl(side: boolean): string {
  const head = side ? girlSide() : girlFront();
  const body = side ? girlBodySide() : girlBody();
  const scale = (HEIGHT * 0.86) / (body.feet + 170);
  const y = HEIGHT * 0.94 - body.feet * scale;
  return at(WIDTH / 2, y, scale, head.behind + body.drawing + head.front);
}

export const PORTRAITS = {
  'girl-front': () => studio('#e9edf6', '#c3ccdf', girl(false)),
  'girl-side': () => studio('#e9edf6', '#c3ccdf', girl(true)),
  'girl-face': () => {
    const head = girlFront();
    return studio(
      '#e9edf6',
      '#c3ccdf',
      at(WIDTH / 2, 800, 3.05, head.behind + girlBody().drawing + head.front),
      null,
    );
  },
  // 坐着的狐狸不高，放在上半截，缩小的图里才看得到头。
  'fox-front': () =>
    studio(...DUSK, at(WIDTH / 2, 760, 1.3, foxSitting().drawing), 760 + 430 * 1.3),
  'fox-side': () =>
    studio(...DUSK, at(WIDTH / 2 - 60, 760, 1.2, foxSide().drawing), 760 + 430 * 1.2),
  'fox-face': () => studio(...DUSK, at(WIDTH / 2, 960, 2.9, foxSitting().drawing), null),
} satisfies Record<string, () => string>;
