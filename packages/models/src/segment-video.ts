import {
  describeMismatch,
  IMAGE_PURPOSE_LABELS,
  type ImagePurpose,
  type PrevizBeat,
  type RequestMaterial,
  SHOT_TEXT_FIELDS,
  SPEECH_TAIL_MS,
  seconds,
  styleReminder,
  toPrevizShots,
  type VideoRequest,
} from '@green-fruit/shared';
import { findForeign, NO_SOUND, pickEnglish, remindOfAbsent, withoutEnglish } from './english.ts';
import { findNames, hideNames, mapTexts } from './names.ts';
import { type ScheduledShot, scheduleLines } from './schedule.ts';
import type {
  ApprovedSnapshot,
  FilmedOpening,
  PrevizSnapshot,
  SegmentSnapshot,
} from './snapshot.ts';
import { isEnglish, type VoiceInput } from './sound.ts';
import {
  checkMaterials,
  type PreparedVideo,
  type PrepareOptions,
  type VideoCapabilities,
} from './video.ts';

/** 拼提示词要用的全部内容。segment 里的角色名已经换成身份。 */
export interface PromptContent {
  segment: SegmentSnapshot;
  timeline: ScheduledShot[];
  images: ChosenImage[];
  /** 参考音色的声音样本，每人一段。只有 speech 是 voices 的才有。 */
  voices: VoiceSample[];
  /** 用着的白模。没有时为 null。 */
  previz: PromptPreviz | null;
  hasLines: boolean;
  /**
   * 整段没有台词，也不锁静音，由模型照英文的拍摄说明拍出声音。这时提示词里不能有中文：人物、地点和画风只靠参考图，
   * 光线和站位写在英文里。
   */
  isHeard: boolean;
  /** 有台词，不锁配音，照一段标准音把话和画面一次拍出来，见 ADR 0032。提示词里除了台词也不能有中文。 */
  isSpoken: boolean;
}

/** 拼提示词时用的白模。 */
export interface PromptPreviz extends Pick<PrevizSnapshot, 'shots' | 'people' | 'beats'> {
  /** 提示词里怎样指这段视频，例如“<Video 1>”。模型不收参考视频时为 null，这时只写按秒动作。 */
  ref: string | null;
}

/** 一个人的声音样本：把他这一段里的几句配音接在一起。 */
export interface VoiceSample {
  characterId: string;
  name: string;
  /** 配音的文件编号，按先后。 */
  clips: string[];
  seconds: number;
}

/** 一个模型的提示词怎么写。写法不同，但挑图、排时间和提交前的检查都一样，放在这个文件里。 */
export interface PromptSpec {
  label: string;
  capabilities: VideoCapabilities;
  /** 参考图不超过这么多张时不另外收费。 */
  freeImages: number;
  /** 指代第几张图、第几段音频的写法，后面跟编号。end 是编号后面的，没有就不写。 */
  marks: {
    image: string;
    audio: string;
    /** 能照着白模拍的才有。没有的只把按秒动作写进提示词。 */
    video?: string;
    end?: string;
  };
  /** 图片和声音放在一起编号，图片在前。不写就各编各的。 */
  sharedNumbers?: true;
  /**
   * 配音怎么用。不写就是 reference。
   * - reference：按时间排好的整段配音，当作一份参考音频，提示词里有编号。
   * - locked：整段配音原样留在成片里，模型只照着它画画面，所以没有编号，也不占参考素材的名额。
   * - voices：每个说话的人发一段他自己的，只参考音色，台词靠提示词里写的来念。每段最多 maxVoiceSeconds 秒，
   *   最短见 minClipSeconds。
   */
  speech?: 'reference' | 'locked' | 'voices';
  maxVoiceSeconds?: number;
  /**
   * 没有录音可以锁时，锁一段静音。不锁的话，有的模型会自己编出话来，把提示词里的说明念出来。
   */
  locksSilence?: true;
  /**
   * 认得英文的拍摄说明：镜头写了就用它，不用中文的画面。整段没有台词、每个镜头又都写了英文和声音时，不锁静音，见
   * PromptContent.isHeard。
   */
  readsEnglish?: true;
  /** 录音留在成片里时，实际会推迟多久才开口。不推迟的不写。 */
  lateStartMs?: number;
  /** 模型也认得的别的写法。系统不用，但人可能写在动作里。 */
  otherMarks?: { image: string[]; audio: string[] };
  /** 从哪一行开始是分镜。 */
  processHeading: string;
  /**
   * 从分镜里认出每个镜头的起止时间：第 1、2 组依次是开始和结束的秒数。写法里没有结束时间的，给一个函数，自己从
   * 分镜里读。
   */
  shotTime: RegExp | ((process: string) => { start: number; end: number }[]);
  write(content: PromptContent): string;
  /** 能从开场图开始拍的才有，见 ADR 0035。 */
  opening?: OpeningSpec;
  /** 台词写进提示词时的样子。不写就是加引号，见 quote。 */
  quote?(text: string): string;
}

