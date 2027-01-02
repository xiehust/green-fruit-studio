import { z } from 'zod';
import { type CaptionPlace, type CaptionSize, FRAME_SIZES } from './caption.ts';
import { clipsOf } from './clips.ts';
import { type Cue, cuesOf } from './cues.ts';
import type { FinalCaption, FinalMusic, FinalPlan } from './final-cut.ts';
import { DEFAULT_FRAME_RATE, type FrameRate, frameAt } from './frames.ts';
import type { LevelPoint, TimelineShot, TimeSpan } from './timeline.ts';
import type { FinalTitle } from './titles.ts';
import type { AspectRatio } from './works.ts';

/*
 * 导出：把成片的计划固定下来，交给后台照着做。
 *
 * ExportPlan 只留做视频要用的，和镜头进度之类的无关，所以它没有变，导出来的就还和现在的一样。
 */

/** 画面最多用这么多，单位是每秒多少位。平常用不到这么多，只用来估计要多少空间。 */
export const VIDEO_MAX_BITRATE = 12_000_000;
export const AUDIO_BITRATE = 192_000;
/** 平台常用的响度，和不能超过的峰值。 */
export const LOUDNESS_LUFS = -14;
export const PEAK_DBTP = -1;

export type ExportPicture =
  | { kind: 'video'; jobId: string; mediaId: string; fromMs: number; toMs: number }
  | { kind: 'still'; mediaId: string }
  | { kind: 'blank' };

export interface ExportShot extends TimeSpan {
  shotId: string;
  number: number;
  picture: ExportPicture;
  /** 导出的时候是什么样，写在记录里。 */
  selected: boolean;
  expired: boolean;
  simulated: boolean;
  lines: string[];
}

/** 要放的一段声音，见 Cue。读不到时用什么代替不用写：导出要用的文件一定都在。 */
export type ExportCue = Omit<Cue, 'instead' | 'lineIds'>;

export interface ExportPlan {
  aspectRatio: AspectRatio;
  /** 每秒几帧。以前存下的没有写，是 DEFAULT_FRAME_RATE。 */
  frameRate?: FrameRate;
  durationMs: number;
  shots: ExportShot[];
  cues: ExportCue[];
  captions: FinalCaption[];
  captionStyle: { size: CaptionSize; place: CaptionPlace };
  music: FinalMusic | null;
  /** 片名和片尾的名单。没有时不写，以前存下的也没有。 */
  titles?: FinalTitle[];
  brightness: LevelPoint[];
  labeled: boolean;
  /** 只有素材包有。 */
  pack?: PackDetails;
}

/** 素材包里的文件名和说明要用的文字。画面和声音都不看它。 */
export interface PackDetails {
  work: string;
  episode: string;
  /** 和 cues 一一对应：在哪几个镜头，谁说的什么。speaker 是空的，就不是台词。 */
  voices: { shots: number[]; speaker: string; text: string }[];
  /** 音乐的名字，没有音乐时为 null。 */
  music: string | null;
  /** 每个视频是第几个候选。 */
  candidates: Record<string, number>;
}

/** 这一份每秒几帧。 */
export const planFrameRate = ({ frameRate = DEFAULT_FRAME_RATE }: Pick<ExportPlan, 'frameRate'>) =>
  frameRate;
/** 一共多少帧。 */
export const planFrames = (plan: Pick<ExportPlan, 'frameRate' | 'durationMs'>) =>
  frameAt(plan.durationMs, planFrameRate(plan));

export function toExportPlan(plan: FinalPlan): ExportPlan {
  const { timeline, captions, captionStyle, music, titles, brightness, labeled } = plan;
  const { aspectRatio, frameRate, durationMs, shots } = timeline;
  return {
    ...{ aspectRatio, durationMs, captions, captionStyle, music, brightness, labeled },
    ...(frameRate === undefined ? {} : { frameRate }),
    ...(titles.length > 0 ? { titles } : {}),
    cues: cuesOf(shots, clipsOf(shots), timeline.bedPasses).map(
      ({ instead, lineIds, ...cue }) => cue,
    ),
    shots: shots.map((shot) => ({
      ...{ shotId: shot.shotId, number: shot.number, startMs: shot.startMs, endMs: shot.endMs },
      picture: toPicture(shot),
      selected: shot.picture.kind === 'video' && shot.picture.selected,
      expired: shot.picture.kind === 'video' && shot.picture.expired,
      simulated: shot.picture.kind === 'video' && shot.picture.simulated,
      lines: shot.lines.map(({ text }) => text),
    })),
  };
}

