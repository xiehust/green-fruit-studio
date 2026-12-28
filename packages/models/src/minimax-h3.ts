import {
  type CameraMove,
  H3_IMAGE_LIMITS,
  IMAGE_PURPOSE_LABELS,
  type ImagePurpose,
  type RequestMaterial,
  SHOT_SIZE_LABELS,
  SHOT_TEXT_LABELS,
  type StyleType,
  seconds,
  type VideoRequest,
} from '@green-fruit/shared';
import { type ScheduledLine, type ScheduledShot, scheduleLines } from './schedule.ts';
import type { ApprovedSnapshot, SegmentSnapshot } from './snapshot.ts';
import {
  checkMaterials,
  type PreparedVideo,
  type VideoCapabilities,
  type VideoModel,
} from './video.ts';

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
  image: H3_IMAGE_LIMITS,
};

/** 768P 每秒 0.5 元；参考图前 5 张免费，之后每张 0.2 元；参考音频免费。 */
const PRICE = { centsPerSecond: 50, freeImages: 5, centsPerImage: 20 };

export const MINIMAX_H3: Omit<VideoModel, 'simulated'> = {
  model: 'MiniMax-H3',
  label: 'MiniMax H3',
  capabilities: CAPABILITIES,
  prepare: prepareMinimaxH3,
  cents: ({ seconds: length, images }) =>
    Math.ceil(length * PRICE.centsPerSecond) +
    Math.max(0, images - PRICE.freeImages) * PRICE.centsPerImage,
};
const LABEL = MINIMAX_H3.label;

const STYLES: Record<StyleType, string> = {
  anime: '二维动画，清晰线稿，不要三维渲染和真人质感',
  realistic: '真人实拍感，自然光线和自然肤质，人物全部是虚构的',
};

/** 幅度和速度统一写成小而慢，要更快、更大时写在动作里。 */
const CAMERA_PHRASES: Record<CameraMove, string> = {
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

/**
 * 把生成段翻译成 MiniMax H3 的请求。提示词用官方手册的三段式，全部由程序拼出，拼好后逐项检查。
 * problems 不为空时不能提交。
 */
function prepareMinimaxH3(segment: SegmentSnapshot): PreparedVideo {
  const timeline = scheduleLines(segment.shots);
  const { images, omitted } = chooseImages(segment);
  const hasLines = segment.shots.some((shot) => shot.lines.length > 0);
  const materials: RequestMaterial[] = [
    ...images.map(({ mediaId, label }) => ({ kind: 'image' as const, mediaId, label })),
    ...(hasLines ? [{ kind: 'audio' as const, label: '按时间排好的整段配音' }] : []),
  ];
  const prompt = writePrompt(segment, timeline, images, hasLines);
  const totalMs = timeline.at(-1)?.endMs ?? 0;
  const request = {
    durationSeconds: totalMs / 1000,
    prompt,
    materials,
  };
  return {
    request,
    problems: [
      ...checkLimits(segment, request),
      ...checkSpeakers(segment),
      ...checkSpeech(segment),
      ...checkLinesFit(timeline),
      ...checkPrompt(segment, request),
    ],
    notes:
      omitted.length > 0
        ? [`参考图最多 ${CAPABILITIES.maxImages} 张，这次没有带：${omitted.join('、')}`]
        : [],
  };
}

// ---- 参考图 ----

interface ChosenImage {
  mediaId: string;
  label: string;
  purpose: ImagePurpose;
  /** null 表示地点。 */
  characterId: string | null;
}

/**
 * 最重要的先选：地点全景、每人正面、每人脸部特写、每人侧面。地点的其他角度只在不另外收费时带上。
 * 选好后按人物和地点排列，同一个人的图连在一起。
 */
function chooseImages(segment: SegmentSnapshot): { images: ChosenImage[]; omitted: string[] } {
  const of = (
    source: ApprovedSnapshot,
    purpose: ImagePurpose,
    characterId: string | null,
    owner: string,
  ): ChosenImage[] =>
    source.images
      .filter((image) => image.purpose === purpose)
      .map((image) => ({
        mediaId: image.id,
        purpose,
        characterId,
        label: `${owner} ${IMAGE_PURPOSE_LABELS[purpose]}`,
      }));
  const people = segment.characters.flatMap(({ characterId, name, look }) =>
    look ? [{ characterId, look, owner: `${name}·${look.name}` }] : [],
  );
  const ofPeople = (purpose: ImagePurpose) =>
    people.flatMap(({ look, characterId, owner }) => of(look, purpose, characterId, owner));
  const { location } = segment;
  const wanted = [
    ...of(location, 'wide', null, location.name),
    ...ofPeople('front'),
    ...ofPeople('face'),
    ...ofPeople('side'),
  ];
  const chosen = wanted.slice(0, CAPABILITIES.maxImages);
  const extra = of(location, 'other', null, location.name).slice(
    0,
    Math.max(0, PRICE.freeImages - chosen.length),
  );
  chosen.push(...extra);
  return {
    images: [...people.map(({ characterId }) => characterId), null].flatMap((owner) =>
      chosen.filter((image) => image.characterId === owner),
    ),
    omitted: wanted.slice(CAPABILITIES.maxImages).map((image) => image.label),
  };
}

// ---- 提示词 ----

function writePrompt(
  segment: SegmentSnapshot,
  timeline: ScheduledShot[],
  images: ChosenImage[],
  hasLines: boolean,
): string {
  const identities = new Map(
    segment.characters.map(({ characterId }, index) => [characterId, `人物${index + 1}`]),
  );
  const identify = (characterId: string) => identities.get(characterId) ?? '身份不明的人';
  const byName = new Map(
    segment.characters.flatMap(({ names, characterId }) =>
      names.map((name) => [name, identify(characterId)] as const),
    ),
  );
  // 长的名字在前，避免把“阿栀娘”认成“阿栀”。一次换完，换上去的字不会再被换。
  const names = new RegExp(
    [...byName.keys()]
      .sort((a, b) => b.length - a.length)
      .map((name) => RegExp.escape(name))
      .join('|') || '(?!)',
    'g',
  );
  /** 用户填写的文字：换掉角色名，合成一行，补上句号。空的返回空字符串。 */
  const say = (text: string) => {
    const result = text
      .replace(/\s+/g, ' ')
      .trim()
      .replace(names, (name) => byName.get(name) ?? name);
    return result && !/[。！？…!?]$/.test(result) ? `${result}。` : result;
  };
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
  const place = `${refs(null)}是场景参考，锁定空间结构和陈设，不要图中的人。${say(segment.location.name)}${say(segment.location.description)}`;
  const order = timeline
    .flatMap(({ lines }) => lines)
    .map((line) => `${identify(line.characterId)}说“${line.text}”`)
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
      describeShot(scheduled, index, { say, identify, segment }),
    ),
    '',
    `${hasLines ? '' : '没有对白，没有人开口说话。只有画面里动作和环境发出的声音。'}画面中不要出现任何字幕、文字或水印，不要出现没有说明的人。`,
    '非叙事性音乐：N/A。不要额外添加背景音乐。',
  ].join('\n');
}

