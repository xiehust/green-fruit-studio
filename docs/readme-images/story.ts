/**
 * 截图用的示例作品《灯渡》，是为截图编的。台词、英文的拍摄说明和每个镜头的长短都写在这里，画面在 art/ 里。
 */

export const WORK = {
  name: '灯渡',
  aspectRatio: '16:9',
  styleType: 'anime',
  styleDescription: '二维国风动漫，深蓝夜色，暖橙灯火，水面有倒影，光晕柔和',
} as const;

/** 一行一段，段落编号从 1 开始，下面的 paragraphs 指的就是它。 */
export const SCRIPT = [
  '第一集：逆流的灯',
  '1-1 石桥渡口 夜 外',
  '△放灯节的夜里，满河都是莲花纸灯，顺着水往下漂。',
  '△阿梨站在渡口，双手捧着最后一盏灯，低头看着灯芯。',
  '阿梨（小声）：今年的愿望，就写给你吧。',
  '△灯一入水，却转了个头，逆着水往上游漂去。',
  '△阿梨追上石桥，往上游看。',
  '阿梨：喂，你走反啦！',
  '1-2 芦苇荡 夜 外',
  '△芦苇荡深处，一只白狐坐在旧木船上，身后是很大的月亮。',
  '白狐：灯没有走反，是它认得路。',
  '△阿梨愣住，萤火虫从她面前飞过。',
  '阿梨：你……会说话？',
  '△一人一狐坐上小船，跟着那盏灯，划进月亮的倒影里。',
  '白狐（画外音）：坐稳了，天亮之前还来得及。',
];

export const PEOPLE = {
  阿梨: {
    color: 'navy',
    appearance: '十六岁，栗色齐肩短发，齐刘海，琥珀色眼睛，左边系一条红发绳',
    look: '放灯节',
    description: '靛蓝色交领短褂，袖上绣着白色小花，米色百褶长裙，红腰带，红布鞋',
    voiceId: 'minimax:Chinese (Mandarin)_Crisp_Girl',
    picture: 'girl',
  },
  白狐: {
    color: 'white',
    appearance: '雪白的狐狸，金色的眼睛，额头一点朱红，眼尾一抹红，耳尖和尾尖是灰蓝色',
    look: '平常',
    description: '脖子上系一条红绳，挂着一只小铜铃',
    voiceId: 'minimax:Chinese (Mandarin)_Gentleman',
    picture: 'fox',
  },
} as const;
export type Name = keyof typeof PEOPLE;

export const PLACES = {
  石桥渡口: {
    description: '河两岸是亮着格子窗的木楼，檐下挂红灯笼，远处一座石拱桥，河面上漂满莲花纸灯',
    picture: 'ferry',
  },
  芦苇荡: {
    description: '开阔的水面，岸边长满芦苇，低低的薄雾，萤火虫，水中央一条旧木船',
    picture: 'marsh',
  },
} as const;
export type Place = keyof typeof PLACES;

interface Shot {
  paragraphs: number[];
  seconds: number;
  size: string;
  camera: string;
  action: string;
  cast: Name[];
  lines: { paragraph: number; quote: string; speaker: Name; tone: string; offscreen?: boolean }[];
  english: string;
  /** 一共出几个候选，选用第几个。 */
  takes: number;
  chosen: number;
}

