import type { CameraMove, ImagePurpose, ShotSize, StyleType } from '@green-fruit/shared';
import { identitiesOf } from './names.ts';
import type { ScheduledLine, ScheduledShot } from './schedule.ts';
import { type PromptContent, type PromptSpec, prepareVideo, say } from './segment-video.ts';
import type { VideoCapabilities, VideoModel } from './video.ts';

/** 数字的依据见 docs/research/minimax-h3-self-hosted.md。 */
const CAPABILITIES: VideoCapabilities = {
  minSeconds: 4,
  maxSeconds: 15,
  // 文档没有写最多多少。官方接口是 7000 个字符，用一样的。
  maxPromptLength: 7000,
  maxImages: 9,
  maxVideos: 0,
  maxVideoSeconds: 0,
  // 录音只用来锁住，不当参考音频。
  maxAudios: 0,
  minClipSeconds: 2,
  maxAudioSeconds: 0,
  maxFiles: 9,
  audioNeedsPicture: true,
  framesExcludeReferences: true,
  image: {
    minSide: 256,
    // 服务器照原来的大小用。成片只有 768P，素材又要经过隧道传过去，所以缩小一些。
    maxSide: 1536,
    maxRatio: 4,
    maxPixels: null,
    maxBytes: 4_000_000,
  },
};

export const FRAME_RATE = 24;
/** 只能做 17 的倍数加 5 帧，服务器往上取整：5 秒是 124 帧，6 秒是 158 帧，也就是 6.58 秒。多出来的成片里会裁掉。 */
export function outputSeconds(requested: number): number {
  const frames = Math.ceil(requested * FRAME_RATE);
  return (Math.ceil((frames - 5) / 17) * 17 + 5) / FRAME_RATE;
}

/** 录音写成 Base64 放在表单的一个文字字段里，服务器的表单一个字段最多收 1 MB，留一些余量。 */
const AUDIO_FIELD_MAX = 1_000_000;
/** 成片的声音就是 32 kHz，装得下就用它。每个采样 2 字节，Base64 之后大三分之一。 */
const SAMPLE_RATE = 32_000;
const LOW_SAMPLE_RATE = 24_000;
/** seconds 是连同补的静音一共多长。 */
const sampleRate = (seconds: number) =>
  seconds * SAMPLE_RATE * 2 * (4 / 3) < AUDIO_FIELD_MAX ? SAMPLE_RATE : LOW_SAMPLE_RATE;

/**
 * 同一个接口，机器上可能是两种权重里的一种，快慢和画质差很多，所以是两个能分开选的模型。候选上写着是哪一种，主人
 * 不会把草稿当成定稿。
 */
const h3 = (
  model: string,
  { label, waitNote }: { label: string; waitNote: string },
): Omit<VideoModel, 'simulated'> => ({
  model,
  label,
  protocol: 'self_hosted_h3',
  capabilities: CAPABILITIES,
  resolution: '768P',
  frameRate: FRAME_RATE,
  upscale: null,
  canCancel: true,
  submitsPerMinute: null,
  consoleUrl: null,
  free: true,
  picksSeed: true,
  outputSeconds,
  // 帧数往上取整，成片最多长 0.67 秒。文档说录音不够长的由服务器补静音，真的试出来那一小段是杂音，所以自己补够。
  lockedSound: { tailMs: 700, sampleRate },
  withoutVoice: 'silent',
  readsEnglish: true,
  prepare: (segment, options) => prepareVideo(SELF_HOSTED_H3_PROMPT, segment, options),
  modes: [
    {
      mode: 'realtime',
      priceNote: 'studio 不另外计费，机器的费用按你自己的开机时间算',
      waitNote,
      whereToFindId: '',
      cents: () => 0,
    },
  ],
});
export const SELF_HOSTED_FASTH3 = h3('self-hosted-fasth3', {
  label: '自部署 H3（草稿）',
  waitNote: '用 FastH3，只走 8 步，适合出草稿，5 秒的一两分钟；一次只做一条，多的排队',
});
export const SELF_HOSTED_H3 = h3('self-hosted-h3', {
  label: '自部署 H3（定稿）',
  waitNote: '用原版 H3，走 50 步，适合出定稿，5 秒的要七八分钟；一次只做一条，多的排队',
});

