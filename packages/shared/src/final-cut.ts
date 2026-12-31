import { z } from 'zod';
import { layBeds } from './bed.ts';
import {
  breakCaption,
  CAPTION_PLACES,
  CAPTION_SIZES,
  type CaptionPlace,
  type CaptionSize,
  captionWidth,
} from './caption.ts';
import { levelAt } from './level.ts';
import { LINE_TEXT_MAX_LENGTH } from './shots.ts';
import { saveIdSchema, textSchema, versionSchema } from './text.ts';
import {
  type EpisodeTimeline,
  type LevelPoint,
  layOutShots,
  placeSpoken,
  playsVideo,
  type ShotTiming,
  type SpokenShot,
  type TimelinePicture,
  type TimelineShot,
  type TimeSpan,
} from './timeline.ts';

/*
 * 成片：把选好的镜头排成一集，裁掉开头结尾，加上字幕和音乐。
 *
 * planFinal 把时间表和主人的设置算成一份计划，写明每一刻看到什么、听到什么。预览和导出都只照它做，自己不再算，
 * 所以看到的就是导出来的。
 */

/** 裁切每次最少这么多，和镜头的时长一样最多一位小数。 */
export const TRIM_STEP_MS = 100;
/** 没有台词的镜头，裁完至少还剩这么长。 */
export const SHOT_MIN_MS = 500;
/** 画面从黑渐渐出来，或者渐渐变黑，用多久。 */
export const FADE_MS = 1000;
/** 音乐结尾渐弱用多久。 */
export const MUSIC_FADE_MS = 3000;

/** 上传的背景音乐。先统一转成 WAV 再保存。 */
export const MUSIC_LIMITS = { maxBytes: 100 * 1024 * 1024, minMs: 1000, maxMs: 10 * 60_000 };
export const MUSIC_NAME_MAX_LENGTH = 100;
/** 每部作品最多留几段。 */
export const MUSICS_MAX = 50;

const ms = z
  .int()
  .min(0)
  .max(24 * 60 * 60_000);
const shotCutSchema = z
  .strictObject({
    shotId: z.uuid(),
    /** 是看着哪个候选裁的。换了候选，画面不一样，就不再用；换回来还在。 */
    jobId: z.uuid(),
    headMs: ms.multipleOf(TRIM_STEP_MS),
    tailMs: ms.multipleOf(TRIM_STEP_MS),
    /**
     * 放不放视频自己的声音，例如雨声、打斗声。有台词的，配音照放，再叠上它。null 是照平常的：没有台词、里面也没有人说
     * 话的才放，见 Ambience。
     */
    ownSound: z.boolean().nullable(),
    /**
     * 放不放补的现场声，和看着的是哪一条声音（picture.fieldId）。重新补了一条，就不再用，要重新听过。不写是照平常的：里面
     * 没有人说话的才放。
     */
    fieldSound: z.boolean().optional(),
    fieldId: z.uuid().optional(),
  })
  .refine(
    ({ fieldSound, fieldId }) => (fieldSound === undefined) === (fieldId === undefined),
    '选现场声放不放时，要写明是哪一条',
  );
export type ShotCut = z.infer<typeof shotCutSchema>;
/** 什么都没有改过，不用记。 */
export const isPlainCut = ({ headMs, tailMs, ownSound, fieldSound }: ShotCut) =>
  headMs === 0 && tailMs === 0 && ownSound === null && fieldSound === undefined;

const voiceChoiceSchema = z
  .strictObject({
    /** 哪个视频。合成一段的几个镜头用同一个，声音是连着的，所以一起选。换了候选就不再用；换回来还在。 */
    jobId: z.uuid(),
    /**
     * video 只放视频自己的声音，files 只放我们的录音，revoiced 放照标准音重说的。没有写的由程序认：重说的核对过没有问题
     * 就放它。
     */
    use: z.enum(['video', 'files', 'revoiced']),
    /** 选重说的时候，听的是哪一条（picture.revoiced）。重新说了一条，就要重新听过。 */
    soundId: z.uuid().optional(),
    /**
     * 放视频自己的声音时，每一句几时开口、几时说完，从视频的开头算起，字幕照着它。text 是选的时候这一句的字：之后改了
     * 台词，视频里说的就不是它了，不再用。
     */
    lines: z
      .array(
        z.strictObject({
          lineId: z.uuid(),
          text: textSchema().max(LINE_TEXT_MAX_LENGTH),
          startMs: ms,
          endMs: ms,
        }),
      )
      .max(200)
      .refine(
        (lines) =>
          lines.every(
            ({ startMs, endMs }, index) =>
              endMs - startMs >= SPOKEN_MIN_MS && startMs >= (lines[index - 1]?.endMs ?? 0),
          ),
        '每一句要先开口再说完，后一句要在前一句说完之后',
      ),
  })
  .refine(
    ({ use, soundId }) => (use === 'revoiced') === (soundId !== undefined),
    '选重说的声音时，要写明是哪一条',
  );
