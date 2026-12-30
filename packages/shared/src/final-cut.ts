import { z } from 'zod';
import {
  breakCaption,
  CAPTION_PLACES,
  CAPTION_SIZES,
  type CaptionPlace,
  type CaptionSize,
  captionWidth,
} from './caption.ts';
import { saveIdSchema, textSchema, versionSchema } from './text.ts';
import type { EpisodeTimeline, TimelineShot, TimeSpan } from './timeline.ts';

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
const shotCutSchema = z.strictObject({
  shotId: z.uuid(),
  /** 是看着哪个候选裁的。换了候选，画面不一样，就不再用；换回来还在。 */
  jobId: z.uuid(),
  headMs: ms.multipleOf(TRIM_STEP_MS),
  tailMs: ms.multipleOf(TRIM_STEP_MS),
  /** 放视频自己的声音，例如环境声。视频里就是我们的配音时，不用打开也会放。 */
  ownSound: z.boolean(),
});
export type ShotCut = z.infer<typeof shotCutSchema>;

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
  /** 开头从黑渐渐出来，结尾渐渐变黑。 */
  fadesIn: z.boolean(),
  fadesOut: z.boolean(),
  /** 左上角标明“AI 生成”。 */
  labeled: z.boolean(),
  /** 只写动过的镜头。 */
  shots: z.array(shotCutSchema).max(3000, '裁过的镜头太多'),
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
  fadesIn: boolean;
  fadesOut: boolean;
  labeled: boolean;
  shots: ShotCut[];
}
export const DEFAULT_FINAL_SETTINGS: FinalSettings = {
  captions: { shown: true, size: 'medium', place: 'low' },
  music: null,
  fadesIn: false,
  fadesOut: false,
  labeled: true,
  shots: [],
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

/** 裁掉每个镜头的开头结尾，后面的跟着往前移；打开了视频自己的声音的，也在这里换上。 */
export function applyCuts(timeline: EpisodeTimeline, cuts: readonly ShotCut[]): EpisodeTimeline {
  let removedMs = 0;
  const move = (one: TimeSpan, byMs: number) => ({
    startMs: one.startMs - byMs,
    endMs: one.endMs - byMs,
  });
  const shots = timeline.shots.map((shot, index): TimelineShot => {
    const cut = shotCutOf(cuts, shot);
    const { headMs, tailMs } = cut
      ? limitTrim(cut, trimLimits(timeline.shots, index))
      : { headMs: 0, tailMs: 0 };
    const startMs = shot.startMs - removedMs;
    removedMs += headMs;
    // 画面往前移了多少，台词就往前移多少，口型不会错开。
    const lines = shot.lines.map((line) => ({ ...line, ...move(line, removedMs) }));
    const endMs = shot.endMs - removedMs - tailMs;
    removedMs += tailMs;
    return {
      ...shot,
      startMs,
      endMs,
      lines,
      picture: cutPicture(shot, cut, headMs, endMs - startMs),
    };
  });
  return {
    ...timeline,
    shots,
    scenes: timeline.scenes.flatMap((scene) => {
      const own = shots.filter(({ sceneId }) => sceneId === scene.sceneId);
      const [first, last] = [own[0], own.at(-1)];
      return first && last ? [{ ...scene, startMs: first.startMs, endMs: last.endMs }] : [];
    }),
    durationMs: shots.at(-1)?.endMs ?? 0,
  };
}

/** 至少留下一帧，后面停在它上面。视频可能只有 12 帧，声音也可能比画面长一点，所以留得比一帧长。 */
const LAST_FRAME_MS = 100;

function cutPicture(
  { picture }: TimelineShot,
  cut: ShotCut | undefined,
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
    soundId: picture.soundId ?? (cut?.ownSound ? picture.ownSoundId : null),
  };
}

// ---- 计划 ----

/** 一条字幕。 */
export interface FinalCaption extends TimeSpan {
  key: string;
  lines: string[];
}

/** 音量的折线：在 atMs 时是 level，两点之间直线变化。 */
export interface LevelPoint {
  atMs: number;
  /** 0 到 1。 */
  level: number;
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
  const trimmed = applyCuts(timeline, settings.shots);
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
      .flatMap(({ lines, voice }) => (voice === 'video' ? lines : lines.filter((l) => l.speech)))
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

/** 折线在这一刻是多少。没有点时一直是 1；头尾之外的，照最近的那个点。 */
export function levelAt(points: readonly LevelPoint[], atMs: number): number {
  const next = points.findIndex((one) => one.atMs > atMs);
  const after = points[next === -1 ? points.length - 1 : next];
  const before = points[next === -1 ? points.length - 1 : next - 1];
  if (!after) return 1;
  if (!before || before === after) return after.level;
  const progress = (atMs - before.atMs) / (after.atMs - before.atMs);
  return before.level + (after.level - before.level) * progress;
}
