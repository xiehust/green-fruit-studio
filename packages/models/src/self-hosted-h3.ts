import {
  type CameraMove,
  FIRST_FRAME_MODEL,
  type ImagePurpose,
  type ShotSize,
  type StyleType,
} from '@green-fruit/shared';
import { identitiesOf } from './names.ts';
import { viewsInEnglish } from './previz-words.ts';
import type { ScheduledLine, ScheduledShot } from './schedule.ts';
import {
  beatsIn,
  type OpeningContent,
  type PromptContent,
  type PromptSpec,
  prepareVideo,
  say,
} from './segment-video.ts';
import type { SoundSpec } from './sound.ts';
import type { VideoCapabilities, VideoModel } from './video.ts';

/** 数字的依据见 docs/research/minimax-h3-self-hosted.md。 */
const CAPABILITIES: VideoCapabilities = {
  minSeconds: 4,
  maxSeconds: 15,
  // 文档没有写最多多少。官方接口是 7000 个字符，用一样的。
  maxPromptLength: 7000,
  maxImages: 9,
  maxVideos: 3,
  maxVideoSeconds: 15,
  // 录音只用来锁住，不当参考音频。
  maxAudios: 0,
  minClipSeconds: 2,
  maxAudioSeconds: 0,
  maxFiles: 12,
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

/** 请求这么多秒，做出来有几帧、多少秒。 */
export function filmedFrames(requested: number): { frames: number; seconds: number } {
  const seconds = outputSeconds(requested);
  return { frames: Math.round(seconds * FRAME_RATE), seconds };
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
  {
    waitNote,
    ...own
  }: { waitNote: string } & Pick<VideoModel, 'label' | 'opensFrom' | 'whyNoOpenings'>,
): Omit<VideoModel, 'simulated'> => ({
  model,
  ...own,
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
  whyNoOpenings: '只走 8 步，锁住第一帧还没有试过',
  waitNote: '用 FastH3，只走 8 步，适合出草稿，5 秒的一两分钟；一次只做一条，多的排队',
});

// ---- 提示词 ----
// 照官方的六段格式写，说明和台词以外的话用英文。主人写的画面、外貌和语气直接用中文，不翻译，理由见调研。
// 整段没有台词、又写了英文的拍摄说明时（isHeard），不锁静音，提示词里一个中文字也不能有，不然会被念出来。

const PROCESS_HEADING = 'detailed_description:';

const STYLES: Record<StyleType, string> = {
  anime: 'animation, never photorealistic live action',
  anime_3d:
    'a 3D animated feature film with fully modelled characters, tactile materials and cinematic lighting, never flat hand-drawn animation and never photorealistic live action',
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
/** 只写怎样动，不写快慢和幅度，由动作里写的决定。写了英文的镜头不加这一句，见 describeShot。 */
const CAMERA: Record<CameraMove, string> = {
  static: 'The camera holds its position',
  push_in: 'The camera pushes in',
  pull_out: 'The camera pulls back',
  zoom_in: 'The camera stays in place and the lens zooms in',
  zoom_out: 'The camera stays in place and the lens zooms out',
  pan_left: 'The camera pans left from a fixed position',
  pan_right: 'The camera pans right from a fixed position',
  tilt_up: 'The camera tilts up from a fixed position',
  tilt_down: 'The camera tilts down from a fixed position',
  truck_left: 'The camera trucks left',
  truck_right: 'The camera trucks right',
  pedestal_up: 'The camera rises straight up',
  pedestal_down: 'The camera lowers straight down',
  tracking: 'The camera follows the subject at a constant distance',
  arc_left: 'The camera arcs left around the subject, who does not turn',
  arc_right: 'The camera arcs right around the subject, who does not turn',
  handheld: 'The camera is handheld',
};
const PURPOSES: Record<ImagePurpose, string> = {
  front: 'full-body front view',
  side: 'full-body side view',
  face: 'face close-up',
  wide: 'wide view',
  other: 'another angle',
};

/**
 * 白模只给动作、站位、时间和运镜。谁是哪个颜色的小人写清楚，灰色的样子和方块写明不要，不然会带进成片里。
 */
function describePreviz(
  previz: PromptContent['previz'],
  labelOf: (id: string) => string | undefined,
) {
  const ref = previz?.ref ?? null;
  const mannequin = (color: string) => `the ${color} mannequin in ${ref}`;
  /** 一个人演的是哪个小人。 */
  const roleOf = (characterId: string) => {
    const own = previz?.people.find((one) => one.characterId === characterId);
    return ref && own
      ? `The body motion, position and timing come from ${mannequin(own.color)}, which is only a stand-in for this person: wherever it moves, show ${labelOf(characterId)} with the real face, hair and clothes instead.`
      : '';
  };
  const extras = (previz?.people ?? []).filter(
    ({ characterId }) => !characterId || !labelOf(characterId),
  );
  /** 只说一遍不够：有的小人会原样留在成片里。 */
  const replaced = ref
    ? `From the very first frame every person is fully drawn as described above, with a face, hair and clothes. No mannequin, faceless dummy or plain ${(previz?.people ?? []).map(({ color }) => color).join(' or ') || 'colored'} figure ever appears.`
    : '';
  return {
    ref,
    roleOf,
    replaced,
    definitions: ref
      ? [
          `${ref} is an untextured 3D previsualization. It only provides camera movement, framing, timing, positions and body motion. Never copy its plain grey look, mannequins, blocks or lighting: every mannequin is replaced by the person it stands in for, and the grey blocks by the real scenery of the location.`,
          ...extras.map(
            ({ color }) =>
              `${mannequin(color)} is an unnamed extra who fits the location and the time of the story.`,
          ),
        ]
      : [],
    retention: ref
      ? [
          `${ref} (camera movement, body motion, timing): fully_preserved - follow the same camera path, staging and action timing.`,
        ]
      : [],
  };
}

/** 说话的先后决定编号。 */
function numberSpeakers(timeline: readonly ScheduledShot[]): Map<string, string> {
  const ids = new Set(timeline.flatMap(({ lines }) => lines.map(({ characterId }) => characterId)));
  return new Map([...ids].map((id, index) => [id, `(S${index + 1})`]));
}

/** 一句台词怎么写：几时说、谁说、什么语气，画外的写明画面里的人不开口。 */
function lineWriter({
  labelOf,
  speakers,
  leadId,
  isSpoken,
  isSeen,
  own,
}: {
  labelOf: (id: string) => string;
  speakers: ReadonlyMap<string, string>;
  /** 带着谁的标准音。 */
  leadId: string | undefined;
  isSpoken: boolean;
  isSeen: (id: string) => boolean;
  own: (text: string) => string;
}) {
  return (line: ScheduledLine, peopleInFrame: number) => {
    const who = `${labelOf(line.characterId)} ${speakers.get(line.characterId)}`;
    const when = `From ${clock(line.startMs)} to ${clock(line.endMs)},`;
    const delivery = isSpoken ? line.tone.trim().replace(/[.,;\s]+$/, '') : own(line.tone);
    const tone = delivery ? ` (delivery: ${delivery.replace(/。$/, '')})` : '';
    const voice = !isSpoken
      ? ''
      : line.characterId === leadId
        ? ', using the voice timbre of <Audio 1>'
        : ', in a clearly different voice of their own';
    if (line.offscreen) {
      const how = isSeen(line.characterId)
        ? 'is heard as an off-screen voice-over'
        : 'is heard off-screen';
      const closed = peopleInFrame > 0 ? ' Everyone in frame keeps their mouth closed.' : '';
      return `${when} ${who} ${how}${tone}${voice}, ${speak(line.text)}${closed}`;
    }
    const others = peopleInFrame > 1 ? ' The others listen with their mouths closed.' : '';
    return `${when} ${who} says${tone}${voice}, ${speak(line.text)} The mouth is unobstructed and matches every word.${others}`;
  };
}

function writePrompt({
  segment,
  timeline,
  images,
  previz,
  hasLines,
  isHeard,
  isSpoken,
}: PromptContent): string {
  /** 声音不锁，写进来的中文都会被念出来：除了台词全用英文。 */
  const isOpen = isHeard || isSpoken;
  const leadId = segment.voice?.characterId;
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
  const chinese = (text: string) => (isOpen ? '' : own(text));

  const pictures = (owner: string | null) =>
    images
      .map((image, index) => ({ ...image, mark: `<Picture ${index + 1}>` }))
      .filter((image) => image.characterId === owner)
      .map(({ mark, purpose }) => `${mark} (${PURPOSES[purpose]})`)
      .join(', ');
  const speakers = numberSpeakers(timeline);

  const { ref, roleOf, replaced, ...staging } = describePreviz(previz, (id) => subjects.get(id));
  const definitions = [
    ...people.map(({ characterId, look }) =>
      [
        `${labelOf(characterId)} is one person shown in ${pictures(characterId)}. Follow the face, hairstyle, outfit and body proportions; ignore the pose, background and framing of the pictures.`,
        chinese(look?.appearance ?? ''),
        chinese(look?.description ?? ''),
        roleOf(characterId),
      ]
        .filter(Boolean)
        .join(' '),
    ),
    ...voices.map(({ characterId }) => `${labelOf(characterId)} is only heard and never appears.`),
    `${place} is the location shown in ${pictures(null)}. Follow its layout, furnishings and materials; ignore any people in the pictures. ${chinese(segment.location.description)}`.trim(),
    ...staging.definitions,
    ...(isSpoken && leadId
      ? [
          `<Audio 1> is the voice-timbre reference for ${labelOf(leadId)} ${speakers.get(leadId)}, containing a spoken vocal layer.`,
        ]
      : []),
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
    ...staging.retention,
    ...(isSpoken
      ? [
          '<Audio 1>: reference - the speaker keeps exactly the vocal timbre and pitch range of <Audio 1> without copying its words.',
        ]
      : []),
  ];

  const total = secondsOf(timeline.at(-1)?.endMs ?? 0);
  const count = timeline.length;
  const orientation = segment.aspectRatio === '9:16' ? 'vertical' : 'horizontal';
  const summary = `[reference generation${isSpoken ? ' + audio reference' : ''}] A ${orientation} ${segment.aspectRatio} video of ${people.length > 0 ? people.map(({ characterId }) => labelOf(characterId)).join(', ') : 'an empty scene'} in ${place}, ${count === 1 ? 'one continuous take without cuts' : `${count} shots with no other cuts`}${ref ? `, following the choreography and camera of ${ref}` : ''}.${isSpoken && leadId ? ` <Audio 1> is the voice-timbre reference for ${labelOf(leadId)}.` : ''}`;
  const opening = [
    `The target video is ${STYLES[segment.style.type]}.`,
    isSpoken && 'The soundtrack is natural production sound recorded on location.',
    ...(isOpen
      ? ['Match the rendering style, colors and textures of the pictures.']
      : [
          own(segment.style.description),
          segment.time && `Time and light: ${own(segment.time)}`,
          !ref && segment.blocking && `Positions in the first frame: ${own(segment.blocking)}`,
        ]),
    replaced,
    `The video runs for exactly ${total} seconds.`,
    !isOpen &&
      'Chinese text outside <d> is stage direction: follow it, never speak it and never show it.',
    'No subtitles, captions, on-screen text or watermarks, and no people who are not described.',
  ];

  const describeLine = lineWriter({ labelOf, speakers, leadId, isSpoken, isSeen, own });
  const describeShot = ({ shot, startMs, endMs, lines }: ScheduledShot, index: number) => {
    const cast = people.filter(({ characterId }) => shot.cast.includes(characterId));
    const views = ref ? previz?.shots[index]?.views : undefined;
    const words = views && viewsInEnglish(views, previz?.shots[index - 1]?.views);
    const size = words
      ? capitalize(words.framing)
      : // 英文里常常写先特写、再拉开，前面再定一个景别就打架了。
        shot.size && !ref && !shot.english
        ? SIZES[shot.size]
        : 'A shot';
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
        : `[Shot ${index + 1}] At ${clock(startMs)}, the shot cuts to ${size.charAt(0).toLowerCase()}${size.slice(1)} of ${shown}.${words ? ` This is a hard cut to ${words.jump}, at the same moment ${ref} cuts.` : ''}`,
      // 白模的按秒动作是中文，写了英文的镜头由英文那一段代替；画面仍然照着白模。
      ...(shot.english
        ? [english(shot.english.text, index)]
        : [
            detail('Action', shot.action),
            ...beatsIn(previz, { startMs, endMs }).map(
              (beat) => `From ${clock(beat.startMs)} to ${clock(beat.endMs)}: ${own(beat.text)}`,
            ),
            ...(ref
              ? []
              : [
                  detail('Camera position', shot.cameraPosition),
                  detail('Lens', shot.lens),
                  detail('Composition', shot.composition),
                ]),
            detail('Eyeline', shot.eyeline),
            detail('Focus', shot.focus),
          ]),
      ...(ref
        ? [
            words && `${words.move}.`,
            `The camera path, framing and lens match ${ref} at the same moment.`,
          ]
        : // 机位和快慢以英文为准。
          [!shot.english && shot.cameraMove && `${CAMERA[shot.cameraMove]}.`]),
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
      : isSpoken
        ? spokenSoundOf(timeline.map(({ shot }) => labeled(shot.english?.sound ?? '')))
        : hasLines
          ? 'Quiet ambience of the location and the physical sounds of the actions, always well below the dialogue. No speech other than the lines above.'
          : 'Quiet ambience of the location and the physical sounds of the actions. No one speaks and there is no narration.',
    '',
    'non_diegetic_music:',
    isHeard ? 'None.' : isSpoken ? 'None. No music, no score, no instruments.' : 'N/A',
  ].join('\n');
}

/** 这几种景别里，镜头一推就容易只剩下巴。更近的本来就只拍一部分。 */
const WHOLE_FACE: (ShotSize | null)[] = ['medium_close', 'close'];

/**
 * 从开场图开始拍，真的试过的写法，见 ADR 0035。人只说是图里从左边数第几个，长什么样都看图。画面里没有写到的都要写明不变，
 * 不然会跟着一起变，例如只让一盏灯灭，别的也灭了。
 */
function writeFromOpening({ segment, timeline, opening, isSpoken }: OpeningContent): string {
  const [scheduled] = timeline;
  if (!scheduled) throw new Error('没有镜头');
  const { shot, lines } = scheduled;
  const cast = segment.characters.map(({ characterId }) => characterId);
  // 图里的人先编号，写了出场、图里没有的排在后面，只有声音的不编。
  const seen = [...opening.people, ...shot.cast.filter((id) => !opening.people.includes(id))];
  const labelOf = (id: string) => {
    const at = seen.indexOf(id);
    if (at >= 0) return `<Subject ${at + 2}>`;
    const unseen = cast.filter((one) => !seen.includes(one));
    return `the unseen speaker ${unseen.indexOf(id) + 1}`;
  };
  const labels = new Map(
    [...identitiesOf(segment)].map(([id, identity]) => [identity, labelOf(id)]),
  );
  const labeled = (text: string) =>
    text.replace(/人物\d+/g, (identity) => labels.get(identity) ?? identity);
  const speakers = numberSpeakers(timeline);
  const leadId = segment.voice?.characterId;
  const isLed = isSpoken && leadId !== undefined;
  const heard = lines.flatMap(({ characterId }) => (seen.includes(characterId) ? [] : characterId));
  const describeLine = lineWriter({
    ...{ labelOf, speakers, leadId, isSpoken },
    ...{ isSeen: (id: string) => seen.includes(id), own: labeled },
  });
  const count = opening.people.length;
  // 图里另外多画了几个人。多的是谁只有图里看得出来。
  const total = Math.max(count, opening.peopleCount ?? 0);
  const others = total - count;
  const orientation = segment.aspectRatio === '9:16' ? 'vertical' : 'horizontal';
  const isJoined = seen.length > count;
  const present = seen.map(labelOf).join(', ');
  return [
    'subject_definitions:',
    `<Subject 1> is the place, the light and the staging shown in <Picture 1>, the exact first frame of the video${opening.plate ? '; <Picture 2> shows the same place empty' : ''}.`,
    ...seen.map((id, index) =>
      index < count && others > 0
        ? `${labelOf(id)} is one of the ${total} people in <Picture 1>.`
        : index < count
          ? `${labelOf(id)} is the ${count === 1 ? 'only person' : 'person'}${placeOf(index, count)} in <Picture 1>.`
          : `${labelOf(id)} is not in <Picture 1> and only enters later.`,
    ),
    ...(others > 0
      ? [
          `${count === 0 ? `There are ${total} people` : `${others === 1 ? 'One more person is' : `${others} more people are`}`} in <Picture 1>; they stay in the picture, exactly as they look there.`,
        ]
      : []),
    ...[...new Set(heard)].map((id) => `${labelOf(id)} is only heard and never appears.`),
    ...(isLed
      ? [
          `<Audio 1> is the voice-timbre reference for ${labelOf(leadId)} ${speakers.get(leadId)}, containing a spoken vocal layer.`,
        ]
      : []),
    '',
    'summary:',
    `[reference generation${isLed ? ' + audio reference' : ''}] A ${orientation} ${segment.aspectRatio} video that begins with <Picture 1> and continues it as one unbroken shot.`,
    '',
    'retention_analysis:',
    '<Subject 1> (appears in [Shot 1]): fully_preserved - the same place and everything in it throughout, except what is described as changing.',
    ...seen.map(
      (id) =>
        `${labelOf(id)} (appears in [Shot 1]): fully_preserved - the same face, hair, clothes and belongings throughout.`,
    ),
    ...(isLed
      ? [
          '<Audio 1>: reference - the speaker keeps exactly the vocal timbre and pitch range of <Audio 1> without copying its words.',
        ]
      : []),
    '',
    PROCESS_HEADING,
    [
      `The target video is ${STYLES[segment.style.type]}, with cinematic, natural motion.`,
      'The soundtrack is natural production sound recorded on location.',
      `The video runs for exactly ${secondsOf(scheduled.endMs)} seconds.`,
      'No subtitles, captions, on-screen text or watermarks.',
    ].join(' '),
    [
      '[Shot 1] The video starts exactly from <Picture 1>.',
      end(labeled(shot.english?.text ?? '')),
      // 图里有、出场里没有写的人也在画面里，一样要闭着嘴。
      ...lines.map((line) => describeLine(line, seen.length + others)),
      lines.length > 0 ? 'Nothing else is spoken.' : 'Nobody speaks.',
      seen.length + others === 0
        ? 'Nobody ever appears in the picture.'
        : isJoined
          ? `Nobody other than ${others > 0 ? 'the people of <Picture 1> and ' : ''}${present} ever appears.`
          : `${total === 1 ? 'Exactly one person is' : `Exactly ${total} people are`} in the picture and nobody else ever appears.`,
      'Everything not described as changing stays exactly as it is in <Picture 1> from the first to the last frame: the place, the light, every lamp, the weather, every object, and who is on the left and who is on the right.',
      // 英文是照着场的文字写的，可能写着地点平常的天气。
      opening.hasOwnPlate &&
        'The light, the sky, the weather and the colours are those of <Picture 1>, on the place and on the people alike. If the description above names another light or weather, follow <Picture 1>, unless the action itself changes it.',
      WHOLE_FACE.includes(shot.size) &&
        seen.length > 0 &&
        'The whole face always stays completely inside the frame.',
      'Realistic weight, natural motion blur, nobody stands frozen.',
    ]
      .filter(Boolean)
      .join(' '),
    '',
    'overall_soundscape:',
    isSpoken
      ? spokenSoundOf([labeled(shot.english?.sound ?? '')])
      : soundOf([labeled(shot.english?.sound ?? '')]),
    '',
    'non_diegetic_music:',
    'None. No music, no score, no instruments.',
  ].join('\n');
}

const ORDER = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];
/** 从左边数第几个。接在前面的话后面写，只有一个人时是空的。 */
function placeOf(index: number, count: number): string {
  if (count === 1) return '';
  if (count === 2) return index === 0 ? ' on the left' : ' on the right';
  return `, ${ORDER[index] ?? `number ${index + 1}`} from the left`;
}
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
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

/** 连着台词一起拍的：现场声在台词底下和前后。没有写要有什么声音的也行。 */
const spokenSoundOf = (sounds: readonly string[]) => {
  const all = sounds.flatMap((sound, index) =>
    sound.trim() ? [sounds.length === 1 ? end(sound) : `[Shot ${index + 1}] ${end(sound)}`] : [],
  );
  return [
    'Clear, realistic location sound synchronized with the picture under and around the dialogue, never dropping to silence:',
    all.length > 0 ? all.join(' ') : 'footsteps, cloth and the place itself, exactly as seen.',
    'No speech other than the lines above, no singing and no narration.',
  ].join(' ');
};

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
  marks: { image: '<Picture ', audio: '<Audio ', video: '<Video ', end: '>' },
  speech: 'locked',
  // 真的试过：提示词写明不要念，没有台词的镜头仍然把人物的外貌念了出来。
  locksSilence: true,
  readsEnglish: true,
  processHeading: PROCESS_HEADING,
  shotTime: readShotTimes,
  write: writePrompt,
  opening: { write: writeFromOpening },
  quote: speak,
};