export type VoiceChoice = z.infer<typeof voiceChoiceSchema>;
/** 一句话至少这么长。 */
export const SPOKEN_MIN_MS = 100;

const finalFields = {
  captions: z.strictObject({
    shown: z.boolean(),
    size: z.enum(CAPTION_SIZES),
    place: z.enum(CAPTION_PLACES),
  }),
  /** 没有音乐时为 null。 */
  music: z
    .strictObject({
      musicId: z.uuid(),
      /** 从音乐的哪里开始放。 */
      fromMs: ms,
      /** 0 到 100。 */
      volume: z.int().min(0).max(100),
      /** 有人说话时自动变小。 */
      ducks: z.boolean(),
      /** 结尾渐弱。 */
      fadesOut: z.boolean(),
    })
    .nullable(),
  /** 视频自己的声音放多响，0 到 100。0 是都不放。台词就是视频里说的那些，不归它管。 */
  ownSoundVolume: z.int().min(0).max(100),
  /** 补的现场声和地点的环境声各放多响，0 到 100。0 是都不放。 */
  fieldSoundVolume: z.int().min(0).max(100),
  bedVolume: z.int().min(0).max(100),
  /** 开头从黑渐渐出来，结尾渐渐变黑。 */
  fadesIn: z.boolean(),
  fadesOut: z.boolean(),
  /** 左上角标明“AI 生成”。 */
  labeled: z.boolean(),
  /** 只写动过的镜头。 */
  shots: z.array(shotCutSchema).max(3000, '裁过的镜头太多'),
  /** 只写主人自己选过的视频。 */
  voices: z.array(voiceChoiceSchema).max(3000, '选过声音的视频太多'),
};
export interface FinalSettings {
  captions: { shown: boolean; size: CaptionSize; place: CaptionPlace };
  music: {
    musicId: string;
    fromMs: number;
    volume: number;
    ducks: boolean;
    fadesOut: boolean;
  } | null;
  ownSoundVolume: number;
  fieldSoundVolume: number;
  bedVolume: number;
  fadesIn: boolean;
  fadesOut: boolean;
  labeled: boolean;
  shots: ShotCut[];
  voices: VoiceChoice[];
}
export const DEFAULT_FINAL_SETTINGS: FinalSettings = {
  captions: { shown: true, size: 'medium', place: 'low' },
  music: null,
  // 打斗声和配音差不多一样响，压低四分贝多，不会比说话还响。
  ownSoundVolume: 60,
  // 环境声存的时候已经统一成很轻的，照原样放；现场声比配音低一点点就好。
  fieldSoundVolume: 90,
  bedVolume: 100,
  fadesIn: false,
  fadesOut: false,
  labeled: true,
  shots: [],
  voices: [],
};
/** 刚选好一段音乐时的样子。 */
export const DEFAULT_MUSIC = { fromMs: 0, volume: 40, ducks: true, fadesOut: true };

/** 一集的成片设置。还没有改过时是默认的，version 为 1。 */
export interface FinalCut extends FinalSettings {
  episodeId: string;
  version: number;
  saveId: string;
}
export const finalCutChangesSchema = z
  .strictObject({
    version: versionSchema,
    saveId: saveIdSchema,
    ...z.object(finalFields).partial().shape,
  })
  .refine((input) => Object.keys(input).length > 2, '没有要修改的内容');
export type FinalCutChanges = z.input<typeof finalCutChangesSchema>;