/** 从开场图开始拍时的写法。 */
export interface OpeningSpec {
  write(content: OpeningContent): string;
}
export type OpeningContent = Pick<PromptContent, 'segment' | 'timeline' | 'isSpoken'> & {
  opening: FilmedOpening;
};

/** 把生成段翻译成一次请求。提示词全部由程序拼出，拼好后逐项检查。problems 不为空时不能提交。 */
export function prepareVideo(
  spec: PromptSpec,
  written: SegmentSnapshot,
  { withoutSpeech = false }: PrepareOptions = {},
): PreparedVideo {
  if (written.opening) return prepareFromOpening(spec, written, written.opening);
  const english = spec.readsEnglish ? pickEnglish(written) : null;
  const segment = english?.segment ?? withoutEnglish(written);
  const { segment: hidden, replacements, ...names } = hideNames(segment);
  const timeline = scheduleLines(hidden.shots);
  const { images, omitted } = chooseImages(spec, segment);
  const voices = withoutSpeech ? [] : chooseVoices(spec, segment);
  const hasLines = segment.shots.some((shot) => shot.lines.length > 0);
  const isHeard = !hasLines && english?.missing.length === 0;
  const isSpoken = isSpokenBy(segment);
  const previz = describePreviz(spec, hidden);
  const isSilent = spec.locksSilence === true && !isHeard && (!hasLines || withoutSpeech);
  const content = {
    ...{ segment: hidden, timeline, images, voices, previz },
    ...{ hasLines, isHeard, isSpoken },
  };
  const request = {
    durationSeconds: (timeline.at(-1)?.endMs ?? 0) / 1000,
    prompt: spec.write(content),
    materials: [
      ...images.map(({ mediaId, label }) => ({ kind: 'image' as const, mediaId, label })),
      ...(segment.previz && previz?.ref
        ? [
            {
              kind: 'video' as const,
              previzId: segment.previz.id,
              label: `白模第 ${segment.previz.number} 版，只照着动作、站位、时间和运镜`,
            },
          ]
        : []),
      ...voices.map(({ name, clips }) => ({
        kind: 'audio' as const,
        label: `${name} 的声音样本，只参考音色`,
        clips,
      })),
      ...(isSpoken
        ? [
            {
              kind: 'audio' as const,
              label: `${nameOfVoice(segment)} 的标准音，只照它的音色说`,
              voice: true as const,
            },
          ]
        : hasLines && spec.speech !== 'voices' && !withoutSpeech
          ? [
              spec.speech === 'locked'
                ? LOCKED_SPEECH
                : { kind: 'audio' as const, label: '按时间排好的整段配音' },
            ]
          : isSilent
            ? [LOCKED_SILENCE]
            : []),
    ],
  };
  return {
    request,
    problems: [
      ...checkContent(segment),
      ...checkPreviz(segment),
      ...names.problems,
      ...checkSpeakers(segment),
      ...checkDuration(spec, segment, timeline),
      ...checkLimits(spec, segment, request, voices),
      ...checkLinesFit(spec, timeline),
      ...checkPrompt(spec, segment, request, voices),
    ],
    notes: [
      ...names.notes,
      // 没有台词的，缺什么由 ownSound 说。
      ...(hasLines ? (english?.rejected ?? []).map((one) => `${one}。这一次用中文的`) : []),
      ...remindOfAbsent(segment),
      ...(isHeard || isSpoken ? remindOfQuotesInEnglish(segment) : []),
      ...remindOfForgottenCast(segment),
      ...remindOfSpeechInAction(segment),
      ...remindOfVoicesInAction(segment),
      ...(withoutSpeech || isSpoken ? [] : remindOfLateStart(spec, timeline)),
      ...remindOfStyle(segment),
      ...remindOfPreviz(spec, segment),
      ...(omitted.length > 0
        ? [`参考图最多 ${spec.capabilities.maxImages} 张，这次没有带：${omitted.join('、')}`]
        : []),
    ],
    replacements,
    ownSound: english && !hasLines ? { isHeard, missing: english.missing } : null,
    inEnglish: segment.shots.flatMap((shot) => (shot.english ? shot.id : [])),
  };
}

// ---- 从开场图开始拍，见 ADR 0035 ----

/** 4 秒是 107 帧，再短的没有试过；6 秒是 158 帧，最长只试到这里。 */
export const OPENING_SECONDS = { minSeconds: 4, maxSeconds: 6 };
/** 这个镜头实际拍多久。短的照最短的拍，成片只用前面。 */
export const filmedSeconds = (durationMs: number) =>
  Math.max(OPENING_SECONDS.minSeconds, Math.ceil(durationMs / 1000));

/**
 * 第一帧就是开场图，后面由模型接着画。人和地方都照图，所以不带定稿的图：背景不一样的角色图，镜头一动背景就跟着变。声音也一次
 * 拍出来，提示词里除了台词不能有中文，所以英文的拍摄说明一定要有。
 */
