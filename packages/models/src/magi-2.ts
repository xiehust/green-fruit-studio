import { COLORS, type Color } from '@green-fruit/previz';
import {
  type CameraMove,
  IMAGE_PURPOSE_LABELS,
  SHOT_SIZE_LABELS,
  SHOT_TEXT_LABELS,
  type StyleType,
  seconds,
} from '@green-fruit/shared';
import { identitiesOf } from './names.ts';
import { viewsInChinese } from './previz-words.ts';
import type { ScheduledLine, ScheduledShot } from './schedule.ts';
import {
  beatsIn,
  type PromptContent,
  type PromptSpec,
  prepareVideo,
  quote,
  say,
} from './segment-video.ts';
import type { VideoCapabilities, VideoModel, VideoModeSpec } from './video.ts';

/** 数字和写法的依据见 docs/research/magi-2-api.md。 */
const CAPABILITIES: VideoCapabilities = {
  minSeconds: 4,
  maxSeconds: 30,
  // 接口文档写 15,000 个码点，提示词指南写 20,000 个字符，按小的算。
  maxPromptLength: 15_000,
  maxImages: 10,
  maxVideos: 5,
  maxVideoSeconds: 30,
  maxAudios: 5,
  minClipSeconds: 2,
  maxAudioSeconds: 30,
  maxFiles: 20,
  audioNeedsPicture: false,
  framesExcludeReferences: true,
  image: {
    minSide: 16,
    maxSide: 10_000,
    maxRatio: 100,
    maxPixels: 16_000_000,
    maxBytes: 30_000_000,
  },
};

/** 1080p 每秒多少分。MAGI-2 的参考素材都不另外收费。 */
const CENTS_PER_SECOND = { batch: 30, realtime: 50 };

export const MAGI_2: Omit<VideoModel, 'simulated'> = {
  model: 'magi-2',
  label: 'MAGI-2',
  protocol: 'sand_ai',
  capabilities: CAPABILITIES,
  resolution: '1080p',
  frameRate: 25,
  upscale: null,
  canCancel: false,
  submitsPerMinute: 20,
  consoleUrl: 'https://platform.sandai.cn',
  free: false,
  whyNoOpenings: '官方接口的首帧不能和参考图、标准音一起用',
  withoutVoice: 'sent',
  prepare: (segment) => prepareVideo(MAGI_2_PROMPT, segment),
  modes: [
    {
      mode: 'batch',
      priceNote: '每秒 0.3 元，参考素材不另外收费',
      waitNote: '闲时生成，不保证什么时候好，过期不收费',
      whereToFindId:
        '到 Sand.ai 开放平台的控制台按提交时间找，编号是一串数字。离线批次的编号，或者“生成记录”里这个视频的编号，都可以',
      cents: ({ seconds: length }) => Math.ceil(length * CENTS_PER_SECOND.batch),
    },
    {
      mode: 'realtime',
      priceNote: '每秒 0.5 元，参考素材不另外收费',
      waitNote: '马上开始排队',
      whereToFindId: '到 Sand.ai 开放平台的控制台，在“生成记录”里按提交时间找，编号是一串数字',
      cents: ({ seconds: length }) => Math.ceil(length * CENTS_PER_SECOND.realtime),
    },
  ],
};

export const STYLES: Record<StyleType, string> = {
  anime: '动画，不要真人实拍的质感',
  anime_3d: '三维动画电影，三维建模的角色、材质和布光，不是二维手绘，也不要真人实拍的质感',
  realistic: '写实，真人实拍的质感，自然光线和自然肤质，人物全部是虚构的',
};

