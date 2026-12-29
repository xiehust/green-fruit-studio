import { type Activity, isIdle, type ShotProgress } from './jobs.ts';
import type { ShotSize } from './shots.ts';
import { SPEECH_GAP_MS, SPEECH_LEAD_MS, SPEECH_TAIL_MS } from './speech-timing.ts';
import type { AspectRatio } from './works.ts';

/*
 * 一集的时间怎么排。整集预演和成片用同一份规则，只写在这里：
 *
 * 1. 镜头首尾相接。每个镜头按写好的时长；台词念不完时，镜头延长到念完，不截断台词，也不改变语速。
 * 2. 台词从镜头开头依次排开，前后和两句之间留的空隙见 speech-timing.ts。没有配音的按字数估计。
 * 3. 视频比镜头长时，裁掉后面的；比镜头短时，停在最后一帧，不放慢，也不重复播放。
 * 4. 几个镜头合成一段生成的，各用同一个视频里自己的那一截，从哪里到哪里按生成时的时长算。
 */

/** 时长最多一位小数，和镜头的时长一样。 */
const STEP_MS = 100;

export interface TimeSpan {
  startMs: number;
  endMs: number;
}

/** 把几句台词从镜头开头依次排开。neededMs 是念完至少要多长，没有台词时为 0。 */
export function layOutLines(
  startMs: number,
  durations: readonly number[],
): { lines: TimeSpan[]; neededMs: number } {
  let next = startMs + SPEECH_LEAD_MS;
  const lines = durations.map((durationMs) => {
    const line = { startMs: next, endMs: next + durationMs };
    next = line.endMs + SPEECH_GAP_MS;
    return line;
  });
  const last = lines.at(-1);
  return { lines, neededMs: last ? last.endMs + SPEECH_TAIL_MS - startMs : 0 };
}

export interface ShotTiming extends TimeSpan {
  lines: TimeSpan[];
  /** 为了念完台词，比写好的时长多出多少。 */
  extendedMs: number;
}

/** 把一集的镜头首尾相接，台词念不完的镜头延长。 */
export function layOutShots(
  shots: readonly { durationMs: number; lines: readonly { durationMs: number }[] }[],
): ShotTiming[] {
  let next = 0;
  return shots.map((shot) => {
    const startMs = next;
    const { lines, neededMs } = layOutLines(
      startMs,
      shot.lines.map((line) => line.durationMs),
    );
    const extendedMs = Math.max(0, Math.ceil(neededMs / STEP_MS) * STEP_MS - shot.durationMs);
    next = startMs + shot.durationMs + extendedMs;
    return { startMs, endMs: next, lines, extendedMs };
  });
}

/** 一个视频里的一截。 */
export interface Cut {
  fromMs: number;
  toMs: number;
}

/**
 * 一个镜头用视频的哪一截。shots 是生成时这一段的镜头和时长，不是现在的：之后改了时长，画面在视频里的
 * 位置不会变。lengthMs 是镜头现在要放多久；放不满时，由播放的地方停在最后一帧。
 * 视频里没有这个镜头时为 null，例如它是后来才合进这一段的。
 */
export function cutOf(
  video: { durationMs: number; shots: readonly { id: string; durationMs: number }[] },
  shotId: string,
  lengthMs: number,
): Cut | null {
  const index = video.shots.findIndex(({ id }) => id === shotId);
  const own = video.shots[index];
  if (!own) return null;
  const fromMs = video.shots.slice(0, index).reduce((sum, shot) => sum + shot.durationMs, 0);
  // 文件可能比要的长一点或短一点。最后一个镜头的结尾以文件为准，中间的不能多放，否则会看到下一个镜头。
  const isLast = index === video.shots.length - 1;
  const endMs = isLast ? video.durationMs : Math.min(video.durationMs, fromMs + own.durationMs);
  const toMs = Math.min(endMs, fromMs + lengthMs);
  return toMs > fromMs ? { fromMs, toMs } : null;
}

/** 预演里一个镜头用什么画面。 */
export type TimelinePicture =
  | ({
      kind: 'video';
      jobId: string;
      mediaId: string;
      /** 是选用的，还是没有选用、先用最新的。 */
      selected: boolean;
      simulated: boolean;
      /** 生成之后内容又改过，还没有人确认。 */
      expired: boolean;
    } & Cut)
  /** 还没有视频：地点定稿的图，缓慢推近。 */
  | { kind: 'still'; imageId: string; location: string }
  /** 地点也还没有定稿：纯色。 */
  | { kind: 'blank' };

export interface TimelineLine extends TimeSpan {
  lineId: string;
  character: string;
  text: string;
  /** 用哪一次配音。没有配音时为 null，静音，时长按字数估计。 */
  speech: {
    jobId: string;
    mediaId: string;
    simulated: boolean;
    uploaded: boolean;
    expired: boolean;
  } | null;
}

/** 时间条上的颜色：已选用、要人处理、正在生成、还没有。 */
export const TIMELINE_STATES = ['selected', 'todo', 'busy', 'none'] as const;
export type TimelineState = (typeof TIMELINE_STATES)[number];
export const TIMELINE_STATE_LABELS: Record<TimelineState, string> = {
  selected: '已选用',
  todo: '待处理',
  busy: '生成中',
  none: '还没有',
};

/**
 * 停下来等人的先显示；正在生成的其次，因为结果马上会变。机器没开、查不到进展的不会自己做好，要人去看看，所以算待
 * 处理。
 */
export function timelineStateOf({
  stage,
  active,
  attentionJobId,
  failure,
}: Pick<ShotProgress, 'stage' | 'active' | 'attentionJobId' | 'failure'>): TimelineState {
  if (attentionJobId) return 'todo';
  if (isIdle(active)) return 'todo';
  if (active) return 'busy';
  if (stage === 'selected') return 'selected';
  return stage === 'to_select' || stage === 'expired' || failure ? 'todo' : 'none';
}

export interface TimelineShot extends TimeSpan {
  shotId: string;
  number: number;
  sceneId: string;
  size: ShotSize | null;
  action: string;
  picture: TimelinePicture;
  lines: TimelineLine[];
  /** 为了念完台词，比写好的时长多出多少。 */
  extendedMs: number;
  state: TimelineState;
  active: Activity | null;
}

export interface TimelineScene extends TimeSpan {
  sceneId: string;
  label: string;
  location: string;
}

/** 整集从头到尾的清单，按先后排好。 */
export interface EpisodeTimeline {
  episodeId: string;
  workId: string;
  label: string;
  aspectRatio: AspectRatio;
  durationMs: number;
  /** 没有镜头的场不在里面。 */
  scenes: TimelineScene[];
  shots: TimelineShot[];
}

/** 时间点落在第几个镜头。正好在两个镜头之间时算后一个，超过结尾时算最后一个。没有镜头时为 -1。 */
export function shotIndexAt(shots: readonly TimeSpan[], ms: number): number {
  const index = shots.findLastIndex((shot) => shot.startMs <= ms);
  return index === -1 && shots.length > 0 ? 0 : index;
}