// ---- 现场声和环境声 ----

const NO_MUSIC = ['non_diegetic_music:', 'None. No music, no score, no instruments.'];

/** 写成“; then ”连着的一句。 */
const joinSounds = (sounds: readonly string[]) =>
  sounds.flatMap((sound) => sound.trim().replace(/[.;,\s]+$/, '') || []).join('; then ');

/**
 * 照标准音重说，真的试过的写法，见 ADR 0031。<d> 里的台词以外只能有英文。一次只能带一段标准音，所以只有这个人的几句
 * 写明照它，别人的只写谁在说，做好之后不用。
 */
function writeVoice({
  sounds,
  speakerId,
  lines,
  styleType,
  aspectRatio,
}: Parameters<SoundSpec['writeVoice']>[0]): string {
  const isSeen = lines.some((line) => line.characterId === speakerId && !line.offscreen);
  const others = [
    ...new Set(lines.map(({ characterId }) => characterId).filter((id) => id !== speakerId)),
  ];
  const all = joinSounds(sounds) || 'footsteps, cloth and the place itself, exactly as seen';
  const spoken = lines.map(({ characterId, text, tone, offscreen, startMs, endMs }) => {
    const isOwn = characterId === speakerId;
    const who = isOwn
      ? '<Subject 2> (S1)'
      : `a different person with a clearly different voice (S${others.indexOf(characterId) + 2})`;
    const how = tone.trim() ? ` (${tone.trim().replace(/[.,;\s]+$/, '')})` : '';
    const where = offscreen ? ' as a voice heard over the picture while no lips move' : '';
    const voice = isOwn ? ', using the voice timbre of <Audio 1>' : '';
    return `From ${clock(startMs)} to ${clock(endMs)}, ${who} says${how}${where}${voice}, ${speak(text)}`;
  });
  return [
    'subject_definitions:',
    '<Subject 1> is the scene shown in <Picture 1>.',
    isSeen
      ? '<Subject 2> is the speaking person in <Picture 1>.'
      : '<Subject 2> is a person who is only heard and never seen speaking.',
    '<Audio 1> is the voice-timbre reference for <Subject 2> (S1), containing a spoken vocal layer.',
    '',
    'summary:',
    `[reference generation + audio reference] A ${aspectRatio === '9:16' ? 'vertical' : 'horizontal'} ${aspectRatio} video of <Subject 2> speaking in <Subject 1>. <Audio 1> is the voice-timbre reference for <Subject 2>.`,
    '',
    'retention_analysis:',
    '<Subject 1> (appears in [Shot 1]): fully_preserved - the same people and place throughout.',
    '<Subject 2> (appears in [Shot 1]): fully_preserved - the same person throughout.',
    '<Audio 1>: reference - the speaker keeps exactly the vocal timbre and pitch range of <Audio 1> without copying its words.',
    '',
    PROCESS_HEADING,
    `The target video is ${STYLES[styleType]}. The soundtrack is natural production sound recorded on location.`,
    `[Shot 1] The action plays out in <Subject 1>. ${spoken.join(' ')} The words match the lips exactly; nothing else is spoken. Every visible movement makes its natural sound: ${all}.`,
    '',
    'overall_soundscape:',
    `Clear, realistic location sound synchronized with the picture under and around the dialogue, never dropping to silence: ${all}. No speech other than the lines above, no singing and no narration.`,
    '',
    ...NO_MUSIC,
  ].join('\n');
}