function toPicture({ picture }: TimelineShot): ExportPicture {
  switch (picture.kind) {
    case 'video': {
      const { kind, jobId, mediaId, fromMs, toMs } = picture;
      return { kind, jobId, mediaId, fromMs, toMs };
    }
    case 'still':
      return { kind: 'still', mediaId: picture.imageId };
    case 'blank':
      return { kind: 'blank' };
  }
}

/** 做这一份要用的全部文件。 */
export const mediaIdsOf = ({ shots, cues, music }: ExportPlan): string[] => [
  ...new Set([
    ...shots.flatMap(({ picture }) => (picture.kind === 'blank' ? [] : picture.mediaId)),
    ...cues.map(({ mediaId }) => mediaId),
    ...(music ? [music.mediaId] : []),
  ]),
];

/** 单独编成一小段的一个镜头。帧数都从整集的开头数起，不含 endFrame。 */
export interface ExportPiece {
  /** 镜头的编号，没有做成时写明是哪一个。 */
  number: number;
  startFrame: number;
  endFrame: number;
  picture: ExportPicture;
  captions: { startFrame: number; endFrame: number; lines: string[] }[];
  /** 盖在字幕上面的片名和名单。一条可能跨过几个镜头，所以渐变照它自己的起止算。 */
  titles: { startFrame: number; endFrame: number; title: FinalTitle }[];
}

/**
 * 一个镜头一小段，首尾相接。太短、一帧都轮不到的不要。切点都按离整集开头多远来算，所以误差不会越积越多，最多差半帧。
 */
export function piecesOf(plan: ExportPlan): ExportPiece[] {
  const { shots, captions, titles = [] } = plan;
  const toFrames = ({ startMs, endMs }: TimeSpan) => ({
    startFrame: frameAt(startMs, planFrameRate(plan)),
    endFrame: frameAt(endMs, planFrameRate(plan)),
  });
  return shots.flatMap(({ number, picture, ...span }) => {
    const { startFrame, endFrame } = toFrames(span);
    if (endFrame <= startFrame) return [];
    const inside = <T extends TimeSpan>(all: readonly T[]) =>
      all.flatMap((one) => {
        const whole = toFrames(one);
        const from = Math.max(startFrame, whole.startFrame);
        const to = Math.min(endFrame, whole.endFrame);
        return to > from ? [{ one, startFrame: from, endFrame: to }] : [];
      });
    return [
      {
        ...{ number, startFrame, endFrame, picture },
        captions: inside(captions).map(({ one: { lines }, ...frames }) => ({ ...frames, lines })),
        titles: inside(titles).map(({ one: title, ...frames }) => ({ ...frames, title })),
      },
    ];
  });
}

/**
 * 做的途中最多要占多少空间：每个镜头的小段、接起来的一份，和没有压缩的声音。素材包还要放原片，originalBytes 是它们
 * 一共多大；打好的包存进去时，会同时有两份。
 */
export function neededBytes(
  plan: Pick<ExportPlan, 'durationMs'>,
  originalBytes: number | null = null,
): number {
  const { durationMs } = plan;
  const seconds = durationMs / 1000;
  const video = (seconds * (VIDEO_MAX_BITRATE + AUDIO_BITRATE)) / 8;
  const sound = seconds * 48_000 * 2 * 4;
  if (originalBytes === null) return Math.ceil(video * 2 + sound * 2);
  // 小段和声音各一份，打好的包和存进去的各一份；混声音时另外还有两条没有压缩的。
  return Math.ceil(video + sound * 4 + packBytes(plan, originalBytes) * 2);
}

/** 普通的 zip 最多这么大。 */
export const ZIP_MAX_BYTES = 0xffff_ffff;
/** 素材包最多会有多大：镜头、原片，和整集声音、整集音乐、每句配音。平常小得多。 */
export function packBytes(
  { durationMs }: Pick<ExportPlan, 'durationMs'>,
  originalBytes: number,
): number {
  const seconds = durationMs / 1000;
  return Math.ceil((seconds * VIDEO_MAX_BITRATE) / 8 + seconds * 48_000 * 4 * 3 + originalBytes);
}
export const PACK_TOO_LARGE = '这一集太长，素材包可能超过 4 GB，放不进一个 zip。可以导出 MP4';
/** 做完之后至少还要剩这么多，别的也要写。 */
export const SPACE_RESERVE = 500 * 1024 * 1024;