/** 指南要求写明摄影机由谁操控、怎么走。幅度和速度统一写成小而慢，要更快、更大时写在动作里。 */
export const CAMERA_PHRASES: Record<CameraMove, string> = {
  static: '摄影机固定，机位和画面范围都不动',
  push_in: '摄影机小幅度缓慢向前推近',
  pull_out: '摄影机小幅度缓慢向后拉远',
  zoom_in: '机位不动，变焦缓慢放大',
  zoom_out: '机位不动，变焦缓慢缩小',
  pan_left: '机位不动，摄影机缓慢向左摇摄',
  pan_right: '机位不动，摄影机缓慢向右摇摄',
  tilt_up: '机位不动，摄影机缓慢向上摇摄',
  tilt_down: '机位不动，摄影机缓慢向下摇摄',
  truck_left: '摄影机缓慢向左平移',
  truck_right: '摄影机缓慢向右平移',
  pedestal_up: '摄影机缓慢垂直升高',
  pedestal_down: '摄影机缓慢垂直降低',
  tracking: '摄影机稳定跟拍主体，保持距离，主体大小基本不变',
  arc_left: '摄影机向左缓慢环绕主体，主体本身不转',
  arc_right: '摄影机向右缓慢环绕主体，主体本身不转',
  handheld: '摄影师手持拍摄，画面轻微晃动',
};

export const PROCESS_HEADING = '【分镜过程】';

/**
 * 按国内站的提示词指南写：先逐份说明素材，再概括，然后是首尾相接的分镜，最后是全片的声音和画面要求。
 * 指代素材用指南里的“@图1”。音频没有官方示例，照同样的规律写。
 */
function writePrompt({ segment, timeline, images, previz, hasLines }: PromptContent): string {
  const identities = identitiesOf(segment);
  const identify = (characterId: string) => identities.get(characterId) ?? '身份不明的人';
  const refs = (owner: string | null) =>
    images
      .map((image, index) => ({ ...image, ref: `@图${index + 1}` }))
      .filter((image) => image.characterId === owner)
      .map((image) => `${image.ref}（${IMAGE_PURPOSE_LABELS[image.purpose]}）`)
      .join('、');

  const people = segment.characters.map(({ characterId, look }) => {
    const identity = identify(characterId);
    if (!look) return `${identity}：只有声音，不出现在画面里。`;
    return `${refs(characterId)}：都是${identity}。保持参考图中的脸、发型、服装和身体比例，只参考外形，不沿用站姿、背景和构图。${say(look.appearance)}${say(look.description)}`;
  });
  const place = `${refs(null)}：场景。参考空间结构、陈设和材质，不要图中的人。${say(segment.location.description)}`;
  const ref = previz?.ref ?? null;
  const roles = (previz?.people ?? []).map(({ color, characterId }) => {
    const identity = characterId && identities.get(characterId);
    return `${COLORS[color as Color].label}的小人是${identity || '没有名字的路人'}`;
  });
  // 指南要求写明每份素材取什么、不要什么。
  const staging = `${ref}：灰色的 3D 动作预演。只取其中的运镜、构图、时间、站位和身体动作，不要它的灰色样子、小人、方块和光线，灰色方块的地方画成场景里真实的东西。小人只是替身，从第一帧起就画成对应的人，有脸、头发和衣服，画面里任何时候都不出现没有脸的单色小人。${roles.length > 0 ? `${roles.join('，')}。` : ''}`;
  const order = timeline
    .flatMap(({ lines }) => lines)
    .map((line) => `${identify(line.characterId)}说${quote(line.text)}`)
    .join('，');
  const audio = `@音频1：整段视频的对白录音，时长和视频相同。直接沿用这段声音，不改词、不重新配音、不增加对白。内容依次是：${order}。`;

  // 有画外音时不能写“无旁白”，模型可能会把画外音也去掉。
  const hasOffscreen = timeline.some(({ lines }) => lines.some((line) => line.offscreen));
  const narration = hasOffscreen ? '除了上面写明的画外音，没有别的旁白' : '无旁白';
  const total = seconds(timeline.at(-1)?.endMs ?? 0);
  const orientation = segment.aspectRatio === '9:16' ? '竖屏' : '横屏';
  const cuts = timeline.slice(1).map(({ startMs }) => seconds(startMs));
  const overview = [
    `${total} 秒，${segment.aspectRatio} ${orientation}。${STYLES[segment.style.type]}。${say(segment.style.description)}`,
    segment.time && `时间和光线：${say(segment.time)}`,
    !ref && segment.blocking && `开场站位：${say(segment.blocking)}`,
    timeline.length === 1
      ? '一镜到底，不切镜。'
      : `共 ${timeline.length} 个镜头，切点是第 ${cuts.join('、')} 秒，不要多切。时间码只用来安排，不显示在画面上。`,
  ];

  return [
    '【参考素材】',
    ...people,
    place,
    ...(ref ? [staging] : []),
    ...(hasLines ? [audio] : []),
    '',
    '【整体内容】',
    ...overview.filter((text) => text !== ''),
    '',
    PROCESS_HEADING,
    ...timeline.flatMap((scheduled, index) =>
      describeShot(scheduled, index, { segment, previz }, identify, describeLine),
    ),
    '',
    '【声音】',
    hasLines
      ? `对白只用 @音频1。动作和环境的声音保持轻微，不盖过对白。无背景音乐，${narration}。`
      : '无对白，没有人开口说话。只有画面里动作和环境发出的声音。无背景音乐，无旁白。',
    '',
    '【全局要求】',
    '同一个人从头到尾外观不变，转身、遮挡和切镜之后也一样。画面中不要出现字幕、文字或水印，不要出现没有说明的人。',
  ].join('\n');
}