export interface Music {
  id: string;
  name: string;
  mediaId: string;
  durationMs: number;
}
export const musicUploadQuerySchema = z.strictObject({
  requestId: z.uuid(),
  name: textSchema().min(1, '请写音乐的名字').max(MUSIC_NAME_MAX_LENGTH),
});

/** 成片页要的全部内容。timeline 没有裁过，页面照着正在改的设置算。 */
export interface FinalView {
  cut: FinalCut;
  /** 照保存好的设置，现在导出的会是哪一份。提交导出时带上，对不上就说明别处改过。 */
  fingerprint: string;
  timeline: EpisodeTimeline;
  musics: Music[];
}

// ---- 声音用哪里的 ----

/** 主人给这个镜头现在的视频选过什么声音，没有时为 undefined。 */
export const voiceChoiceOf = (voices: readonly VoiceChoice[], { picture }: TimelineShot) =>
  picture.kind === 'video' ? voices.find(({ jobId }) => jobId === picture.jobId) : undefined;

/** 用同一个视频的几个镜头，按先后。 */
export const sharingVideo = (shots: readonly TimelineShot[], jobId: string) =>
  shots.filter(({ picture }) => picture.kind === 'video' && picture.jobId === jobId);

/** 刚选“放视频自己的声音”时，每一句几时说：用估出来的，理好先后。shots 是用这个视频的全部镜头。 */
export function suggestTimes(shots: readonly TimelineShot[]): VoiceChoice['lines'] {
  const lines = shots.flatMap((shot) => shot.lines);
  const [first] = shots;
  const videoMs = first?.picture.kind === 'video' ? first.picture.videoMs : 0;
  let earliest = 0;
  return lines.map(({ lineId, text, inVideo }, index) => {
    // 后面每一句都要留得下。
    const latest = videoMs - (lines.length - index) * SPOKEN_MIN_MS;
    const startMs = Math.max(0, earliest, Math.min(latest, Math.round(inVideo?.startMs ?? 0)));
    const endMs = Math.max(
      startMs + SPOKEN_MIN_MS,
      Math.min(latest + SPOKEN_MIN_MS, Math.round(inVideo?.endMs ?? 0)),
    );
    earliest = endMs;
    return { lineId, text, startMs, endMs };
  });
}

/**
 * 选了只放视频自己的声音，却没有用上：选过之后台词加减过、改过字，或者镜头改长了接不上；写的时间超过视频的也不用。shot 是 applyVoices 之后的。
 */
export function hasUnusedVoice(voices: readonly VoiceChoice[], shot: TimelineShot): boolean {
  const choice = voiceChoiceOf(voices, shot);
  if (shot.lines.length === 0 || !choice) return false;
  if (choice.use === 'video') return shot.voice !== 'chosen';
  return isCurrentRevoice(choice, shot) && shot.voice !== 'revoiced';
}

/** 主人选的正是现在这一条重说的。 */
const isCurrentRevoice = ({ use, soundId }: VoiceChoice, { picture }: TimelineShot) =>
  use === 'revoiced' && picture.kind === 'video' && picture.revoiced?.soundId === soundId;

/**
 * 照主人选的换声音。台词的时间变了，念不完时延长的也跟着变，所以后面的镜头会往前或者往后移。timeline 是没有裁过的，
 * 声音由 voiceOf 认。
 */