function prepareFromOpening(
  spec: PromptSpec,
  written: SegmentSnapshot,
  opening: FilmedOpening,
): PreparedVideo {
  const [only, ...others] = written.shots;
  if (!spec.opening || !only || others.length > 0) {
    throw new Error('只有一个镜头、模型又能从开场图开始的才能这样拍');
  }
  const english = pickEnglish(written);
  const isSpoken = only.lines.length > 0;
  // 有台词的，没有写要有什么声音也能拍，由模型自己来。
  const missing = english.missing.filter((text) => !isSpoken || !text.endsWith(NO_SOUND));
  const { segment: hidden, replacements, ...names } = hideNames(english.segment);
  const durationSeconds = filmedSeconds(only.durationMs);
  const filmed = {
    ...hidden,
    shots: hidden.shots.map((shot) => ({ ...shot, durationMs: durationSeconds * 1000 })),
  };
  const request: VideoRequest = {
    durationSeconds,
    prompt: spec.opening.write({
      ...{ segment: filmed, opening, isSpoken },
      timeline: scheduleLines(filmed.shots),
    }),
    materials: [
      {
        kind: 'image',
        mediaId: opening.mediaId,
        label: `开场图第 ${opening.number} 张，视频从它开始`,
        opening: true,
      },
      ...(opening.plate
        ? [{ kind: 'image' as const, mediaId: opening.plate, label: '同一处的空景' }]
        : []),
      ...(isSpoken
        ? [
            {
              kind: 'audio' as const,
              label: `${nameOfVoice(written)} 的标准音，只照它的音色说`,
              voice: true as const,
            },
          ]
        : []),
    ],
  };
  // 英文还没有写好的，提示词本来就不完整，不再检查一遍。
  const isWritten = missing.length === 0 && only.lines.every(({ tone }) => isEnglish(tone));
  return {
    request,
    problems: [
      ...checkContent(written),
      ...missing,
      ...names.problems,
      ...checkSpeakers(written),
      ...checkOpeningLength(spec, only.durationMs),
      ...checkLinesFit(
        { ...spec, capabilities: { ...spec.capabilities, ...OPENING_SECONDS, minSeconds: 1 } },
        scheduleLines(written.shots),
      ),
      ...(isWritten ? checkPromptLength(spec, request.prompt) : []),
      ...(isWritten ? checkPrompt(spec, written, request) : []),
    ],
    notes: [
      ...names.notes,
      ...remindOfAbsent(written),
      ...remindOfQuotesInEnglish(written),
      ...remindOfSpeechInAction(written),
      ...remindOfUnseen(written, opening),
    ],
    replacements,
    ownSound: null,
    inEnglish: english.segment.shots.flatMap((shot) => (shot.english ? shot.id : [])),
  };
}

function checkOpeningLength({ label }: PromptSpec, durationMs: number): string[] {
  const { maxSeconds } = OPENING_SECONDS;
  if (durationMs <= maxSeconds * 1000) return [];
  return [
    `${label} 从开场图开始拍，最长只试到 ${maxSeconds} 秒，这个镜头是 ${seconds(durationMs)} 秒。请改短，或者拆成几个镜头，或者改成照老办法拍`,
  ];
}

/** 写了出场、开场图里却没有的，模型不知道他长什么样。只在画外说话的不算。 */
function remindOfUnseen(
  { shots, characters }: SegmentSnapshot,
  { people }: FilmedOpening,
): string[] {
  const unseen = characters.filter(
    ({ characterId }) =>
      shots.some(({ cast }) => cast.includes(characterId)) && !people.includes(characterId),
  );
  if (unseen.length === 0) return [];
  const names = unseen.map(({ name }) => name).join('、');
  return [
    `${UNSEEN}${names}，模型不知道是什么样子，中途走进画面的会是别人。请先在舞台上让人露出来，再出一张`,
  ];
}
const UNSEEN = '开场图里没有';

/** 从哪张开场图开始，写进任务里。不是这样拍的什么都不写，别的报价才不会因此变。 */
export function openingOf(materials: readonly RequestMaterial[]): { openingId?: string } {
  const first = materials.find((one) => one.kind === 'image' && one.opening);
  return first?.kind === 'image' ? { openingId: first.mediaId } : {};
}

// ---- 参考图 ----

export interface ChosenImage {
  mediaId: string;
  label: string;
  purpose: ImagePurpose;
  /** null 表示地点。 */
  characterId: string | null;
}

/**
 * 最重要的先选：地点全景、每人正面、每人脸部特写、每人侧面。地点的其他角度只在有空位、又不另外收费时带上。
 * 选好后按人物和地点排列，同一个人的图连在一起。
 */
function chooseImages(
  { capabilities: { maxImages }, freeImages }: PromptSpec,
  segment: SegmentSnapshot,
): { images: ChosenImage[]; omitted: string[] } {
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
  const chosen = wanted.slice(0, maxImages);
  const extra = of(location, 'other', null, location.name).slice(
    0,
    Math.max(0, Math.min(freeImages, maxImages) - chosen.length),
  );
  chosen.push(...extra);
  return {
    images: [...people.map(({ characterId }) => characterId), null].flatMap((owner) =>
      chosen.filter((image) => image.characterId === owner),
    ),
    omitted: wanted.slice(maxImages).map((image) => image.label),
  };
}