type DescribeLine = (
  line: ScheduledLine,
  peopleInFrame: number,
  identify: (characterId: string) => string,
) => string;

/** 一个镜头的画面和台词。自部署的也用它，只有台词的写法不同。 */
export function describeShot(
  { shot, startMs, endMs, lines }: ScheduledShot,
  index: number,
  { segment: { characters }, previz }: Pick<PromptContent, 'segment' | 'previz'>,
  identify: (characterId: string) => string,
  describeLine: DescribeLine,
): string[] {
  const detail = (field: 'cameraPosition' | 'lens' | 'composition' | 'eyeline' | 'focus') =>
    shot[field] && `${SHOT_TEXT_LABELS[field]}：${say(shot[field])}`;
  const cast = characters.filter(({ characterId }) => shot.cast.includes(characterId));
  const ref = previz?.ref ?? null;
  const views = ref ? previz?.shots[index]?.views : undefined;
  const words = views && viewsInChinese(views, previz?.shots[index - 1]?.views);
  const picture = [
    index > 0 && `第 ${seconds(startMs)} 秒硬切${words ? `，${words.jump}` : ''}。`,
    ...(ref
      ? [words && `${words.framing}。`]
      : [
          shot.size && `${SHOT_SIZE_LABELS[shot.size]}。`,
          detail('cameraPosition'),
          detail('lens'),
          detail('composition'),
        ]),
    cast.length > 0
      ? `画面里有${cast.map(({ characterId }) => identify(characterId)).join('、')}。`
      : '画面里没有人。',
    say(shot.action),
    ...beatsIn(previz, { startMs, endMs }).map(
      (beat) => `第 ${seconds(beat.startMs)} 秒到第 ${seconds(beat.endMs)} 秒：${say(beat.text)}`,
    ),
    detail('eyeline'),
    detail('focus'),
    ref
      ? `${words ? `${words.move}。` : ''}运镜、景别和构图照着 ${ref} 同一时间的画面。`
      : shot.cameraMove && `${CAMERA_PHRASES[shot.cameraMove]}。`,
  ];
  return [
    `镜头 ${index + 1}｜${seconds(startMs)}–${seconds(endMs)} 秒`,
    picture.filter(Boolean).join(''),
    ...lines.map((line) => describeLine(line, cast.length, identify)),
  ];
}