// ---- 和现在的有什么不一样 ----

/** 数据库存 JSON 时会改字段的先后，所以按名字排好再比。 */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_, one: unknown) =>
    one !== null && typeof one === 'object' && !Array.isArray(one)
      ? Object.fromEntries(Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1)))
      : one,
  );
const same = (a: unknown, b: unknown) => stable(a) === stable(b);

/** before 是导出时的，now 是现在的。一样时是空的。 */
export function compareExports(before: ExportPlan, now: ExportPlan): string[] {
  const changes: string[] = [];
  const old = new Map(before.shots.map((shot) => [shot.shotId, shot]));
  const current = new Map(now.shots.map((shot) => [shot.shotId, shot]));
  const named = (what: string, shots: readonly ExportShot[]) => {
    if (shots.length === 0) return;
    const numbers = shots.slice(0, 8).map(({ number }) => number);
    changes.push(`${what}镜头 ${numbers.join('、')}${shots.length > 8 ? ' 等' : ''}`);
  };
  named(
    '加了',
    now.shots.filter(({ shotId }) => !old.has(shotId)),
  );
  named(
    '去掉了',
    before.shots.filter(({ shotId }) => !current.has(shotId)),
  );
  const kept = (shots: readonly ExportShot[], other: ReadonlyMap<string, unknown>) =>
    shots.flatMap(({ shotId }) => (other.has(shotId) ? shotId : []));
  if (!same(kept(before.shots, current), kept(now.shots, old))) changes.push('镜头的先后换过');
  const pairs = now.shots.flatMap((shot) => {
    const was = old.get(shot.shotId);
    return was ? [{ was, shot }] : [];
  });
  /** 换了画面的，时间变了也不另外说。 */
  const isNewPicture = ({ was, shot }: (typeof pairs)[number]) =>
    !same(sourceOf(was.picture), sourceOf(shot.picture));
  const lengthOf = ({ startMs, endMs }: TimeSpan) => endMs - startMs;
  const cutOf = ({ picture }: ExportShot) =>
    picture.kind === 'video' ? [picture.fromMs, picture.toMs] : null;
  named(
    '换了画面：',
    pairs.filter(isNewPicture).map(({ shot }) => shot),
  );
  named(
    '裁切或长短变了：',
    pairs
      .filter((pair) => !isNewPicture(pair))
      .filter(({ was, shot }) => lengthOf(was) !== lengthOf(shot) || !same(cutOf(was), cutOf(shot)))
      .map(({ shot }) => shot),
  );
  named(
    '台词变了：',
    pairs.filter(({ was, shot }) => !same(was.lines, shot.lines)).map(({ shot }) => shot),
  );
  const soundsOf = ({ cues, shots }: ExportPlan, shotId: string) => {
    const startMs = shots.find((shot) => shot.shotId === shotId)?.startMs ?? 0;
    return (
      cues
        // 环境声一直连着，前面的长短一变，后面的都跟着挪，所以另外比。
        .filter(({ shotIds, layer }) => shotIds.includes(shotId) && layer !== 'bed')
        .map((cue) => [
          cue.mediaId,
          cue.startMs - startMs,
          cue.offsetMs,
          cue.lengthMs,
          cue.level ?? 1,
        ])
    );
  };
  named(
    '声音变了：',
    pairs
      .filter((pair) => !isNewPicture(pair) && same(pair.was.lines, pair.shot.lines))
      .filter(({ was, shot }) => lengthOf(was) === lengthOf(shot))
      .filter(({ shot: { shotId } }) => !same(soundsOf(before, shotId), soundsOf(now, shotId)))
      .map(({ shot }) => shot),
  );
  const isShown = ({ captions }: ExportPlan) => captions.length > 0;
  if (isShown(before) !== isShown(now) || !same(before.captionStyle, now.captionStyle)) {
    changes.push('字幕的样子变了');
  }
  if (!same(musicOf(before), musicOf(now))) changes.push('音乐变了');
  if (!same(before.titles ?? [], now.titles ?? [])) changes.push('片名或片尾的字变了');
  if (planFrameRate(before) !== planFrameRate(now)) {
    changes.push(`每秒的帧数从 ${planFrameRate(before)} 变成了 ${planFrameRate(now)}`);
  }
  if (!same(bedsOf(before), bedsOf(now))) changes.push('环境声变了');
  if (!same(fadesOf(before), fadesOf(now))) changes.push('开头结尾的渐变变了');
  if (before.labeled !== now.labeled) changes.push('“AI 生成”的标识变了');
  // 上面没有说到的，也不能当成一样。
  if (changes.length === 0 && !same(contentOf(before), contentOf(now))) changes.push('内容改过');
  return changes;
}

