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
 * 5. 视频里就是我们那几段录音时，放视频自己的声音，台词的时间也以视频里实际的为准：模型会整体推迟，停顿也会变，
 *    嘴是跟着它动的。对不上的，照第 2 条放我们自己的配音。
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

/** 把一集的镜头首尾相接，台词念不完的镜头延长。spoken 是台词在视频里实际的时间，有它就不按配音的长短排。 */
export function layOutShots(
  shots: readonly {
    durationMs: number;
    lines: readonly { durationMs: number }[];
    spoken?: SpokenShot | undefined;
  }[],
): ShotTiming[] {
  let next = 0;
  return shots.map((shot) => {
    const startMs = next;
    const { lines, neededMs } = shot.spoken
      ? {
          lines: shot.spoken.lines.map((line) => ({
            startMs: startMs + line.startMs,
            endMs: startMs + line.endMs,
          })),
          neededMs: shot.spoken.neededMs,
        }
      : layOutLines(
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

/** 一句台词的录音在视频里实际几时开口、几时说完，由后台在视频做好之后比出来。时间从视频的开头算起。 */
export interface HeardLine extends TimeSpan {
  lineId: string;
  /** 比的是哪一段录音。生成时还没有录音的为 null。 */
  mediaId: string | null;
  /** 有多像，0 到 1。 */
  alike: number;
  /** 录音里连着最长有多久在视频里找不到。 */
  missedMs: number;
  /** 找到的那些地方有多像，一处也没有找到时为 0。以前比的没有记，会重新比。 */
  foundAlike?: number;
}
/** 像到这个程度，才当作视频里就是那段录音。原样留下的在 0.8 以上，模型重新念的在 0.5 以下。 */
export const ALIKE_ENOUGH = 0.65;
/** 缺了这么久，就是话没有说完，或者有一截换成了别人念的。更短的分不清，可能只是杂音盖住了。 */
export const MISSED_TOO_MUCH_MS = 500;
/**
 * 缺了一截时，整句和找到的那部分都像到这个程度，才说得出是没有说完。原样留下的一截在 0.8 以上，同一个人重新念的碰巧
 * 也有几处像，但到不了。
 */
const PARTLY_ALIKE = 0.4;
const PART_ALIKE = 0.8;
/** 录音之外，另外的声音有这么久才提醒。 */
export const EXTRA_SOUND_MS = 500;

/** 这句录音在视频里怎么样：完整、只有一部分，还是不是它。 */
export function heardAs({
  alike,
  missedMs,
  foundAlike = 0,
}: HeardLine): 'whole' | 'partial' | 'different' {
  if (missedMs >= MISSED_TOO_MUCH_MS) {
    return alike >= PARTLY_ALIKE && foundAlike >= PART_ALIKE ? 'partial' : 'different';
  }
  return alike >= ALIKE_ENOUGH ? 'whole' : 'different';
}

/** 一个镜头的声音用哪里的，以及为什么。 */
export type TimelineVoice =
  /** 视频自己的声音，它就是我们的录音，和嘴对得上。 */
  | 'video'
  /** 我们自己的配音，没有口型的问题：没有台词、没有视频，或者画面是模拟的。 */
  | 'files'
  /** 视频刚做好，还没有比过，先用我们自己的配音。下面两种也用它，口型可能对不上。 */
  | 'checking'
  /** 视频里的声音不像我们的录音，例如模型自己重新念的。 */
  | 'unmatched'
  /** 视频里有一句没有说完：到结尾被切掉了，或者后面换成了别人念的。 */
  | 'partial'
  /** 没有比成，例如录音找不到了。不知道对不对得上。 */
  | 'unknown'
  /** 视频里是以前的录音，之后台词或配音又换过。 */
  | 'changed'
  /** 一句话说过了换镜头的地方，而镜头又改长了，接不上。 */
  | 'recut';

/** 一个镜头的台词在视频里实际的时间，从这个镜头在视频里的那一截算起。 */
export interface SpokenShot {
  lines: TimeSpan[];
  /** 镜头至少要放多久，才不会切掉说到一半的话。 */
  neededMs: number;
}

/** 量出来的开口和说完会差一点，前后两句重叠这么多以内的不管。 */
const OVERLAP_MS = 100;

/**
 * 一段的声音用哪里的。整段一起决定：几个镜头用同一个视频，声音是连着的，不能有的用有的不用。
 *
 * video.shots 是生成时的镜头和时长，heard 是比出来的，还没有比时为 null。shots 是这一段现在的镜头，
 * 每句台词写现在用哪一段配音。voice 是 video 时，spoken 按镜头的编号给出台词的时间。
 */
export function voiceOf(
  video: {
    durationMs: number;
    simulated: boolean;
    shots: readonly { id: string; durationMs: number }[];
    heard: readonly HeardLine[] | null;
    /** 没有比成的原因。比成时为空。 */
    problem: string;
  } | null,
  shots: readonly {
    id: string;
    durationMs: number;
    lines: readonly { id: string; mediaId: string | null; offscreen: boolean }[];
  }[],
): { voice: TimelineVoice; spoken: ReadonlyMap<string, SpokenShot> } {
  const lines = shots.flatMap((shot, index) => shot.lines.map((line) => ({ ...line, index })));
  // 都是画外音时没有嘴，不用说口型对不对得上。
  const hasLips = lines.some(({ offscreen }) => !offscreen);
  const without = (voice: TimelineVoice) => ({
    voice: hasLips ? voice : ('files' as const),
    spoken: new Map<string, SpokenShot>(),
  });
  if (!video || video.simulated || lines.length === 0) return without('files');
  const { heard, problem } = video;
  if (!heard) return without('checking');
  if (problem) return without('unknown');
  const found = heard.map(heardAs);
  if (found.includes('different')) return without('unmatched');
  if (found.includes('partial')) return without('partial');
  // 后一句要在前一句说完之后。落在前一句中间的，是碰巧有一点像。
  const isInOrder = heard.every(
    ({ startMs, endMs }, index) =>
      endMs > startMs && startMs >= (heard[index - 1]?.endMs ?? 0) - OVERLAP_MS,
  );
  if (!isInOrder) return without('unmatched');
  const isSame =
    video.shots.length === shots.length &&
    video.shots.every(({ id }, index) => id === shots[index]?.id) &&
    heard.length === lines.length &&
    heard.every(
      ({ lineId, mediaId }, index) =>
        lineId === lines[index]?.id && mediaId === lines[index]?.mediaId,
    );
  if (!isSame) return without('changed');

  const spoken = new Map<string, SpokenShot>();
  let fromMs = 0;
  for (const [index, shot] of shots.entries()) {
    const isLast = index === shots.length - 1;
    const lengthMs = isLast ? Number.POSITIVE_INFINITY : (video.shots[index]?.durationMs ?? 0);
    const toMs = fromMs + lengthMs;
    // 有一句话跨过了换镜头的地方。这时前后两截要正好接着放，中间停一下，话就断了。
    const isCrossed = heard.some(({ startMs, endMs }, at) =>
      (lines[at]?.index ?? 0) <= index ? endMs > toMs : startMs < toMs,
    );
    if (isCrossed && shot.durationMs > lengthMs) return without('recut');
    const own = heard.filter((_, at) => lines[at]?.index === index);
    const endMs = Math.max(0, ...own.map((line) => line.endMs + SPEECH_TAIL_MS - fromMs));
    const start = fromMs;
    spoken.set(shot.id, {
      lines: own.map((line) => ({ startMs: line.startMs - start, endMs: line.endMs - start })),
      neededMs: isCrossed ? lengthMs : Math.min(lengthMs, endMs),
    });
    fromMs = toMs;
  }
  return { voice: 'video', spoken };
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
      /** 放视频自己的声音时，是哪个声音文件，时间和视频一样。为 null 时视频静音。 */
      soundId: string | null;
      /** 视频自己的声音，不管放不放。视频没有声音、是模拟的，或者还没有取出来时为 null。 */
      ownSoundId: string | null;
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
  /** 放视频自己的声音时，里面除了配音，还有差不多一样响的别的声音。 */
  hasExtraSound: boolean;
  /** 是 video 时，放 picture.soundId，台词的 speech 只用来说明是哪一次配音，不再另外放。 */
  voice: TimelineVoice;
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