export function applyVoices(
  timeline: EpisodeTimeline,
  voices: readonly VoiceChoice[],
): EpisodeTimeline {
  const choices = new Map<string, Heard | null>();
  for (const choice of voices) {
    if (choice.use === 'revoiced') continue;
    const spoken =
      choice.use === 'video' &&
      placeChosen(
        sharingVideo(timeline.shots, choice.jobId),
        choice.lines,
        ({ ownSoundId }) => ownSoundId !== null,
      );
    if (spoken) choices.set(choice.jobId, { voice: 'chosen', spoken });
    else if (choice.use === 'files') choices.set(choice.jobId, null);
  }
  // 照标准音重说的，核对过没有问题的自动放；有问题的，主人听过、选了这一条才放。
  for (const shot of timeline.shots) {
    if (shot.picture.kind !== 'video' || !shot.picture.revoiced) continue;
    const { jobId, revoiced } = shot.picture;
    const choice = voiceChoiceOf(voices, shot);
    // 有一句没有配音，就没有别的声音能放：有问题也先放着，由 final-words.ts 写明要听。
    const isOnly = sharingVideo(timeline.shots, jobId).some(({ lines }) =>
      lines.some(({ speech }) => speech === null),
    );
    const isWanted =
      choice && choice.use !== 'revoiced' ? false : revoiced.verdict === 'ok' || isOnly;
    if (choices.has(jobId) || !(isWanted || (choice && isCurrentRevoice(choice, shot)))) continue;
    const spoken = placeChosen(sharingVideo(timeline.shots, jobId), revoiced.lines, () => true);
    if (spoken) choices.set(jobId, { voice: 'revoiced', spoken });
  }
  if (choices.size === 0) return timeline;
  let next = 0;
  const shots = timeline.shots.map((shot): TimelineShot => {
    const startMs = next;
    const changed = shot.picture.kind === 'video' && changeVoice(shot, shot.picture, choices);
    const moved = changed || shot;
    next = startMs + moved.endMs - moved.startMs;
    return moveShot(moved, startMs - moved.startMs);
  });
  return withShots(timeline, shots);
}

/** 放视频里的声音，台词各在什么时候。只放我们的录音的写成 null。 */
interface Heard {
  voice: 'chosen' | 'revoiced';
  spoken: ReadonlyMap<string, SpokenShot>;
}

/** 写好的时间，换成每个镜头自己的。用不上时为 null，例如之后改过台词。 */
function placeChosen(
  shots: readonly TimelineShot[],
  lines: VoiceChoice['lines'],
  hasSound: (picture: Extract<TimelinePicture, { kind: 'video' }>) => boolean,
): Map<string, SpokenShot> | null {
  const now = shots.flatMap((shot) => shot.lines);
  const videoMs = shots[0]?.picture.kind === 'video' ? shots[0].picture.videoMs : 0;
  const fits =
    now.length > 0 &&
    now.length === lines.length &&
    (lines.at(-1)?.endMs ?? 0) <= videoMs &&
    now.every(({ lineId, text }, at) => lines[at]?.lineId === lineId && lines[at]?.text === text);
  if (!fits) return null;
  let at = 0;
  return placeSpoken(
    shots.flatMap(({ shotId, startMs, endMs, extendedMs, picture, lines: own }) => {
      if (picture.kind !== 'video' || !hasSound(picture)) return [];
      const spans = lines.slice(at, at + own.length);
      at += own.length;
      const isLast = picture.ownToMs === picture.videoMs;
      return [
        {
          ...{ id: shotId, durationMs: endMs - startMs - extendedMs, fromMs: picture.fromMs },
          toMs: isLast ? Number.POSITIVE_INFINITY : picture.ownToMs,
          lines: spans,
        },
      ];
    }),
  );
}

function changeVoice(
  shot: TimelineShot,
  picture: Extract<TimelinePicture, { kind: 'video' }>,
  choices: ReadonlyMap<string, Heard | null>,
): TimelineShot | null {
  const choice = choices.get(picture.jobId);
  const spoken = choice?.spoken;
  if (choice === undefined || (spoken && !spoken.has(shot.shotId))) return null;
  // 本来就放我们的录音时，口型对不对得上照原来的说。
  if (!spoken && !playsVideo(shot.voice)) return null;
  const [timing] = layOutShots([
    {
      durationMs: shot.endMs - shot.startMs - shot.extendedMs,
      spoken: spoken?.get(shot.shotId),
      lines: shot.lines.map(({ recordedMs, pauseMs }) => ({ durationMs: recordedMs, pauseMs })),
    },
  ]);
  const { lines, ...times } = timing as ShotTiming;
  return {
    ...shot,
    ...times,
    voice: choice?.voice ?? 'files',
    hasExtraSound: false,
    lines: shot.lines.map((line, index) => ({ ...line, ...lines[index] })),
    picture: {
      ...picture,
      toMs: Math.min(picture.ownToMs, picture.fromMs + times.endMs - times.startMs),
      soundId:
        choice === null
          ? null
          : choice.voice === 'revoiced'
            ? (picture.revoiced?.soundId ?? null)
            : picture.ownSoundId,
    },
  };
}