const sourceOf = (picture: ExportPicture) =>
  picture.kind === 'blank' ? null : [picture.kind, picture.mediaId];
/** 音量的折线跟着台词变，台词变了已经说过，所以只看最大有多响。 */
const musicOf = ({ music }: ExportPlan) =>
  music && [
    ...[music.mediaId, music.fromMs, music.startMs],
    Math.max(...music.levels.map(({ level }) => level)),
  ];
/** 有哪几条环境声，最响有多响。 */
const bedsOf = ({ cues }: ExportPlan) =>
  [
    ...new Set(
      cues
        .filter(({ layer }) => layer === 'bed')
        .map((cue) => `${cue.mediaId}:${peakOf(cue.levels)}`),
    ),
  ].sort();
const peakOf = (levels: readonly LevelPoint[] = []) =>
  Math.max(0, ...levels.map(({ level }) => level));
const fadesOf = ({ brightness }: ExportPlan) => [
  brightness.at(0)?.level === 0,
  brightness.at(-1)?.level === 0,
];
/** 选用、过期之类的变了，导出来还是一样的。 */
const contentOf = ({ shots, pack, ...plan }: ExportPlan) => ({
  ...plan,
  shots: shots.map(({ selected, expired, simulated, ...shot }) => shot),
});
/** 服务器用它算指纹：页面看到的和要导出的是不是同一份。 */
export const exportContent = (plan: ExportPlan): string => stable(contentOf(plan));

// ---- 接口 ----

export const EXPORT_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];

/** video 是能直接发布的 MP4，pack 是拿到剪映里接着改的素材包。 */
export const EXPORT_KINDS = ['video', 'pack'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export const newExportInputSchema = z.strictObject({
  requestId: z.uuid(),
  kind: z.enum(EXPORT_KINDS),
  /** 页面看着的那一份的指纹。别处改过就对不上，要重新看过再导出。 */
  fingerprint: z.string().max(100),
});
export type NewExportInput = z.input<typeof newExportInputSchema>;

/** 导出过的一份，或者正在做的。 */
export interface FinalExport {
  id: string;
  kind: ExportKind;
  status: ExportStatus;
  createdAt: string;
  finishedAt: string | null;
  /** 0 到 1。 */
  progress: number;
  /** 照这一次的速度还要多久，还不知道时为 null。 */
  remainingMs: number | null;
  isCancelling: boolean;
  /** 没有做成的原因。 */
  problem: string;
  durationMs: number;
  /** 做好的文件。 */
  file: { mediaId: string; byteSize: number } | null;
  /** 和现在的哪里不一样。一样时是空的。 */
  changes: string[];
  /** 当时每个镜头用的是什么，按先后。candidate 是候选的编号，没有视频时为 null。 */
  shots: { shotId: string; number: number; candidate: number | null; note: string }[];
}

export interface EpisodeExports {
  /** 新的在前。 */
  exports: FinalExport[];
  /** 现在导出要多少空间，磁盘上还有多少。 */
  space: { neededBytes: Record<ExportKind, number>; freeBytes: number };
  /** 素材包可能太大，做不了。 */
  isPackTooLarge: boolean;
  /** 后台有没有在运行。没有时导出会一直等着。 */
  workerRunning: boolean;
}

/** 导出的画面多大，给人看。 */
export const describeFrame = (plan: Pick<ExportPlan, 'aspectRatio' | 'frameRate'>) => {
  const { width, height } = FRAME_SIZES[plan.aspectRatio];
  return `${width}×${height}，${planFrameRate(plan)} 帧`;
};