// ---- 照标准音说 ----

const isSpokenBy = ({ voice, shots }: SegmentSnapshot) =>
  voice !== undefined && shots.some(({ lines }) => lines.length > 0);
const nameOfVoice = ({ voice, characters }: SegmentSnapshot) =>
  characters.find(({ characterId }) => characterId === voice?.characterId)?.name ?? '';

/** 照谁的标准音说，每一句请它几时说。做好之后照这个核对，见 ADR 0031。不这样拍的没有。 */
export function voiceInputOf(segment: SegmentSnapshot): { voice?: VoiceInput } {
  const { voice } = segment;
  if (!voice || !isSpokenBy(segment)) return {};
  const { characterId: speakerId, referenceId, mediaId } = voice;
  const lines = scheduleLines(segment.shots).flatMap((shot) =>
    shot.lines.map(({ id, characterId, text, tone, offscreen, startMs, endMs }) => ({
      ...{ lineId: id, characterId, text, tone, offscreen, startMs, endMs },
    })),
  );
  return { voice: { speakerId, referenceId, mediaId, lines } };
}

// ---- 声音样本 ----

const LOCKED_SPEECH = {
  kind: 'audio' as const,
  label: '按时间排好的整段配音，原样留在视频里，只照着它画口型',
  locked: true as const,
};

const LOCKED_SILENCE = {
  kind: 'audio' as const,
  label: '一段静音，不让模型自己编出声音',
  locked: true as const,
  silent: true as const,
};

/** 每个说话的人一段，按出场的先后。太长时用前面几句。 */
function chooseVoices(
  { speech: use, maxVoiceSeconds = 30, capabilities }: PromptSpec,
  { characters, shots }: SegmentSnapshot,
): VoiceSample[] {
  if (use !== 'voices') return [];
  const lines = shots.flatMap((shot) => shot.lines);
  return characters.flatMap(({ characterId, name }) => {
    const clips: string[] = [];
    let ms = 0;
    for (const { characterId: speaker, speech, durationMs } of lines) {
      if (speaker !== characterId || !speech) continue;
      if (clips.length > 0 && ms + durationMs > maxVoiceSeconds * 1000) break;
      clips.push(speech.mediaId);
      ms += durationMs;
    }
    if (clips.length === 0) return [];
    // 太短的后面补静音，太长的截掉，见后台的 mixVoice。
    const length = Math.min(maxVoiceSeconds, Math.max(capabilities.minClipSeconds, ms / 1000));
    return [{ characterId, name, clips, seconds: length }];
  });
}

// ---- 拼提示词时共用的 ----

/** 补上句号。空的返回空字符串。 */
export const say = (text: string) => (text && !/[。！？…!?]$/.test(text) ? `${text}。` : text);

/** 给台词加上引号，原文不变。台词里已经有引号时换一种，避免套在一起分不清哪里结束。 */
export function quote(text: string): string {
  const pairs = ['“”', '「」', '『』', '《》'];
  const [open, close] =
    pairs.find((pair) => ![...pair].some((mark) => text.includes(mark))) ?? '“”';
  return `${open}${text}${close}`;
}

// ---- 白模 ----

/** 白模里的称呼已经换成身份。hidden 是换过的那一份。 */
const describePreviz = ({ marks }: PromptSpec, { previz }: SegmentSnapshot): PromptPreviz | null =>
  previz
    ? {
        ref: marks.video ? `${marks.video}1${marks.end ?? ''}` : null,
        shots: previz.shots,
        people: previz.people,
        beats: previz.beats,
      }
    : null;

/** 带着哪一版白模，写进任务里。不带时什么都不写，别的报价和确认过的才不会因此变。 */
export function previzOf(materials: readonly RequestMaterial[]): { previzId?: string } {
  const video = materials.find((one) => one.kind === 'video');
  return video ? { previzId: video.previzId } : {};
}

/** 这一个镜头里的按秒动作。跨过切镜的，两边各写自己的那一截。 */
export function beatsIn(
  previz: PromptPreviz | null,
  { startMs, endMs }: Pick<ScheduledShot, 'startMs' | 'endMs'>,
): PrevizBeat[] {
  return (previz?.beats ?? []).flatMap((beat) => {
    const [from, to] = [Math.max(beat.startMs, startMs), Math.min(beat.endMs, endMs)];
    return beat.text !== '' && to - from >= BEAT_MIN_MS
      ? [{ ...beat, startMs: from, endMs: to }]
      : [];
  });
}
/** 剩下不到这么久的一截不写，模型也做不出来。 */
const BEAT_MIN_MS = 200;