// ---- 提示词 ----
// 照官方的六段格式写，说明和台词以外的话用英文。主人写的画面、外貌和语气直接用中文，不翻译，理由见调研。
// 整段没有台词、又写了英文的拍摄说明时（isHeard），不锁静音，提示词里一个中文字也不能有，不然会被念出来。

const PROCESS_HEADING = 'detailed_description:';

const STYLES: Record<StyleType, string> = {
  anime: 'animation, never photorealistic live action',
  realistic: 'photorealistic live action with natural light and skin; every person is fictional',
};
const SIZES: Record<ShotSize, string> = {
  extreme_wide: 'An extreme wide shot',
  wide: 'A full shot',
  medium: 'A medium shot',
  medium_close: 'A medium close-up',
  close: 'A close-up',
  extreme_close: 'An extreme close-up',
};
/** 幅度和速度统一写成小而慢，要更快、更大时写在动作里。 */
const CAMERA: Record<CameraMove, string> = {
  static: 'The camera is locked off and the framing does not change',
  push_in: 'The camera slowly pushes in a little',
  pull_out: 'The camera slowly pulls back a little',
  zoom_in: 'The camera stays in place and the lens slowly zooms in',
  zoom_out: 'The camera stays in place and the lens slowly zooms out',
  pan_left: 'The camera slowly pans left from a fixed position',
  pan_right: 'The camera slowly pans right from a fixed position',
  tilt_up: 'The camera slowly tilts up from a fixed position',
  tilt_down: 'The camera slowly tilts down from a fixed position',
  truck_left: 'The camera slowly trucks left',
  truck_right: 'The camera slowly trucks right',
  pedestal_up: 'The camera slowly rises straight up',
  pedestal_down: 'The camera slowly lowers straight down',
  tracking: 'The camera follows the subject at a constant distance',
  arc_left: 'The camera slowly arcs left around the subject, who does not turn',
  arc_right: 'The camera slowly arcs right around the subject, who does not turn',
  handheld: 'The camera is handheld with a slight sway',
};
const PURPOSES: Record<ImagePurpose, string> = {
  front: 'full-body front view',
  side: 'full-body side view',
  face: 'face close-up',
  wide: 'wide view',
  other: 'another angle',
};

