import { both } from '../../../apps/worker/art/heads.ts';
import {
  at,
  blur,
  clip,
  ellipse,
  group,
  line,
  path,
  random,
  rectangle,
} from '../../../apps/worker/art/svg.ts';
import { halo, lit, mist } from './light.ts';
import {
  foxSide,
  foxSitting,
  girlBody,
  girlBodySide,
  girlFront,
  girlSide,
  type Mood,
} from './people.ts';
import { ferry, floating, HEIGHT, lotus, marsh, WIDTH } from './places.ts';

/** 《灯渡》第 1 集每个镜头的画面，1920×1080。take 是第几次拍，取景和光稍有不同，像真的多出了几个候选。 */

/** 虚掉的背景。 */
const soft = (body: string, scale: number, x: number, y: number, size: 8 | 14 | 26 = 14) =>
  group(blur(size), group({ transform: `translate(${x},${y}) scale(${scale})` }, body));

/** 虚成一团一团的灯光。 */
function bokeh(seed: number, count: number, from: number, to: number, colors: string[]): string {
  const next = random(seed);
  return Array.from({ length: count }, () => {
    const [x, y, r] = [next() * WIDTH, from + next() * (to - from), 12 + next() * 34];
    const color = colors[Math.floor(next() * colors.length)] as string;
    return (
      ellipse(x, y, r, r, color, {
        opacity: 0.16 + next() * 0.3,
        style: 'mix-blend-mode:screen',
        ...blur(2),
      }) + halo(x, y, r * 2.4, color, 0.3)
    );
  }).join('');
}

const WARM = ['#ffb35c', '#ff8a45', '#ffd89a'];
const FIREFLY = ['#e6ff9a', '#c8f58a', '#fff3c0'];
const NIGHT = '#8792cc';

function girlBust(mood: Mood): string {
  const head = girlFront(mood);
  return head.behind + girlBody().drawing + head.front;
}

/** 捧着灯的两只手和袖口，原点在灯底。 */
function holding(): string {
  const skin = '#fde3d3';
  const edge = { stroke: '#b98577', 'stroke-width': 2 };
  return both(
    [
      path(
        'M-330,190 C-250,70 -170,16 -100,6 L-78,58 C-130,100 -170,190 -180,300 L-330,300Z',
        '#3b5796',
        {
          stroke: '#182545',
          'stroke-width': 3,
        },
      ),
      path('M-116,2 L-88,-2 C-72,20 -66,44 -68,66 L-96,86 C-102,56 -108,28 -116,2Z', '#fbe8d6', {
        stroke: '#182545',
        'stroke-width': 2.4,
      }),
      path('M-90,6 C-64,-14 -36,-10 -2,6 L-2,44 C-30,62 -58,60 -76,48Z', skin, edge),
      line('M-62,16 C-44,10 -24,14 -4,24 M-66,30 C-46,26 -26,30 -6,36', '#b98577', 2, {
        opacity: 0.7,
      }),
    ].join(''),
  );
}

/** 近景：阿梨捧着灯，低头看着，灯光从下面照上来。 */
function girlWithLamp(take: number): string {
  const mood: Mood = (['down', 'smile', 'down', 'open'] as const)[take - 1] ?? 'down';
  const [x, y, scale] = (
    [
      [960, 430, 2.5],
      [1090, 462, 2.2],
      [840, 400, 2.75],
      [980, 480, 2.3],
    ] as const
  )[take - 1] ?? [960, 430, 2.5];
  const lampY = y + 290 * (scale / 2.5) + 190;
  return [
    soft(ferry({ seed: 10 + take }), 1.5, -480 + (take - 2) * 130, -330),
    bokeh(3 + take, 26, 380, 1000, WARM),
    lit(at(x, y, scale, girlBust(mood)), {
      tint: NIGHT,
      glow: halo(x, lampY - 90, 760, '#ff8a3c', 0.72) + halo(x, lampY - 130, 330, '#ffc98a', 0.42),
      rims: [
        { color: '#a9c2ff', dx: 7, dy: -5, blur: 3, opacity: 0.75 },
        { color: '#a9c2ff', dx: -7, dy: -5, blur: 3, opacity: 0.4 },
      ],
    }),
    halo(x, lampY - 70, 420, '#ff8a3c', 0.3),
    lit(at(x, lampY, 1.5, holding()), {
      tint: '#b9a6c8',
      glow: halo(x, lampY - 60, 420, '#ffb060', 0.9),
    }),
    at(x, lampY + 12, 2.5, lotus()),
    halo(x, lampY - 70, 300, '#fff0b4', 0.55),
    bokeh(30 + take, 7, 820, 1060, WARM),
  ].join('');
}

