import {
  type CameraMove,
  H3_IMAGE_LIMITS,
  IMAGE_PURPOSE_LABELS,
  SHOT_SIZE_LABELS,
  SHOT_TEXT_LABELS,
  type StyleType,
  seconds,
} from '@green-fruit/shared';
import { identitiesOf } from './names.ts';
import type { ScheduledLine, ScheduledShot } from './schedule.ts';
import {
  beatsIn,
  type PromptContent,
  type PromptSpec,
  prepareVideo,
  quote,
  say,
} from './segment-video.ts';
import type { CharacterSnapshot } from './snapshot.ts';
import type { VideoCapabilities, VideoModel } from './video.ts';

/** 数字和写法的依据见 docs/research/minimax-api.md。 */
const CAPABILITIES: VideoCapabilities = {
  minSeconds: 4,
  maxSeconds: 15,
  maxPromptLength: 7000,
  maxImages: 9,
  maxVideos: 3,
  maxVideoSeconds: 15,
  maxAudios: 3,
  minClipSeconds: 2,
  maxAudioSeconds: 15,
  maxFiles: 12,
  audioNeedsPicture: true,
  framesExcludeReferences: true,
  image: { ...H3_IMAGE_LIMITS, maxPixels: null, maxBytes: 30_000_000 },
};

/** 768P 每秒 0.5 元；参考图前 5 张免费，之后每张 0.2 元；参考音频免费。 */
const PRICE = { centsPerSecond: 50, freeImages: 5, centsPerImage: 20 };

export const MINIMAX_H3: Omit<VideoModel, 'simulated'> = {
  model: 'MiniMax-H3',
  label: 'MiniMax H3',
  // 真实接口还没有接，只有模拟的。
  protocol: null,
  capabilities: CAPABILITIES,
  resolution: '768P',
  frameRate: 24,
  upscale: '选用之后再生成 2K',
  canCancel: true,
  submitsPerMinute: null,
  consoleUrl: null,
  free: false,
  whyNoOpenings: '官方接口的首帧不能和参考图、标准音一起用',
  withoutVoice: 'sent',
  prepare: (segment) => prepareVideo(H3_PROMPT, segment),
  modes: [
    {
      mode: 'realtime',
      priceNote: '每秒 0.5 元；参考图前 5 张免费，之后每张 0.2 元',
      waitNote: '马上开始排队',
      whereToFindId: '到 MiniMax 开放平台查视频任务列表，能查 7 天内的',
      cents: ({ seconds: length, images }) =>
        Math.ceil(length * PRICE.centsPerSecond) +
        Math.max(0, images - PRICE.freeImages) * PRICE.centsPerImage,
    },
  ],
};

const STYLES: Record<StyleType, string> = {
  // 二维还是三维由画风描述决定。
  anime: '动画，不要真人实拍的质感',
  anime_3d: '三维动画电影，三维建模的角色、材质和布光，不是二维手绘，也不要真人实拍的质感',
  realistic: '真人实拍感，自然光线和自然肤质，人物全部是虚构的',
};

/** 幅度和速度统一写成小而慢，要更快、更大时写在动作里。 */
export const CAMERA_PHRASES: Record<CameraMove, string> = {
  static: '固定镜头，机位和画面范围都不动',
  push_in: '镜头小幅度缓慢推近',
  pull_out: '镜头小幅度缓慢拉远',
  zoom_in: '机位不动，变焦缓慢放大',
  zoom_out: '机位不动，变焦缓慢缩小',
  pan_left: '机位不动，镜头缓慢向左摇',
  pan_right: '机位不动，镜头缓慢向右摇',
  tilt_up: '机位不动，镜头缓慢向上摇',
  tilt_down: '机位不动，镜头缓慢向下摇',
  truck_left: '镜头缓慢向左平移',
  truck_right: '镜头缓慢向右平移',
  pedestal_up: '镜头缓慢垂直上升',
  pedestal_down: '镜头缓慢垂直下降',
  tracking: '镜头跟着主体移动，保持距离',
  // 官方手册建议拆成平移加反方向的摇，不直接写“环绕”。
  arc_left: '镜头缓慢向左平移，同时向右摇',
  arc_right: '镜头缓慢向右平移，同时向左摇',
  handheld: '手持拍摄，画面轻微晃动',
};

// ---- 提示词 ----