export const SCENES: { location: Place; time: string; heading: number; shots: Shot[] }[] = [
  {
    location: '石桥渡口',
    time: '夜',
    heading: 2,
    shots: [
      {
        paragraphs: [3],
        ...{ seconds: 5, size: 'extreme_wide', camera: 'push_in', takes: 2, chosen: 1 },
        action: '放灯节的夜里，满河莲花纸灯顺着水往下漂',
        cast: [],
        lines: [],
        english:
          'Extreme wide shot of a river town at night. Hundreds of glowing lotus lanterns drift downstream under a full moon. Slow push in.',
      },
      {
        paragraphs: [4, 5],
        ...{ seconds: 6, size: 'medium_close', camera: 'push_in', takes: 4, chosen: 1 },
        action: '阿梨双手捧着最后一盏莲花灯，低头看着灯芯，灯光从下面照亮她的脸',
        cast: ['阿梨'],
        lines: [{ paragraph: 5, quote: '今年的愿望，就写给你吧。', speaker: '阿梨', tone: '小声' }],
        english:
          'Medium close-up. 阿梨 holds a glowing lotus lantern in both hands at chest height and looks down at its flame. Warm light from below, soft moonlight on her hair. Slow push in.',
      },
      {
        paragraphs: [6],
        ...{ seconds: 5, size: 'close', camera: 'static', takes: 2, chosen: 1 },
        action: '一盏莲花灯在水面上转了个头，逆着水往上游漂去，后面留下细细的波纹',
        cast: [],
        lines: [],
        english:
          'Close-up of one lotus lantern on dark water. It turns around and glides upstream against the current, leaving a thin wake. Static camera.',
      },
      {
        paragraphs: [7, 8],
        ...{ seconds: 5, size: 'wide', camera: 'tracking', takes: 2, chosen: 1 },
        action: '阿梨追上石桥，停在栏杆边，往上游看',
        cast: ['阿梨'],
        lines: [{ paragraph: 8, quote: '喂，你走反啦！', speaker: '阿梨', tone: '着急' }],
        english:
          'Wide shot. 阿梨 runs onto the stone bridge from frame right, stops at the railing and looks left, upstream. The full moon is behind her. The camera tracks with her, then holds.',
      },
    ],
  },
  {
    location: '芦苇荡',
    time: '夜',
    heading: 9,
    shots: [
      {
        paragraphs: [10],
        ...{ seconds: 5, size: 'extreme_wide', camera: 'static', takes: 2, chosen: 1 },
        action: '芦苇荡深处，白狐坐在旧木船上，身后是很大的月亮',
        cast: ['白狐'],
        lines: [],
        english:
          'Extreme wide shot of a reed marsh at night. 白狐 sits upright on an old wooden boat in the middle of the water, a huge full moon behind. Fireflies drift by. Static camera.',
      },
      {
        paragraphs: [11],
        ...{ seconds: 5, size: 'medium_close', camera: 'push_in', takes: 2, chosen: 1 },
        action: '白狐看着镜头，慢慢开口',
        cast: ['白狐'],
        lines: [
          { paragraph: 11, quote: '灯没有走反，是它认得路。', speaker: '白狐', tone: '平静' },
        ],
        english:
          'Medium close-up of 白狐, facing the camera, moonlight on its white fur. It speaks slowly, ears still. Slow push in.',
      },
      {
        paragraphs: [12, 13],
        ...{ seconds: 5, size: 'medium_close', camera: 'static', takes: 2, chosen: 1 },
        action: '阿梨愣住，睁大眼睛，萤火虫从她面前飞过',
        cast: ['阿梨'],
        lines: [{ paragraph: 13, quote: '你……会说话？', speaker: '阿梨', tone: '吃惊' }],
        english:
          'Medium close-up. 阿梨 freezes with wide eyes and a slightly open mouth while fireflies cross in front of her face. Cool moonlight from the right. Static camera.',
      },
      {
        paragraphs: [14, 15],
        ...{ seconds: 7, size: 'extreme_wide', camera: 'pull_out', takes: 1, chosen: 1 },
        action: '小船载着阿梨和白狐，跟着那盏灯，慢慢划进月亮的倒影里',
        cast: ['阿梨', '白狐'],
        lines: [
          {
            ...{ paragraph: 15, quote: '坐稳了，天亮之前还来得及。', speaker: '白狐' },
            ...{ tone: '温和', offscreen: true },
          },
        ],
        english:
          'Extreme wide shot. 阿梨 and 白狐 ride a small wooden boat that follows one glowing lantern into the reflection of the moon. Slow pull out.',
      },
    ],
  },
];

/** 第 4 个镜头的白模：阿梨跑上桥，停在栏杆边。 */
export const PREVIZ = `const ali = person('阿梨', { color: 'navy', height: 1.6, at: [8.4, 0] });
stairs([6.4, 0], [3.2, 0], { width: 2.4, steps: 4 });
box([-0.6, 0], { size: [7.6, 0.8, 2.4] });
for (let x = -4; x <= 3; x += 1) pole([x, 0.8, -1.1], [x, 1.7, -1.1], { width: 0.12 });
pole([-4.2, 1.7, -1.1], [3.2, 1.7, -1.1], { width: 0.12 });

ali.run([0, 2.4], [-0.6, 0.4]);
ali.turn([2.4, 2.9], 'left');
ali.point([3, 4.6], [-9, 0.6, -2], {});

camera(1, { look: { at: ali, up: 0.1 }, angle: 12, distance: 6.4, height: 1.9, lens: 35 })
  .to([2.4, 4.4], { distance: 4.6, height: 1.6 });

beat([0, 2.4], '阿梨从右边跑上石桥');
beat([2.4, 5], '她在栏杆边停下，望向上游，抬手指着那盏灯');`;

export const LYRICS = `[主歌]
一盏灯逆着水走
不肯跟着人群漂流
桥下的月亮很旧
照着谁没说出口

[副歌]
你往上游我也往上游
把昨天的名字轻轻捞起
天亮之前请别回头
河会记得我们来过这里`;
export const SONG = {
  name: '逆流的灯',
  style: 'Mandarin folk pop, gentle female voice, guzheng and soft strings, 76 BPM',
};

/** 1 号的一处听成了别的字，页面会标出来。 */
export const MISHEARD = { take: 1, wanted: '漂流', heard: '飘走' };

/** 成片开头的片名，和片尾的名单。total 是成片几秒。 */
export const TITLES = (total: number) => [
  { kind: 'title', text: '灯渡', place: 'middle', start: 0.8, end: 4.4 },
  {
    ...{ kind: 'credits', text: '片尾曲：逆流的灯\n画面：程序画的示例', place: 'low' },
    ...{ start: total - 3.5, end: total - 0.5 },
  },
];