/** 现场声和环境声的提示词，真的试过的写法。里面只能有英文。 */
const SOUND: SoundSpec = {
  bedSeconds: 12,
  writeField: ({ sounds, styleType }) => {
    const all = joinSounds(sounds);
    return [
      'subject_definitions:',
      '<Subject 1> is the scene shown in <Picture 1>.',
      '',
      'summary:',
      '[reference generation] A video of <Subject 1>.',
      '',
      'retention_analysis:',
      '<Subject 1> (appears in [Shot 1]): fully_preserved - the same people and place throughout.',
      '',
      PROCESS_HEADING,
      `The target video is ${STYLES[styleType]}. The soundtrack is only a clean location recording of foley and ambience: the voices were recorded separately and are not in it. Lips may move, but no voice is heard.`,
      `[Shot 1] The action of <Subject 1> plays out. Every visible movement makes its natural sound, in order: ${all}.`,
      '',
      'overall_soundscape:',
      `Clear, close, realistic sounds exactly synchronized with the picture, over continuous ambience that never drops to silence: ${all}. No speech, no voices, no breathing words, no singing and no narration.`,
      '',
      ...NO_MUSIC,
    ].join('\n');
  },
  writeVoice,
  writeBed: ({ sound, aspectRatio, styleType }) =>
    [
      'subject_definitions:',
      '<Subject 1> is the location shown in <Picture 1>. Follow its landscape, layout and light; ignore any people in the picture.',
      '',
      'summary:',
      `[reference generation] A ${aspectRatio === '9:16' ? 'vertical' : 'horizontal'} ${aspectRatio} video of <Subject 1>, one continuous take without cuts.`,
      '',
      'retention_analysis:',
      '<Subject 1> (appears in [Shot 1]): fully_preserved - the same place throughout.',
      '',
      PROCESS_HEADING,
      `The target video is ${STYLES[styleType]}. No people are in it.`,
      '[Shot 1] An empty wide shot of <Subject 1>. Nobody is there and nothing happens. The camera drifts slowly.',
      '',
      'overall_soundscape:',
      `The steady sound of the place itself, continuous and even from beginning to end: ${end(sound.trim())} No speech, no voices, no singing, no footsteps.`,
      '',
      ...NO_MUSIC,
    ].join('\n'),
};
export const SELF_HOSTED_H3: Omit<VideoModel, 'simulated'> = {
  ...h3(FIRST_FRAME_MODEL, {
    label: '自部署 H3（定稿）',
    waitNote: '用原版 H3，走 50 步，适合出定稿，5 秒的要七八分钟；一次只做一条，多的排队',
  }),
  speaks: true,
  opensFrom: true,
  sound: SOUND,
};