/** 时长或者分法改过之后，动作和切镜都对不上了，不能照着它拍。 */
function checkPreviz({ previz, shots }: SegmentSnapshot): string[] {
  if (!previz) return [];
  const mismatch = describeMismatch(previz.shots, toPrevizShots(shots));
  return mismatch ? [`${mismatch}。${FIX_PREVIZ}`] : [];
}
const FIX_PREVIZ = '请让 agent 照现在的时间改好白模，或者去掉白模';
/** 界面和 agent 靠它认出要去白模那里处理的。 */
export const isPrevizProblem = (problem: string) => problem.endsWith(FIX_PREVIZ);

const WITH_PREVIZ = '带着白模：';
/** 白模有要留意的，例如这一次不带，或者里面少了谁。一次做很多个、提出来等批准时也要写明。 */
export const isPrevizWarning = (note: string) =>
  note.includes('白模') && !note.startsWith(WITH_PREVIZ);

function remindOfPreviz({ label, marks }: PromptSpec, segment: SegmentSnapshot): string[] {
  const { previz, shots, characters } = segment;
  if (!previz) return [];
  if (!marks.video) {
    const beats = previz.beats.length > 0 ? '只把里面写的按秒动作放进提示词' : '动作要靠文字写清楚';
    return [`${label} 不收参考视频，这一次不带白模，${beats}`];
  }
  const cast = characters.filter(({ characterId }) =>
    shots.some((shot) => shot.cast.includes(characterId)),
  );
  const missing = cast.filter(({ characterId }) =>
    previz.people.every((one) => one.characterId !== characterId),
  );
  const extra = previz.people.filter(
    ({ characterId }) => characterId && cast.every((one) => one.characterId !== characterId),
  );
  return [
    `${WITH_PREVIZ}站位、景别、构图和运镜都照它，镜头里写的这几样这次不写进提示词`,
    ...(missing.length > 0
      ? [`白模里没有${missing.map(({ name }) => name).join('、')}，这几个人做什么由模型自己定`]
      : []),
    ...(extra.length > 0
      ? [
          `白模里有${extra.map(({ name }) => name).join('、')}，但这一段没有让他们出场，会拍成没有名字的路人`,
        ]
      : []),
  ];
}

// ---- 提交前的检查 ----

function checkLimits(
  { label, capabilities }: PromptSpec,
  segment: SegmentSnapshot,
  request: VideoRequest,
  voices: readonly VoiceSample[],
): string[] {
  const { minSeconds, maxSeconds, image } = capabilities;
  const problems: string[] = [];
  const { durationSeconds, prompt, materials } = request;
  problems.push(...checkPromptLength({ label, capabilities }, prompt));
  // 整段配音和视频等长。时长不合适由 checkDuration 说明，这里不重复。
  const audioSeconds = Math.min(maxSeconds, Math.max(minSeconds, durationSeconds));
  const roles = [
    ...materials.flatMap((material) =>
      material.kind === 'image'
        ? { role: 'reference_image' as const }
        : material.kind === 'video'
          ? // 白模和视频等长，和下面的配音一样由 checkDuration 说明。
            { role: 'reference_video' as const, seconds: audioSeconds }
          : material.clips || material.locked || material.voice
            ? []
            : { role: 'reference_audio' as const, seconds: audioSeconds },
    ),
    ...voices.map(({ seconds: length }) => ({ role: 'reference_audio' as const, seconds: length })),
  ];
  problems.push(...checkMaterials(label, capabilities, roles));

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
        `“${source.name}”的${IMAGE_PURPOSE_LABELS[purpose]}图是 ${width}×${height}，${label} 要求${rule}。请换图后重新定稿`,
      );
    }
  }
  return problems;
}

const checkPromptLength = (
  { label, capabilities: { maxPromptLength } }: Pick<PromptSpec, 'label' | 'capabilities'>,
  { length }: string,
): string[] =>
  length > maxPromptLength
    ? [`提示词有 ${length} 个字符，${label} 最多 ${maxPromptLength} 个。请缩短描述`]
    : [];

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

function checkContent({ shots }: SegmentSnapshot): string[] {
  return shots
    .filter((shot) => !shot.action.trim() && shot.lines.length === 0)
    .map(({ number }) => `镜头 ${number} 的动作和台词都是空的，请至少写一样`);
}

/** 提醒的开头。一次做很多个时也要看得到，靠它认出来。 */
const LATE_START = '视频里的人可能会晚 1 秒左右才开口';
/** 是不是在提醒录音推迟之后装不下。 */
export const isLateStartNote = (note: string) => note.startsWith(LATE_START);

/** 推迟之后，最后一句说完要到什么时候，从这一段的开头算起。不会推迟的模型为 0。 */
function lateEndOf(spec: PromptSpec, timeline: readonly ScheduledShot[]): number {
  const lateMs = lateStartOf(spec);
  if (lateMs === 0) return 0;
  const last = timeline.flatMap(({ lines }) => lines).at(-1);
  return last ? last.endMs + SPEECH_TAIL_MS + lateMs : 0;
}
/** 只有录音留在成片里的才会推迟。 */
const lateStartOf = ({ speech, lateStartMs = 0 }: PromptSpec) =>
  speech === 'locked' ? lateStartMs : 0;