/** 特写：一盏灯逆着水往前漂，后面留下波纹。 */
function strayLamp(take: number): string {
  const x = take === 1 ? 1120 : 860;
  const wake = Array.from({ length: 7 }, (_, index) => {
    const [dx, dy] = [120 + index * 96, 18 + index * 17];
    return (
      line(
        `M${x - dx},${742 + dy} C${x - dx * 0.5},${742 + dy * 0.5} ${x - 60},760 ${x},764`,
        '#ffd2a0',
        3,
        { opacity: 0.42 - index * 0.05 },
      ) +
      line(
        `M${x - dx},${742 + dy * 2.3} C${x - dx * 0.5},${752 + dy * 1.5} ${x - 40},790 ${x + 10},784`,
        '#9db4ff',
        3,
        { opacity: 0.36 - index * 0.045 },
      )
    );
  }).join('');
  return [
    soft(ferry({ lamps: 46, seed: 31 }), 1.35, -340, -300, 8),
    rectangle(0, 470, WIDTH, 610, '#050a24', { opacity: 0.32 }),
    wake,
    floating(x, 760, 3.6),
    halo(x, 660, 620, '#ffae5c', 0.42),
    bokeh(5, 9, 900, 1080, WARM),
  ].join('');
}

/** 中景：阿梨跑上桥，回头的方向是月亮。 */
function onBridge(take: number): string {
  const head = girlSide();
  const body = head.behind + girlBodySide().drawing + head.front;
  const [x, scale] = take === 1 ? [1090, 0.53] : [880, 0.58];
  const deck = 905;
  const rail = Array.from({ length: 15 }, (_, index) => {
    const px = -40 + index * 148;
    const py = deck - 30 - 46 * Math.cos(((px - 960) / 1180) * (Math.PI / 2));
    return (
      rectangle(px - 15, py - 150, 30, 260, '#23224f') +
      rectangle(px - 22, py - 168, 44, 22, '#3b3a72') +
      ellipse(px, py - 180, 17, 15, '#4a4985') +
      line(`M${px - 20},${py - 168} h40`, '#8fa4f0', 3, { opacity: 0.7 })
    );
  }).join('');
  const bar = (offset: number, width: number, color: string) => {
    const d = Array.from({ length: 30 }, (_, index) => {
      const px = -40 + index * 70;
      const py = deck - 30 - 46 * Math.cos(((px - 960) / 1180) * (Math.PI / 2));
      return `${index ? 'L' : 'M'}${px},${py + offset}`;
    }).join(' ');
    return line(d, color, width);
  };
  return [
    group(
      { transform: 'translate(-420,-90) scale(1.45)' },
      group(blur(2), ferry({ lamps: 50, seed: 17 })),
    ),
    bokeh(8, 12, 560, 860, WARM),
    lit(at(x, deck - 22 - 1230 * scale, scale, body), {
      tint: '#7c88c6',
      glow: halo(x - 300, deck - 40, 620, '#ff9a4a', 0.75),
      rims: [{ color: '#c9d6ff', dx: -7, dy: -6, blur: 3, opacity: 0.95 }],
    }),
    bar(-110, 24, '#33326a'),
    bar(-122, 4, '#93a6ee'),
    bar(-40, 16, '#2a295c'),
    rail,
    path(
      `M0,${deck + 30} C500,${deck - 62} 1400,${deck - 62} ${WIDTH},${deck + 30} L${WIDTH},1080 L0,1080Z`,
      '#171640',
    ),
    mist(860, 220, '#b7c0f0', 0.3, 5),
  ].join('');
}

/** 全景：芦苇荡里，白狐坐在旧船上，身后是月亮。 */
function foxOnBoat(take: number): string {
  const x = take === 1 ? 1210 : 1090;
  return [
    marsh(),
    lit(at(x, 808 - 430 * 0.62, 0.62, foxSitting().drawing), {
      tint: '#a4aee0',
      glow: halo(x, 560, 300, '#dfe6ff', 0.5),
      rims: [{ color: '#fff6d8', dx: 4, dy: -6, blur: 3 }],
    }),
    halo(x, 660, 330, '#cfd8ff', 0.42),
  ].join('');
}