const moveSpan = (one: TimeSpan, byMs: number) => ({
  startMs: one.startMs + byMs,
  endMs: one.endMs + byMs,
});
const moveShot = (shot: TimelineShot, byMs: number): TimelineShot => ({
  ...shot,
  ...moveSpan(shot, byMs),
  lines: shot.lines.map((line) => ({ ...line, ...moveSpan(line, byMs) })),
});

/** 换上镜头，场和整集的时间跟着变。 */
const withShots = (timeline: EpisodeTimeline, shots: TimelineShot[]): EpisodeTimeline => ({
  ...timeline,
  shots,
  scenes: timeline.scenes.flatMap((scene) => {
    const own = shots.filter(({ sceneId }) => sceneId === scene.sceneId);
    const [first, last] = [own[0], own.at(-1)];
    return first && last ? [{ ...scene, startMs: first.startMs, endMs: last.endMs }] : [];
  }),
  durationMs: shots.at(-1)?.endMs ?? 0,
});

// ---- 裁切 ----

/** 一个镜头最多能裁多少。两头加起来不能超过 totalMs。 */
export interface TrimLimits {
  headMs: number;
  tailMs: number;
  totalMs: number;
}

const floorStep = (value: number) => Math.max(0, Math.floor(value / TRIM_STEP_MS) * TRIM_STEP_MS);

/**
 * 第 index 个镜头最多能裁多少：不能裁到台词。前一个镜头的话可能说到这里才说完，这里的话也可能说到下一个镜头里
 * 去，所以前后的也看。
 */
export function trimLimits(shots: readonly TimelineShot[], index: number): TrimLimits {
  const shot = shots[index];
  if (!shot) return { headMs: 0, tailMs: 0, totalMs: 0 };
  const { startMs, endMs } = shot;
  const inside = shots
    .slice(Math.max(0, index - 1), index + 2)
    .flatMap(({ lines }) => lines)
    .filter((line) => line.startMs < endMs && line.endMs > startMs);
  const totalMs = floorStep(endMs - startMs - SHOT_MIN_MS);
  if (inside.length === 0) return { headMs: totalMs, tailMs: totalMs, totalMs };
  return {
    headMs: Math.min(totalMs, floorStep(Math.min(...inside.map((line) => line.startMs)) - startMs)),
    tailMs: Math.min(totalMs, floorStep(endMs - Math.max(...inside.map((line) => line.endMs)))),
    totalMs,
  };
}

/** 照上限收紧。台词变长之后，以前裁的可能就太多了。 */
export function limitTrim(
  { headMs, tailMs }: Pick<ShotCut, 'headMs' | 'tailMs'>,
  limits: TrimLimits,
): { headMs: number; tailMs: number } {
  const head = Math.min(headMs, limits.headMs);
  return { headMs: head, tailMs: Math.min(tailMs, limits.tailMs, limits.totalMs - head) };
}

/** 主人对这个镜头现在这个候选改过什么，没有时为 undefined。 */
export const shotCutOf = (cuts: readonly ShotCut[], { shotId, picture }: TimelineShot) =>
  picture.kind === 'video'
    ? cuts.find((one) => one.shotId === shotId && one.jobId === picture.jobId)
    : undefined;

/**
 * 换了候选，原来那个候选上的裁切就没有用上，要说一声。换回去还在，所以留着。已经给现在这个候选改过的不用说。
 */
export function unusedCutOf(cuts: readonly ShotCut[], shot: TimelineShot): ShotCut | undefined {
  if (shot.picture.kind !== 'video' || shotCutOf(cuts, shot)) return undefined;
  return cuts.findLast(({ shotId }) => shotId === shot.shotId);
}

/** 照主人的设置换声音，再裁掉开头结尾。 */
export const applyFinal = (
  timeline: EpisodeTimeline,
  { voices, shots, ...volumes }: Pick<FinalSettings, 'voices' | 'shots' | keyof SoundVolumes>,
): EpisodeTimeline => {
  const cut = applyCuts(applyVoices(timeline, voices), shots, volumes);
  const bedPasses = layBeds(cut, volumes.bedVolume);
  return bedPasses.length > 0 ? { ...cut, bedPasses } : cut;
};