/** 按现在排的装得下，推迟之后就装不下的：最后几个字会被切掉，先提醒把镜头加长。 */
function remindOfLateStart(spec: PromptSpec, timeline: readonly ScheduledShot[]): string[] {
  const last = timeline.at(-1);
  const lateMs = lateEndOf(spec, timeline) - (last?.endMs ?? 0);
  // 本来就装不下的，由 checkLinesFit 说该改成多少。
  if (!last || lateMs <= 0 || timeline.some(({ shot, neededMs }) => neededMs > shot.durationMs)) {
    return [];
  }
  const { maxSeconds } = spec.capabilities;
  const target = Math.ceil((last.shot.durationMs + lateMs) / 1000);
  const total = target * 1000 + last.startMs;
  const advice =
    total <= maxSeconds * 1000 ? `建议把时长改成 ${target}` : '建议减少台词，或把它们分到几段里';
  return [`${LATE_START}，镜头 ${last.shot.number} 的结尾留得不够，最后几个字会被切掉。${advice}`];
}

/** 总时长是模型能生成的整数秒。 */
function isAllowedLength({ capabilities }: PromptSpec, total: number): boolean {
  const { minSeconds, maxSeconds } = capabilities;
  return Number.isInteger(total) && total >= minSeconds && total <= maxSeconds;
}

/**
 * 台词装不下时，这个镜头该改成几秒。只有一个镜头时，连同模型的最短时长一起算。
 * 装得下，或者加长也没用时为 null。
 */
function neededSeconds(
  spec: PromptSpec,
  { shot, neededMs }: ScheduledShot,
  alone: boolean,
): number | null {
  if (neededMs <= shot.durationMs) return null;
  const { minSeconds, maxSeconds } = spec.capabilities;
  const lateMs = lateStartOf(spec);
  const targetFor = (ms: number) => Math.max(Math.ceil(ms / 1000), alone ? minSeconds : 0);
  // 会推迟开口的，一次就说够，免得改好之后又提醒再加长。
  const late = alone && lateMs > 0 ? targetFor(neededMs + lateMs) : maxSeconds + 1;
  const target = late <= maxSeconds ? late : targetFor(neededMs);
  return target <= maxSeconds ? target : null;
}

/** 只给一条提示，直接说该改成多少。台词也装不下时，按改好台词那一条之后算，不给两个不同的数字。 */
function checkDuration(
  spec: PromptSpec,
  { shots }: SegmentSnapshot,
  timeline: ScheduledShot[],
): string[] {
  const { minSeconds, maxSeconds } = spec.capabilities;
  const total = shots.reduce((sum, shot) => sum + shot.durationMs, 0) / 1000;
  // 先按毫秒加，避免小数误差。
  const fixed =
    timeline.reduce((sum, one) => {
      const needed = neededSeconds(spec, one, shots.length === 1);
      return sum + (needed === null ? one.shot.durationMs : needed * 1000);
    }, 0) / 1000;
  if (isAllowedLength(spec, total) || isAllowedLength(spec, fixed)) return [];
  // 加长也装不下台词时，先减台词，减完再看时长。
  const hopeless = timeline.some(
    (one) =>
      one.neededMs > one.shot.durationMs && neededSeconds(spec, one, shots.length === 1) === null,
  );
  if (hopeless) return [];
  const numbers = shots.map((shot) => shot.number).join('、');
  const what = shots.length === 1 ? `镜头 ${numbers} ` : `镜头 ${numbers} 合起来`;
  const target = Math.min(maxSeconds, Math.max(minSeconds, Math.ceil(fixed)));
  const extra =
    fixed < minSeconds ? '，多出的部分以后裁掉' : fixed > maxSeconds ? '，或者拆成几个镜头' : '';
  return [
    `${spec.label} 只能生成 ${minSeconds} 到 ${maxSeconds} 的整数秒，${what}现在是 ${total} 秒。请把${shots.length === 1 ? '' : '总'}时长改成 ${target}${extra}`,
  ];
}

function checkLinesFit(spec: PromptSpec, timeline: ScheduledShot[]): string[] {
  return timeline
    .filter(({ neededMs, shot }) => neededMs > shot.durationMs)
    .map((scheduled) => {
      const { neededMs, shot } = scheduled;
      const target = neededSeconds(spec, scheduled, timeline.length === 1);
      const advice = target
        ? `请把时长改成 ${target}，或减少台词`
        : '请减少台词，或把它们分到几个镜头里';
      return `镜头 ${shot.number} 的台词要 ${seconds(neededMs)} 秒才说得完，镜头只有 ${seconds(shot.durationMs)} 秒。${advice}`;
    });
}

// ---- 不拦，但要提醒的 ----