const PROCESS_HEADING = '【画面过程说明】';

function describeShot(
  { shot, startMs, endMs, lines }: ScheduledShot,
  index: number,
  {
    say,
    identify,
    segment,
  }: {
    say: (text: string) => string;
    identify: (characterId: string) => string;
    segment: SegmentSnapshot;
  },
): string[] {
  const detail = (field: 'cameraPosition' | 'lens' | 'composition' | 'eyeline' | 'focus') =>
    shot[field] && `${SHOT_TEXT_LABELS[field]}：${say(shot[field])}`;
  const cast = segment.characters.filter(({ characterId }) => shot.cast.includes(characterId));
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
    detail('eyeline'),
    detail('focus'),
    shot.cameraMove && `${CAMERA_PHRASES[shot.cameraMove]}。`,
  ];
  return [
    `${seconds(startMs)}–${seconds(endMs)} 秒：${picture.filter(Boolean).join('')}`,
    ...lines.map((line) => describeLine(line, shot.cast, { say, identify })),
  ];
}

function describeLine(
  line: ScheduledLine,
  cast: string[],
  { say, identify }: { say: (text: string) => string; identify: (characterId: string) => string },
): string {
  const who = identify(line.characterId);
  const tone = line.tone ? `语气：${say(line.tone)}` : '';
  const when = `${seconds(line.startMs)} 秒到 ${seconds(line.endMs)} 秒`;
  if (line.offscreen) {
    const closed = cast.length > 0 ? '画面里的人都闭着嘴，不对口型。' : '';
    return `${when}，${who}的画外音：“${line.text}”${tone}${closed}`;
  }
  const others = cast.length > 1 ? '其他人闭着嘴听。' : '';
  return `${when}，${who}开口说：“${line.text}”${tone}口型跟随 @音频1，嘴部没有遮挡。${others}`;
}

// ---- 提交前的检查 ----