export type SoundVolumes = Pick<FinalSettings, 'ownSoundVolume' | 'fieldSoundVolume' | 'bedVolume'>;

/** 裁掉每个镜头的开头结尾，后面的跟着往前移；要放视频自己的声音的，也在这里加上。 */
export function applyCuts(
  timeline: EpisodeTimeline,
  cuts: readonly ShotCut[],
  { ownSoundVolume, fieldSoundVolume }: Omit<SoundVolumes, 'bedVolume'> = DEFAULT_FINAL_SETTINGS,
): EpisodeTimeline {
  let removedMs = 0;
  const shots = timeline.shots.map((shot, index): TimelineShot => {
    const cut = shotCutOf(cuts, shot);
    const { headMs, tailMs } = cut
      ? limitTrim(cut, trimLimits(timeline.shots, index))
      : { headMs: 0, tailMs: 0 };
    const startMs = shot.startMs - removedMs;
    removedMs += headMs;
    // 画面往前移了多少，台词就往前移多少，口型不会错开。
    const lines = shot.lines.map((line) => ({ ...line, ...moveSpan(line, -removedMs) }));
    const endMs = shot.endMs - removedMs - tailMs;
    removedMs += tailMs;
    const picture = cutPicture(shot, headMs, endMs - startMs);
    const moved = withField({ ...shot, startMs, endMs, lines, picture }, cut, fieldSoundVolume);
    return withOwnSound(moved, cut, ownSoundVolume);
  });
  return withShots(timeline, shots);
}

/** 至少留下一帧，后面停在它上面。视频可能只有 12 帧，声音也可能比画面长一点，所以留得比一帧长。 */
const LAST_FRAME_MS = 100;

function cutPicture(
  { picture }: TimelineShot,
  headMs: number,
  lengthMs: number,
): TimelineShot['picture'] {
  if (picture.kind !== 'video') return picture;
  const fromMs = Math.min(
    picture.fromMs + headMs,
    Math.max(picture.fromMs, picture.toMs - LAST_FRAME_MS),
  );
  return {
    ...picture,
    fromMs,
    toMs: Math.min(picture.toMs, fromMs + lengthMs),
  };
}

/** 主人选过的照他的，没有选过的只放里面没有人说话的。 */
export const playsOwnSound = (
  { picture }: Pick<TimelineShot, 'picture'>,
  cut: Pick<ShotCut, 'ownSound'> | undefined,
): boolean =>
  picture.kind === 'video' &&
  picture.ownSoundId !== null &&
  (cut?.ownSound ?? picture.ambience === 'clear');

/** 把这几个镜头的声音都放出来。裁过的还是那样裁。 */
export function playSounds(cuts: readonly ShotCut[], shots: readonly TimelineShot[]): ShotCut[] {
  const chosen = shots.flatMap((shot): ShotCut[] => {
    if (shot.picture.kind !== 'video') return [];
    const plain = { shotId: shot.shotId, jobId: shot.picture.jobId, headMs: 0, tailMs: 0 };
    return [{ ...plain, ...shotCutOf(cuts, shot), ownSound: true }];
  });
  const isChosen = (cut: ShotCut) =>
    chosen.some(({ shotId, jobId }) => cut.shotId === shotId && cut.jobId === jobId);
  return [...cuts.filter((cut) => !isChosen(cut)), ...chosen];
}

/** 要放视频自己的声音的，加上它。台词已经在放它的，不用再加。 */
export function withOwnSound(
  shot: TimelineShot,
  cut: ShotCut | undefined,
  volume: number,
): TimelineShot {
  const { picture } = shot;
  if (picture.kind !== 'video' || picture.soundId || volume === 0 || !playsOwnSound(shot, cut)) {
    return shot;
  }
  const level = volume < 100 ? { soundLevel: volume / 100 } : {};
  return { ...shot, picture: { ...picture, soundId: picture.ownSoundId, ...level } };
}

/** 主人对现在这一条现场声选过放不放。没有选过、选的是以前那一条的为 undefined。 */
export const fieldChoiceOf = (
  { picture }: Pick<TimelineShot, 'picture'>,
  cut: Pick<ShotCut, 'fieldSound' | 'fieldId'> | undefined,
): boolean | undefined =>
  picture.kind === 'video' && picture.fieldId && cut?.fieldId === picture.fieldId
    ? cut.fieldSound
    : undefined;