/** 近景：白狐开口说话。 */
function foxTalks(take: number): string {
  const [x, y, scale] = take === 1 ? [1010, 450, 2.25] : [860, 430, 2.5];
  return [
    soft(marsh({ boat: false }), 1.5, -760, -160, 14),
    halo(x + 60, y - 60, 640, '#fff0cf', 0.4),
    bokeh(44, 16, 200, 1040, FIREFLY),
    lit(at(x, y, scale, foxSitting(true).drawing), {
      tint: '#aab2e2',
      glow: halo(x - 420, y + 380, 640, '#9fb4ff', 0.5),
      rims: [
        { color: '#fff4d4', dx: 8, dy: -8, blur: 4 },
        { color: '#b6c8ff', dx: -6, dy: -2, blur: 3, opacity: 0.6 },
      ],
    }),
    bokeh(45, 6, 860, 1060, FIREFLY),
  ].join('');
}

/** 近景：阿梨愣住，萤火虫从面前飞过。 */
function girlStartled(take: number): string {
  const [x, y, scale] = take === 1 ? [900, 480, 2.5] : [1060, 440, 2.15];
  return [
    soft(marsh({ boat: false, fireflies: 20 }), 1.4, -60, -260, 14),
    bokeh(52, 20, 160, 1040, FIREFLY),
    lit(at(x, y, scale, girlBust('wide')), {
      tint: '#919dd6',
      glow:
        halo(x + 520, y + 60, 860, '#cddaff', 0.62) + halo(x - 380, y + 560, 500, '#ffa056', 0.7),
      rims: [
        { color: '#eaf0ff', dx: 8, dy: -5, blur: 3 },
        { color: '#ffb36a', dx: -6, dy: 3, blur: 3, opacity: 0.7 },
      ],
    }),
    bokeh(53, 6, 860, 1060, FIREFLY),
  ].join('');
}

/** 大远景：一人一狐坐着船，跟着那盏灯，划进月亮的倒影里。 */
function awayByBoat(take: number): string {
  const head = girlSide();
  const girl = head.behind + girlBodySide().drawing + head.front;
  const next = random(91 + take);
  const aboard = 'M0,0 L1920,0 L1920,812 L0,812Z';
  return [
    marsh({ boat: true, fireflies: 30 }),
    ...Array.from({ length: 9 }, (_, index) =>
      floating(120 + next() * 560, 690 + index * 8 + next() * 30, 0.16 + index * 0.02),
    ),
    clip(
      aboard,
      lit(at(1265, 830 - 760 * 0.33, 0.33, girl), {
        tint: '#7f8bca',
        rims: [{ color: '#fff3cf', dx: 3, dy: -4, blur: 2 }],
      }),
      lit(at(1010, 806 - 430 * 0.4, 0.4, foxSide().drawing), {
        tint: '#aab4e6',
        rims: [{ color: '#fff3cf', dx: 3, dy: -4, blur: 2 }],
      }),
    ),
    // 人和狐的下半截在船舷后面。
    at(
      1120,
      842,
      1.25,
      path(
        'M-352,-72 C-300,-40 -180,-30 0,-30 C180,-30 290,-42 366,-96 C350,-30 300,10 210,12 L-220,12 C-300,10 -340,-26 -352,-72Z',
        '#2b2444',
      ) +
        line('M-350,-70 C-300,-38 -180,-28 0,-28 C180,-28 290,-40 364,-94', '#a79ac0', 5, {
          opacity: 0.85,
        }),
    ),
    floating(560, 830, 0.95),
    halo(560, 800, 300, '#ffb060', 0.4),
    mist(880, 200, '#c5cdf5', 0.34, 3),
  ].join('');
}

/** 每个镜头的画法，按镜头号。 */
export const SHOTS: Record<number, (take: number) => string> = {
  1: (take) => ferry({ lamps: 62 + take * 6, seed: 10 + take }),
  2: girlWithLamp,
  3: strayLamp,
  4: onBridge,
  5: foxOnBoat,
  6: foxTalks,
  7: girlStartled,
  8: awayByBoat,
};
export const SHOT_SIZE = { width: WIDTH, height: HEIGHT };