const describeLine: DescribeLine = (line, peopleInFrame, identify) => {
  const who = identify(line.characterId);
  const tone = line.tone ? `语气：${say(line.tone)}` : '';
  const when = `第 ${seconds(line.startMs)} 秒到第 ${seconds(line.endMs)} 秒`;
  if (line.offscreen) {
    const closed = peopleInFrame > 0 ? '画面里的人都闭着嘴，不对口型。' : '';
    return `${when}，${who}的画外音：${quote(line.text)}${tone}${closed}`;
  }
  const others = peopleInFrame > 1 ? '其他人闭着嘴听。' : '';
  return `${when}，${who}开口说：${quote(line.text)}${tone}口型和 @音频1 里的这一句同步，嘴部没有遮挡。${others}`;
};

/** 镜头的起止时间，和 describeShot 写的一致。 */
export const SHOT_TIME = /^镜头 \d+｜([\d.]+)–([\d.]+) 秒$/gm;

export const MAGI_2_PROMPT: PromptSpec = {
  label: 'MAGI-2',
  capabilities: CAPABILITIES,
  // 都不收费，有空位就带上地点的其他角度。
  freeImages: CAPABILITIES.maxImages,
  // 视频也没有官方示例，写法和音频一样照着规律来。
  marks: { image: '@图', audio: '@音频', video: '@视频' },
  // 官方提示词工具的中文例子用的是“@图片1”，人也可能这样写。
  otherMarks: { image: ['@图片'], audio: [] },
  processHeading: PROCESS_HEADING,
  shotTime: SHOT_TIME,
  write: writePrompt,
};

// ---- MAGI-2.5 ----

/** 2026-12-31 上线，接口和 MAGI-2 相同，能带的素材更多。依据见 docs/research/magi-2-api.md 的“MAGI-2.5”。 */
const CAPABILITIES_2_5: VideoCapabilities = {
  ...CAPABILITIES,
  maxPromptLength: 20_000,
  maxImages: 50,
  maxVideos: 10,
  maxAudios: 10,
  maxFiles: 70,
};

/** 官方还没有单独的提示词指南，写法照 MAGI-2 的。 */
const MAGI_2_5_PROMPT: PromptSpec = {
  ...MAGI_2_PROMPT,
  label: 'MAGI-2.5',
  capabilities: CAPABILITIES_2_5,
  freeImages: CAPABILITIES_2_5.maxImages,
};

/** 参考视频另外收费，每秒多少分。我们只有带着白模时才发参考视频。 */
const REFERENCE_VIDEO_CENTS = { batch: 18, realtime: 30 };

const [BATCH, REALTIME] = MAGI_2.modes as readonly [VideoModeSpec, VideoModeSpec];
/** 供应商给的秒数最多 3 位小数。先去掉小数相乘的误差，免得多算一分。 */
const centsOf =
  (mode: 'batch' | 'realtime'): VideoModeSpec['cents'] =>
  ({ seconds: length, videoSeconds = 0 }) =>
    Math.ceil(
      Number(
        (length * CENTS_PER_SECOND[mode] + videoSeconds * REFERENCE_VIDEO_CENTS[mode]).toFixed(3),
      ),
    );

export const MAGI_2_5: Omit<VideoModel, 'simulated'> = {
  ...MAGI_2,
  model: 'magi-2-5',
  label: 'MAGI-2.5',
  capabilities: CAPABILITIES_2_5,
  prepare: (segment) => prepareVideo(MAGI_2_5_PROMPT, segment),
  modes: [
    {
      ...BATCH,
      priceNote: '每秒 0.3 元；带着白模时，白模每秒另收 0.18 元；参考图限时免费',
      cents: centsOf('batch'),
    },
    {
      ...REALTIME,
      priceNote: '每秒 0.5 元；带着白模时，白模每秒另收 0.3 元；参考图限时免费',
      cents: centsOf('realtime'),
    },
  ],
};