function writePrompt({ segment, timeline, images, hasLines, isHeard }: PromptContent): string {
  const people = segment.characters.filter(({ look }) => look !== null);
  const isSeen = (id: string) => people.some(({ characterId }) => characterId === id);
  const subjects = new Map(
    people.map(({ characterId }, at) => [characterId, `<Subject ${at + 1}>`]),
  );
  const place = `<Subject ${people.length + 1}>`;
  const voices = segment.characters.filter(({ look }) => look === null);
  const labelOf = (id: string) =>
    subjects.get(id) ??
    `the unseen speaker ${voices.findIndex(({ characterId }) => characterId === id) + 1}`;
  // 前面已经把名字换成“人物1”，这里再换成官方的写法，说的才是同一个人。
  const labels = new Map(
    [...identitiesOf(segment)].map(([id, identity]) => [identity, labelOf(id)]),
  );
  const labeled = (text: string) =>
    text.replace(/人物\d+/g, (identity) => labels.get(identity) ?? identity);
  const own = (text: string) => say(labeled(text));
  /** 主人用中文写的。要拍出声音时不写进去。 */
  const chinese = (text: string) => (isHeard ? '' : own(text));

  const pictures = (owner: string | null) =>
    images
      .map((image, index) => ({ ...image, mark: `<Picture ${index + 1}>` }))
      .filter((image) => image.characterId === owner)
      .map(({ mark, purpose }) => `${mark} (${PURPOSES[purpose]})`)
      .join(', ');
  // 说话的先后决定编号。
  const speakers = new Map<string, string>();
  for (const { characterId } of timeline.flatMap(({ lines }) => lines)) {
    if (!speakers.has(characterId)) speakers.set(characterId, `(S${speakers.size + 1})`);
  }

  const definitions = [
    ...people.map(({ characterId, look }) =>
      [
        `${labelOf(characterId)} is one person shown in ${pictures(characterId)}. Follow the face, hairstyle, outfit and body proportions; ignore the pose, background and framing of the pictures.`,
        chinese(look?.appearance ?? ''),
        chinese(look?.description ?? ''),
      ]
        .filter(Boolean)
        .join(' '),
    ),
    ...voices.map(({ characterId }) => `${labelOf(characterId)} is only heard and never appears.`),
    `${place} is the location shown in ${pictures(null)}. Follow its layout, furnishings and materials; ignore any people in the pictures. ${chinese(segment.location.description)}`.trim(),
  ];
  const shotsOf = (id: string) =>
    timeline
      .flatMap(({ shot }, index) => (shot.cast.includes(id) ? `[Shot ${index + 1}]` : []))
      .join(', ');
  const retention = [
    ...people.map(({ characterId }) => {
      const shown = shotsOf(characterId);
      const where = shown ? `appears in ${shown}` : 'only heard';
      return `${labelOf(characterId)} (${where}): fully_preserved - the same face, hairstyle, outfit and body proportions throughout, including after turns, occlusion and cuts.`;
    }),
    `${place} (appears in ${timeline.map((_, index) => `[Shot ${index + 1}]`).join(', ')}): fully_preserved - the same layout, furnishings and materials throughout.`,
  ];

  const total = secondsOf(timeline.at(-1)?.endMs ?? 0);
  const count = timeline.length;
  const orientation = segment.aspectRatio === '9:16' ? 'vertical' : 'horizontal';
  const summary = `[reference generation] A ${orientation} ${segment.aspectRatio} video of ${people.length > 0 ? people.map(({ characterId }) => labelOf(characterId)).join(', ') : 'an empty scene'} in ${place}, ${count === 1 ? 'one continuous take without cuts' : `${count} shots with no other cuts`}.`;
  const opening = [
    `The target video is ${STYLES[segment.style.type]}.`,
    ...(isHeard
      ? ['Match the rendering style, colors and textures of the pictures.']
      : [
          own(segment.style.description),
          segment.time && `Time and light: ${own(segment.time)}`,
          segment.blocking && `Positions in the first frame: ${own(segment.blocking)}`,
        ]),
    `The video runs for exactly ${total} seconds.`,
    !isHeard &&
      'Chinese text outside <d> is stage direction: follow it, never speak it and never show it.',
    'No subtitles, captions, on-screen text or watermarks, and no people who are not described.',
  ];

  const describeLine = (line: ScheduledLine, peopleInFrame: number) => {
    const who = `${labelOf(line.characterId)} ${speakers.get(line.characterId)}`;
    const when = `From ${clock(line.startMs)} to ${clock(line.endMs)},`;
    const tone = line.tone ? ` (delivery: ${own(line.tone).replace(/。$/, '')})` : '';
    if (line.offscreen) {
      const how = isSeen(line.characterId)
        ? 'is heard as an off-screen voice-over'
        : 'is heard off-screen';
      const closed = peopleInFrame > 0 ? ' Everyone in frame keeps their mouth closed.' : '';
      return `${when} ${who} ${how}${tone}, ${speak(line.text)}${closed}`;
    }
    const others = peopleInFrame > 1 ? ' The others listen with their mouths closed.' : '';
    return `${when} ${who} says${tone}, ${speak(line.text)} The mouth is unobstructed and matches every word.${others}`;
  };
  const describeShot = ({ shot, startMs, lines }: ScheduledShot, index: number) => {
    const cast = people.filter(({ characterId }) => shot.cast.includes(characterId));
    const size = shot.size ? SIZES[shot.size] : 'A shot';
    const shown =
      cast.length > 0
        ? `${cast.map(({ characterId }) => labelOf(characterId)).join(' and ')} in ${place}`
        : `${place} with no people in frame`;
    const detail = (name: string, text: string) => text && `${name}: ${own(text)}`;
    // 英文里的秒数从这个镜头开头算起，和写中文的动作一样。
    const english = (text: string, at: number) =>
      `${at > 0 && /\d/.test(text.replace(/人物\d+/g, '')) ? '(Seconds below count from the start of this shot.) ' : ''}${end(labeled(text))}`;
    return [
      index === 0
        ? `[Shot 1] ${size} shows ${shown}.`
        : `[Shot ${index + 1}] At ${clock(startMs)}, the shot cuts to ${size.charAt(0).toLowerCase()}${size.slice(1)} of ${shown}.`,
      ...(shot.english
        ? [english(shot.english.text, index)]
        : [
            detail('Action', shot.action),
            detail('Camera position', shot.cameraPosition),
            detail('Lens', shot.lens),
            detail('Composition', shot.composition),
            detail('Eyeline', shot.eyeline),
            detail('Focus', shot.focus),
          ]),
      shot.cameraMove && `${CAMERA[shot.cameraMove]}.`,
      ...lines.map((line) => describeLine(line, cast.length)),
    ]
      .filter(Boolean)
      .join(' ');
  };

  return [
    'subject_definitions:',
    ...definitions,
    '',
    'summary:',
    summary,
    '',
    'retention_analysis:',
    ...retention,
    '',
    PROCESS_HEADING,
    opening.filter(Boolean).join(' '),
    ...timeline.map(describeShot),
    '',
    'overall_soundscape:',
    isHeard
      ? soundOf(timeline.map(({ shot }) => labeled(shot.english?.sound ?? '')))
      : hasLines
        ? 'Quiet ambience of the location and the physical sounds of the actions, always well below the dialogue. No speech other than the lines above.'
        : 'Quiet ambience of the location and the physical sounds of the actions. No one speaks and there is no narration.',
    '',
    'non_diegetic_music:',
    isHeard ? 'None.' : 'N/A',
  ].join('\n');
}