/** 动作里出现引号，或“某某说：”，多半是把对白写在了这里。 */
function remindOfSpeechInAction({ shots }: SegmentSnapshot): string[] {
  const speech = /[“”"「」『』]|[说喊问答道叫念喃](?:道|着)?\s*[：:]/;
  return shots
    .filter((shot) => speech.test(shot.action))
    .map(
      ({ number }) =>
        `镜头 ${number} 的动作里像是写了对白。要说出来的话请写进“台词”，写在动作里不会配音，也对不上口型`,
    );
}

/** 没有台词的一段里，引号里的字多半会被念出来。 */
const remindOfQuotesInEnglish = ({ shots }: SegmentSnapshot): string[] =>
  shots
    .filter(({ english }) => /["“”]/.test(`${english?.text}${english?.sound}`))
    .map(
      ({ number }) =>
        `镜头 ${number} 的英文拍摄说明里有引号，模型可能会把里面的话念出来。没有要说的话，请去掉引号`,
    );

function remindOfVoicesInAction({ shots, characters, names }: SegmentSnapshot): string[] {
  const voices = new Set(
    characters.filter(({ look }) => !look).map(({ characterId }) => characterId),
  );
  return shots.flatMap(({ number, action }) => {
    const mentioned = findNames(action, names).filter(
      ({ characterId }) => characterId && voices.has(characterId),
    );
    return [...new Set(mentioned.map(({ name }) => name))].map(
      (name) =>
        `镜头 ${number} 的动作提到了“${name}”，但这个角色只有声音，没有出场。如果要出现在画面里，请加进出场角色`,
    );
  });
}

/** 用代词或统称指人。“其他”“吉他”“第三人称”不是。 */
const REFERS_TO_PEOPLE =
  /她|(?<![其吉])他|俩|(?<!第)[两二三四五六七八九十几]个?人|众人|大家|所有人|每个人|彼此|对方|双方/;

/**
 * 出场的人在这个镜头的文字和台词里都没提到，也没有说话，可能是写了别的称呼。
 * 画面文字用了“她”“两人”之类的词时不提醒：这种写法很常见，提醒多了，真正有用的反而没人看。
 */
function remindOfForgottenCast({
  shots,
  characters,
  names,
  blocking,
  previz,
}: SegmentSnapshot): string[] {
  // 做什么写在按秒动作里的，也算提到了。
  const beats = previz?.beats.map(({ text }) => text) ?? [];
  return shots.flatMap((shot) => {
    const picture = [blocking, ...beats, ...SHOT_TEXT_FIELDS.map((field) => shot[field])];
    if (picture.some((text) => REFERS_TO_PEOPLE.test(text))) return [];
    const texts = [...picture, ...shot.lines.flatMap(({ text, tone }) => [text, tone])];
    const mentioned = new Set([
      ...texts.flatMap((text) => findNames(text, names).flatMap(({ owners }) => owners)),
      ...shot.lines.map((line) => line.characterId),
    ]);
    const forgotten = characters
      .filter(({ characterId }) => shot.cast.includes(characterId) && !mentioned.has(characterId))
      .map(({ name }) => name);
    if (forgotten.length === 0) return [];
    return [
      `镜头 ${shot.number} 里${forgotten.join('、')}出场了，但文字和台词都没有提到，模型可能不知道要做什么。如果写的是别的称呼，可以在角色页加成别名`,
    ];
  });
}

function remindOfStyle({ style }: SegmentSnapshot): string[] {
  const written = /二维|平面|赛璐|手绘|线稿|水墨|三维|建模|2d|3d|cg/i;
  const reminder = styleReminder(style.type, style.description);
  if (reminder) return [reminder];
  if (style.type !== 'anime' || written.test(style.description)) return [];
  return ['作品的画风描述没有写明是二维还是三维，模型可能会自己选'];
}

/** 只看拼好的文字，不看它是怎么拼的，所以拼接出错也能查出来。 */
export function checkPrompt(
  spec: PromptSpec,
  segment: SegmentSnapshot,
  request: VideoRequest,
  voices: readonly VoiceSample[] = [],
): string[] {
  const problems: string[] = [];
  const { prompt, materials, durationSeconds } = request;
  const process = prompt.slice(prompt.indexOf(spec.processHeading));

  let from = 0;
  for (const line of segment.shots.flatMap((shot) => shot.lines)) {
    const quoted = quoteOf(spec, line.text);
    const at = process.indexOf(quoted, from);
    if (at === -1) problems.push(`提示词里缺少这句台词，或者先后不对：${line.text}`);
    else from = at + quoted.length;
  }

  const { shotTime } = spec;
  const spans =
    typeof shotTime === 'function'
      ? shotTime(process)
      : [...process.matchAll(shotTime)].map((match) => ({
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

  const withoutLines = removeLines(spec, segment, prompt);
  // 原样留在成片里的录音没有编号。
  const countOf = (kind: 'image' | 'audio' | 'video') =>
    materials.filter((one) => one.kind === kind && !(one.kind === 'audio' && one.locked)).length;
  const numbersOf = (mark: string) =>
    new Set(
      [...withoutLines.matchAll(new RegExp(`${mark}(\\d+)`, 'g'))].map((match) => Number(match[1])),
    );
  const kinds = spec.sharedNumbers
    ? [
        {
          name: '素材',
          mark: spec.marks.image,
          others: spec.otherMarks?.image ?? [],
          count: materials.filter(
            (one) => one.kind === 'image' || (one.kind === 'audio' && one.clips),
          ).length,
        },
      ]
    : (['image', 'audio'] as const).map((kind) => ({
        name: kind === 'image' ? '图片' : '音频',
        mark: spec.marks[kind],
        others: spec.otherMarks?.[kind] ?? [],
        count: countOf(kind),
      }));
  if (spec.marks.video) {
    kinds.push({ name: '视频', mark: spec.marks.video, others: [], count: countOf('video') });
  }
  for (const { others, count } of kinds) {
    // 系统只用一种写法。别的写法都是人写的，编号不存在时同样要说明。
    for (const mark of others) {
      const unknown = [...numbersOf(mark)].filter((number) => number < 1 || number > count);
      problems.push(...unknown.flatMap((number) => findWritten(segment, `${mark}${number}`)));
    }
  }
  for (const { name, mark, count } of kinds) {
    const mentioned = numbersOf(mark);
    const expected = Array.from({ length: count }, (_, index) => index + 1);
    const unknown = [...mentioned].filter((number) => !expected.includes(number));
    const written = unknown.flatMap((number) =>
      findWritten(segment, `${mark}${number}${spec.marks.end ?? ''}`),
    );
    problems.push(...written);
    // 多出来的编号都是用户写的，上面已经说明在哪里，不用再笼统地说一遍。
    const explained = unknown.length > 0 && written.length >= unknown.length;
    if (!expected.every((number) => mentioned.has(number)) || (unknown.length > 0 && !explained)) {
      problems.push(`提示词里的${name}编号和实际发送的对不上`);
    }
  }

  // 没有锁住声音时，剩下的每一个中文字都会被念出来。
  const isLocked = materials.some((one) => one.kind === 'audio' && !one.voice);
  if (spec.locksSilence && !isLocked) {
    // 本来就要念的台词除外。
    const foreign = findForeign(withoutLines);
    if (foreign.length > 0) {
      const shown = foreign.slice(0, 3).join('”“');
      problems.push(`提示词里还有英文以外的文字“${shown}”，模型会念出来。这是程序的问题，请反馈`);
    }
  }

  const leaked = findLeakedNames(spec, segment, withoutLines, voices);
  if (leaked.length > 0) problems.push(`提示词里漏进了角色名：${leaked.join('、')}`);
  return problems;
}

/** 用户在哪些文字里自己写了这个素材编号。 */
function findWritten(segment: SegmentSnapshot, ref: string): string[] {
  const found: string[] = [];
  mapTexts(segment, (text, { where }) => {
    if (new RegExp(`${ref}(?!\\d)`).test(text)) {
      found.push(`${where}里写了“${ref}”：${text}。素材编号由系统填写，这一次没有这个编号，请删掉`);
    }
    return text;
  });
  return found;
}

/** 台词原文里可以有角色名，检查其他文字时先去掉。 */
const removeLines = (spec: PromptSpec, { shots }: SegmentSnapshot, prompt: string) =>
  shots
    .flatMap((shot) => shot.lines)
    .reduce((rest, line) => rest.replaceAll(quoteOf(spec, line.text), ''), prompt);
const quoteOf = (spec: PromptSpec, text: string) => (spec.quote ?? quote)(text);

/**
 * 出场角色的名字有没有漏进提示词。身份换成换行再找，免得前后的字连成一个名字。名字可能恰好是模板里的字，例如“明”，所以要和模板比较：
 * 把用户填写的文字都换成占位符再拼一次，得到的就是模板。
 */
function findLeakedNames(
  spec: PromptSpec,
  segment: SegmentSnapshot,
  prompt: string,
  voices: readonly VoiceSample[],
): string[] {
  const blank = mapTexts(segment, () => '□');
  const timeline = scheduleLines(blank.shots);
  const hasLines = segment.shots.some((shot) => shot.lines.length > 0);
  const { images } = chooseImages(spec, segment);
  const previz = describePreviz(spec, blank);
  const isHeard =
    !hasLines && spec.readsEnglish === true && pickEnglish(segment).missing.length === 0;
  const template = removeLines(
    spec,
    segment,
    spec.write({
      ...{ segment: blank, timeline, images, voices: [...voices] },
      ...{ previz, hasLines, isHeard, isSpoken: isSpokenBy(segment) },
    }),
  );
  const present = new Set(segment.characters.map(({ characterId }) => characterId));
  const count = (text: string) => {
    const counts = new Map<string, number>();
    for (const { name, characterId } of findNames(text.replace(/人物\d+/g, '\n'), segment.names)) {
      if (!characterId || !present.has(characterId)) continue;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  };
  const allowed = count(template);
  return [...count(prompt)]
    .filter(([name, times]) => times > (allowed.get(name) ?? 0))
    .map(([name]) => name);
}