function checkLimits(segment: SegmentSnapshot, request: VideoRequest): string[] {
  const { minSeconds, maxSeconds, maxPromptLength, image } = CAPABILITIES;
  const problems: string[] = [];
  const { durationSeconds, prompt, materials } = request;
  if (!Number.isInteger(durationSeconds)) {
    problems.push(`${LABEL} 只能生成整数秒，现在是 ${durationSeconds} 秒`);
  }
  if (durationSeconds < minSeconds || durationSeconds > maxSeconds) {
    problems.push(
      `${LABEL} 每次只能生成 ${minSeconds} 到 ${maxSeconds} 秒，现在是 ${durationSeconds} 秒`,
    );
  }
  if (prompt.length > maxPromptLength) {
    problems.push(
      `提示词有 ${prompt.length} 个字符，${LABEL} 最多 ${maxPromptLength} 个。请缩短描述`,
    );
  }
  // 整段配音和视频等长。
  const roles = materials.map(({ kind }) =>
    kind === 'image'
      ? ({ role: 'reference_image' } as const)
      : ({ role: 'reference_audio', seconds: durationSeconds } as const),
  );
  problems.push(...checkMaterials(LABEL, CAPABILITIES, roles));

  const used = new Set(materials.map((material) => material.kind === 'image' && material.mediaId));
  const people = segment.characters.flatMap(({ name, look }) => (look ? [{ name, look }] : []));
  // 每个出场的人至少要有正面图，否则模型不知道这个人长什么样。
  for (const { name, look } of people) {
    if (!look.images.some(({ id }) => used.has(id))) {
      problems.push(`参考图放不下全部人物，${name}没有图。请减少同场的角色`);
    }
  }
  for (const source of [segment.location, ...people.map(({ look }) => look)]) {
    for (const { id, purpose, width, height } of source.images) {
      if (!used.has(id)) continue;
      const tooSmall = Math.min(width, height) < image.minSide;
      const tooNarrow = Math.max(width, height) / Math.min(width, height) > image.maxRatio;
      if (!tooSmall && !tooNarrow) continue;
      const rule = tooSmall
        ? `宽和高都至少要 ${image.minSide} 像素`
        : `长边不能超过短边的 ${image.maxRatio} 倍`;
      problems.push(
        `“${source.name}”的${IMAGE_PURPOSE_LABELS[purpose]}图是 ${width}×${height}，${LABEL} 要求${rule}。请换图后重新定稿`,
      );
    }
  }
  return problems;
}

function checkSpeakers({ shots, characters }: SegmentSnapshot): string[] {
  return shots.flatMap(({ number, lines, cast }) =>
    lines
      .filter((line) => !line.offscreen && !cast.includes(line.characterId))
      .map((line) => {
        const name = characters.find((one) => one.characterId === line.characterId)?.name;
        return `镜头 ${number} 里，${name}有台词但没有出场。请加进出场角色，或把台词改成画外音`;
      }),
  );
}

function checkSpeech({ shots }: SegmentSnapshot): string[] {
  return shots.flatMap(({ number, lines }) => {
    const missing = lines.filter((line) => line.speech === null).length;
    return missing > 0 ? [`镜头 ${number} 有 ${missing} 句台词还没有配音`] : [];
  });
}

function checkLinesFit(timeline: ScheduledShot[]): string[] {
  return timeline
    .filter(({ neededMs, shot }) => neededMs > shot.durationMs)
    .map(
      ({ neededMs, shot }) =>
        `镜头 ${shot.number} 的台词要 ${seconds(neededMs)} 秒才说得完，镜头只有 ${seconds(shot.durationMs)} 秒。请加长镜头或减少台词`,
    );
}

/** 只看拼好的文字，不看它是怎么拼的，所以拼接出错也能查出来。 */
export function checkPrompt(segment: SegmentSnapshot, request: VideoRequest): string[] {
  const problems: string[] = [];
  const { prompt, materials, durationSeconds } = request;
  const process = prompt.slice(prompt.indexOf(PROCESS_HEADING));

  let from = 0;
  for (const line of segment.shots.flatMap((shot) => shot.lines)) {
    const quoted = `“${line.text}”`;
    const at = process.indexOf(quoted, from);
    if (at === -1) problems.push(`提示词里缺少这句台词，或者先后不对：${line.text}`);
    else from = at + quoted.length;
  }

  const spans = [...process.matchAll(/^([\d.]+)–([\d.]+) 秒：/gm)].map((match) => ({
    start: Number(match[1]),
    end: Number(match[2]),
  }));
  const continuous = spans.every(({ start }, index) => start === (spans[index - 1]?.end ?? 0));
  if (spans.length !== segment.shots.length || !continuous) {
    problems.push('提示词里各镜头的时间没有首尾相接');
  }
  if (spans.at(-1)?.end !== durationSeconds) {
    problems.push(`提示词里的总时长和请求的 ${durationSeconds} 秒不一致`);
  }

  let withoutLines = prompt;
  for (const line of segment.shots.flatMap((shot) => shot.lines)) {
    withoutLines = withoutLines.replaceAll(`“${line.text}”`, '');
  }
  for (const [kind, label] of [
    ['image', '图片'],
    ['audio', '音频'],
  ] as const) {
    const count = materials.filter((material) => material.kind === kind).length;
    const mentioned = new Set(
      [...withoutLines.matchAll(new RegExp(`@${label}(\\d+)`, 'g'))].map((match) =>
        Number(match[1]),
      ),
    );
    const expected = Array.from({ length: count }, (_, index) => index + 1);
    if (mentioned.size !== count || !expected.every((number) => mentioned.has(number))) {
      problems.push(`提示词里的${label}编号和实际发送的对不上`);
    }
  }

  const leaked = segment.allNames.filter((name) => withoutLines.includes(name));
  if (leaked.length > 0) {
    problems.push(
      `画面描述里提到了没有出场的角色：${leaked.join('、')}。请加进出场角色，或改写这段文字`,
    );
  }
  return problems;
}