/** 换成放或者不放。选得和平常一样的不用记。 */
export function chooseField(
  shot: Pick<TimelineShot, 'picture'>,
  { fieldSound, fieldId, ...cut }: ShotCut,
  on: boolean,
): ShotCut {
  const { picture } = shot;
  if (picture.kind !== 'video' || !picture.fieldId || on === playsField(shot, undefined))
    return cut;
  return { ...cut, fieldSound: on, fieldId: picture.fieldId };
}

/** 主人选过的照他的，没有选过的只放里面没有人说话的。 */
export const playsField = (
  shot: Pick<TimelineShot, 'picture'>,
  cut: Pick<ShotCut, 'fieldSound' | 'fieldId'> | undefined,
): boolean =>
  shot.picture.kind === 'video' &&
  shot.picture.fieldId !== undefined &&
  (fieldChoiceOf(shot, cut) ?? !shot.picture.fieldTalks);

/** 补的现场声放多响。不放的去掉。 */
function withField(shot: TimelineShot, cut: ShotCut | undefined, volume: number): TimelineShot {
  const { picture } = shot;
  if (picture.kind !== 'video' || !picture.fieldId) return shot;
  const { fieldId, fieldTalks, fieldLevel, ...rest } = picture;
  // 重说的里面已经有现场声，再叠一层就响两遍。
  if (volume === 0 || shot.voice === 'revoiced' || !playsField(shot, cut)) {
    return { ...shot, picture: rest };
  }
  return { ...shot, picture: { ...rest, fieldId, fieldLevel: volume / 100 } };
}

/** 有视频，放到它时却什么都听不到，只剩背景音乐。shot 是加过视频自己的声音的。模拟的另外写明，不算。 */
export const isQuiet = (
  { shotId, lines, picture }: TimelineShot,
  bedPasses: EpisodeTimeline['bedPasses'] = [],
): boolean =>
  lines.length === 0 &&
  picture.kind === 'video' &&
  !picture.simulated &&
  !picture.soundId &&
  !picture.fieldId &&
  !bedPasses.some(({ shotIds }) => shotIds.includes(shotId));

// ---- 计划 ----

/** 一条字幕。 */
export interface FinalCaption extends TimeSpan {
  key: string;
  lines: string[];
}

export interface FinalMusic extends TimeSpan {
  mediaId: string;
  /** 从音乐的哪里开始放。 */
  fromMs: number;
  levels: LevelPoint[];
}

/** 从头到尾每一刻看到什么、听到什么。时间都从整集的开头算起。 */
export interface FinalPlan {
  timeline: EpisodeTimeline;
  /** 不显示字幕时是空的。 */
  captions: FinalCaption[];
  captionStyle: { size: CaptionSize; place: CaptionPlace };
  music: FinalMusic | null;
  /** 画面有多亮的折线，0 是全黑。一直是亮的时为空。 */
  brightness: LevelPoint[];
  labeled: boolean;
}

/** timeline 是没有裁过的。 */
export function planFinal(
  timeline: EpisodeTimeline,
  settings: FinalSettings,
  musics: readonly Music[],
): FinalPlan {
  const trimmed = applyFinal(timeline, settings);
  const { shown, ...captionStyle } = settings.captions;
  return {
    timeline: trimmed,
    captions: shown ? captionsOf(trimmed, captionStyle.size) : [],
    captionStyle,
    music: musicOf(trimmed, settings.music, musics),
    brightness: brightnessOf(trimmed.durationMs, settings),
    labeled: settings.labeled,
  };
}

/** 全部字幕，按先后，不会重叠。导出 SRT 也用它。 */
export function captionsOf(
  { aspectRatio, shots }: Pick<EpisodeTimeline, 'aspectRatio' | 'shots'>,
  size: CaptionSize,
): FinalCaption[] {
  const width = captionWidth(aspectRatio, size);
  return shots.flatMap(({ lines }) =>
    lines.flatMap(({ lineId, text, startMs, endMs }) => {
      let from = startMs;
      return breakCaption(text, width).map(({ lines: rows, share }, index, all) => {
        const isLast = index === all.length - 1;
        const to = isLast ? endMs : Math.round(from + (endMs - startMs) * share);
        const caption = { key: `${lineId}:${index}`, lines: rows, startMs: from, endMs: to };
        from = to;
        return caption;
      });
    }),
  );
}