/** 补上英文的句号。 */
const end = (text: string) => (/[.!?]["”)]?$/.test(text) ? text : `${text}.`);
const soundOf = (sounds: readonly string[]) =>
  [
    'Clear, detailed sounds synchronized with the picture:',
    ...sounds.map((sound, index) =>
      sounds.length === 1 ? end(sound) : `[Shot ${index + 1}] ${end(sound)}`,
    ),
    'No speech, no voices, no singing and no narration.',
  ].join(' ');

const secondsOf = (ms: number) => String(ms / 1000);
/** 官方的时间写法，例如 00:03.500。 */
const clock = (ms: number) =>
  `${String(Math.floor(ms / 60_000)).padStart(2, '0')}:${((ms % 60_000) / 1000).toFixed(3).padStart(6, '0')}`;

/** 台词是哪种语言，写法是官方的。分不清时按中文。 */
const LANGUAGES: [RegExp, string][] = [
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, 'Japanese'],
  [/\p{Script=Hangul}/u, 'Korean'],
  [/\p{Script=Han}/u, 'Chinese'],
  [/\p{Script=Latin}/u, 'English'],
];
/**
 * 官方的台词写法。一个字也不改，只把标点理成念得出来的几种：省略号、破折号变成停顿，波浪号、表情和括住台词用的
 * 尖括号去掉。
 */
export function speak(text: string): string {
  const language = LANGUAGES.find(([script]) => script.test(text))?.[1] ?? 'Chinese';
  const comma = language === 'English' ? ', ' : '，';
  const plain = text
    .replace(/[~～<>*#_|^]|\p{Extended_Pictographic}|\u{FE0F}/gu, '')
    .replace(/\s*(?:…+|\.{2,}|。{2,}|—+|–|-{2,})\s*/g, comma)
    .replace(/([！？!?])[！？!?]+/g, '$1')
    .replace(/[，,\s]*([，,。！？!?.])/g, '$1')
    .replace(/^[，,\s]+|[，,\s]+$/g, '');
  const end = language === 'English' ? '.' : '。';
  return `<d>[${language}] ${plain}${/[。！？.!?]["'”’」』）)]*$/.test(plain) ? '' : end}</d>`;
}

/** 官方的写法只在切镜时写时间，没有结束时间：到下一个镜头开始，最后一个到全长。 */
function readShotTimes(process: string) {
  const total = Number(/runs for exactly ([\d.]+) seconds/.exec(process)?.[1]);
  const starts = [...process.matchAll(/^\[Shot (\d+)\](?: At (\d+):([\d.]+),)?/gm)].map((match) =>
    match[2] === undefined
      ? match[1] === '1'
        ? 0
        : Number.NaN
      : Number(match[2]) * 60 + Number(match[3]),
  );
  return starts.map((start, index) => ({ start, end: starts[index + 1] ?? total }));
}

export const SELF_HOSTED_H3_PROMPT: PromptSpec = {
  label: '自部署 H3',
  capabilities: CAPABILITIES,
  // 都不收费，有空位就带上地点的其他角度。
  freeImages: CAPABILITIES.maxImages,
  marks: { image: '<Picture ', audio: '<Audio ', end: '>' },
  speech: 'locked',
  // 真的试过：提示词写明不要念，没有台词的镜头仍然把人物的外貌念了出来。
  locksSilence: true,
  readsEnglish: true,
  processHeading: PROCESS_HEADING,
  shotTime: readShotTimes,
  write: writePrompt,
  quote: speak,
};