/** 官方手册的三段式。 */
function writePrompt({ segment, timeline, images, previz, hasLines }: PromptContent): string {
  const identities = identitiesOf(segment);
  const identify = (characterId: string) => identities.get(characterId) ?? '身份不明的人';
  const refs = (owner: string | null) =>
    images
      .map((image, index) => ({ ...image, ref: `@图片${index + 1}` }))
      .filter((image) => image.characterId === owner)
      .map((image) => `${image.ref}（${IMAGE_PURPOSE_LABELS[image.purpose]}）`)
      .join('、');

  const people = segment.characters.map(({ characterId, look }) => {
    const identity = identify(characterId);
    if (!look) return `${identity}只有声音，不出现在画面里。`;
    return `${refs(characterId)}是${identity}的人物参考，锁定脸、发型和服装，不照搬图里的姿势和构图。${say(look.appearance)}${say(look.description)}`;
  });
  const place = `${refs(null)}是场景参考，锁定空间结构和陈设，不要图中的人。${say(segment.location.description)}`;
  const order = timeline
    .flatMap(({ lines }) => lines)
    .map((line) => `${identify(line.characterId)}说${quote(line.text)}`)
    .join('，');
  const audio = `@音频1 是音频复用，作为整段视频的完整音轨，不改词、不重念、不增加对白。内容依次是：${order}。`;

  const total = seconds(timeline.at(-1)?.endMs ?? 0);
  const orientation = segment.aspectRatio === '9:16' ? '竖屏' : '横屏';
  const idea = [
    `${total} 秒${orientation}视频。${STYLES[segment.style.type]}。${say(segment.style.description)}`,
    segment.time && `时间和光线：${say(segment.time)}`,
    segment.blocking && `开场站位：${say(segment.blocking)}`,
    timeline.length === 1 ? '一镜到底，不要切镜。' : `共 ${timeline.length} 个镜头，按时间切换。`,
  ];

  return [
    '【参考素材说明】',
    ...people,
    place,
    ...(hasLines ? [audio] : []),
    '',
    '【核心创意】',
    ...idea.filter((line) => line !== ''),
    '',
    PROCESS_HEADING,
    ...timeline.flatMap((scheduled, index) =>
      describeShot(scheduled, index, identify, segment.characters, previz),
    ),
    '',
    `${hasLines ? '' : '没有对白，没有人开口说话。只有画面里动作和环境发出的声音。'}画面中不要出现任何字幕、文字或水印，不要出现没有说明的人。`,
    '非叙事性音乐：N/A。不要额外添加背景音乐。',
  ].join('\n');
}

const PROCESS_HEADING = '【画面过程说明】';

export const H3_PROMPT: PromptSpec = {
  label: 'MiniMax H3',
  capabilities: CAPABILITIES,
  freeImages: PRICE.freeImages,
  marks: { image: '@图片', audio: '@音频' },
  processHeading: PROCESS_HEADING,
  shotTime: /^([\d.]+)–([\d.]+) 秒：/gm,
  write: writePrompt,
};

function describeShot(
  { shot, startMs, endMs, lines }: ScheduledShot,
  index: number,
  identify: (characterId: string) => string,
  characters: CharacterSnapshot[],
  previz: PromptContent['previz'],
): string[] {
  const detail = (field: 'cameraPosition' | 'lens' | 'composition' | 'eyeline' | 'focus') =>
    shot[field] && `${SHOT_TEXT_LABELS[field]}：${say(shot[field])}`;
  const cast = characters.filter(({ characterId }) => shot.cast.includes(characterId));
  const picture = [
    index > 0 && '切镜。',
    shot.size && `${SHOT_SIZE_LABELS[shot.size]}。`,
    detail('cameraPosition'),
    detail('lens'),
    detail('composition'),
    cast.length > 0
      ? `画面里有${cast.map(({ characterId }) => identify(characterId)).join('、')}。`
      : '画面里没有人。',
    say(shot.action),
    ...beatsIn(previz, { startMs, endMs }).map(
      (beat) => `${seconds(beat.startMs)} 秒到 ${seconds(beat.endMs)} 秒，${say(beat.text)}`,
    ),
    detail('eyeline'),
    detail('focus'),
    shot.cameraMove && `${CAMERA_PHRASES[shot.cameraMove]}。`,
  ];
  return [
    `${seconds(startMs)}–${seconds(endMs)} 秒：${picture.filter(Boolean).join('')}`,
    ...lines.map((line) => describeLine(line, shot.cast, identify)),
  ];
}

function describeLine(
  line: ScheduledLine,
  cast: string[],
  identify: (characterId: string) => string,
): string {
  const who = identify(line.characterId);
  const tone = line.tone ? `语气：${say(line.tone)}` : '';
  const when = `${seconds(line.startMs)} 秒到 ${seconds(line.endMs)} 秒`;
  if (line.offscreen) {
    const closed = cast.length > 0 ? '画面里的人都闭着嘴，不对口型。' : '';
    return `${when}，${who}的画外音：${quote(line.text)}${tone}${closed}`;
  }
  const others = cast.length > 1 ? '其他人闭着嘴听。' : '';
  return `${when}，${who}开口说：${quote(line.text)}${tone}口型跟随 @音频1，嘴部没有遮挡。${others}`;
}