export const captionAt = (captions: readonly FinalCaption[], atMs: number) =>
  captions.find(({ startMs, endMs }) => startMs <= atMs && atMs < endMs);

/** 有人说话时，音乐降到原来的几分之几，约 12 分贝。 */
const DUCKED = 0.25;
/** 开口之前这么久开始变小，说完之后用这么久慢慢回来。 */
const DUCK_MS = 250;
const RETURN_MS = 600;
/** 两句话隔得不远时不回来，一会儿大一会儿小更难受。 */
const DUCK_GAP_MS = 1500;
/** 两条折线相乘就不是直线了，渐弱时隔这么久取一个点，听不出差别。 */
const FADE_STEP_MS = 100;

function musicOf(
  { durationMs, shots }: EpisodeTimeline,
  settings: FinalSettings['music'],
  musics: readonly Music[],
): FinalMusic | null {
  const music = musics.find(({ id }) => id === settings?.musicId);
  if (!settings || !music || durationMs === 0) return null;
  const { fromMs, volume, ducks, fadesOut } = settings;
  // 音乐不够长时放完就没有了，不重复，页面上会写明。
  const endMs = Math.min(durationMs, music.durationMs - fromMs);
  if (endMs <= 0) return null;

  const duck: LevelPoint[] = [];
  if (ducks) {
    // 没有声音的台词不用让。
    const spoken = shots
      .flatMap(({ lines, voice }) => (playsVideo(voice) ? lines : lines.filter((l) => l.speech)))
      .toSorted((a, b) => a.startMs - b.startMs);
    const spans: TimeSpan[] = [];
    for (const { startMs, endMs: to } of spoken) {
      const last = spans.at(-1);
      if (last && startMs - last.endMs < DUCK_GAP_MS) last.endMs = Math.max(last.endMs, to);
      else spans.push({ startMs, endMs: to });
    }
    for (const span of spans) {
      duck.push({ atMs: span.startMs - DUCK_MS, level: 1 }, { atMs: span.startMs, level: DUCKED });
      duck.push({ atMs: span.endMs, level: DUCKED }, { atMs: span.endMs + RETURN_MS, level: 1 });
    }
  }
  const fadeMs = Math.min(MUSIC_FADE_MS, endMs / 2);
  const fade: LevelPoint[] = fadesOut
    ? [
        { atMs: endMs - fadeMs, level: 1 },
        { atMs: endMs, level: 0 },
      ]
    : [];
  const steps = fadesOut
    ? Array.from({ length: Math.floor(fadeMs / FADE_STEP_MS) }, (_, i) => endMs - i * FADE_STEP_MS)
    : [];
  const times = [
    0,
    endMs,
    ...duck.map(({ atMs }) => atMs),
    ...fade.map(({ atMs }) => atMs),
    ...steps,
  ];
  const levels = [...new Set(times.map(Math.round))]
    .filter((atMs) => atMs >= 0 && atMs <= endMs)
    .sort((a, b) => a - b)
    .map((atMs) => ({
      atMs,
      level: round((volume / 100) * levelAt(duck, atMs) * levelAt(fade, atMs)),
    }));
  return { mediaId: music.mediaId, fromMs, startMs: 0, endMs, levels };
}

const round = (level: number) => Math.round(level * 10_000) / 10_000;

function brightnessOf(
  durationMs: number,
  { fadesIn, fadesOut }: Pick<FinalSettings, 'fadesIn' | 'fadesOut'>,
): LevelPoint[] {
  if (durationMs === 0 || !(fadesIn || fadesOut)) return [];
  const fadeMs = Math.min(FADE_MS, durationMs / 2);
  return [
    ...(fadesIn
      ? [
          { atMs: 0, level: 0 },
          { atMs: fadeMs, level: 1 },
        ]
      : []),
    ...(fadesOut
      ? [
          { atMs: durationMs - fadeMs, level: 1 },
          { atMs: durationMs, level: 0 },
        ]
      : []),
  ];
}
