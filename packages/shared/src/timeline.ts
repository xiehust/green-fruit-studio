import { asksForVoices } from './english.ts';
import type { FinalMusic } from './final-cut.ts';
import type { FrameRate } from './frames.ts';
import { type Activity, isIdle, type ShotProgress } from './jobs.ts';
import type { RevoicedLine, SpeechVerdict } from './revoice.ts';
import type { ShotSize } from './shots.ts';
import { SPEECH_PAUSE_MS, SPEECH_TAIL_MS } from './speech-timing.ts';
import type { AspectRatio } from './works.ts';

/*
 * 一集的时间怎么排。整集预演和成片用同一份规则，只写在这里：
 *
 * 1. 镜头首尾相接。每个镜头按写好的时长；台词念不完时，镜头延长到念完，不截断台词，也不改变语速。
 * 2. 台词从镜头开头依次排开，每一句说之前停多久由主人写，平常的和说完之后的空隙见 speech-timing.ts。没有配音的按字数
 *    估计。
 * 3. 视频比镜头长时，裁掉后面的；比镜头短时，停在最后一帧，不放慢，也不重复播放。
 * 4. 几个镜头合成一段生成的，各用同一个视频里自己的那一截，从哪里到哪里按生成时的时长算。
 * 5. 视频里就是我们那几段录音，或者照着重新说了一遍时，放视频自己的声音，台词的时间也以视频里实际的为准：模型会整体
 *    推迟，停顿也会变，嘴是跟着它动的。对不上的，照第 2 条放我们自己的配音；主人听过之后可以自己选，见 applyVoices。
 */

/** 时长最多一位小数，和镜头的时长一样。 */
const STEP_MS = 100;

export interface TimeSpan {
  startMs: number;
  endMs: number;
}

/** 要念多久，说之前停多久。不写停多久的照平常的。 */
export interface LineTiming {
  durationMs: number;
  pauseMs?: number | undefined;
}

/** 把几句台词从镜头开头依次排开。neededMs 是念完至少要多长，没有台词时为 0。 */
export function layOutLines(
  startMs: number,
  timings: readonly LineTiming[],
): { lines: TimeSpan[]; neededMs: number } {
  let next = startMs;
  const lines = timings.map(({ durationMs, pauseMs = SPEECH_PAUSE_MS }) => {
    const line = { startMs: next + pauseMs, endMs: next + pauseMs + durationMs };
    next = line.endMs;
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
    lines: readonly LineTiming[];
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
      : layOutLines(startMs, shot.lines);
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
  /** 当作照着重新说了一遍时，在视频的哪里。波形对得上的不用找；视频里没有人说话时也没有。 */
  respoken?: RespokenLine;
}

/** 视频里的人照着重新说了一遍的一句话。时间从视频的开头算起。不管是不是真的同样的话，都给出最可能的地方。 */
export interface RespokenLine extends TimeSpan {
  /** 在录音里从开口到说完有多久。 */
  recordedMs: number;
  /** 音色的走势差多少，越小越像。同一段录音倒过来差多少当作 1。 */
  distance: number;
  /** 视频里连着最长有多久，说的是录音里没有的。 */
  stuckMs: number;
  /** 录音里连着最长有多久，视频里没有说。 */
  missedMs: number;
  /** 录音里任意 0.4 秒，最多有几成在视频里没有对应的，0 到 1。 */
  gaps: number;
  /** 旁边另外响了一小截有多久，例如喘气，已经不算在上面里。 */
  extraMs: number;
  /** 前后都有停顿，分得开；最后一句说完之后视频还没有完。 */
  isApart: boolean;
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

/*
 * 怎样才算照着重新说了一遍。真的那一条，distance 是 0.22 和 0.32；拿它和别的话比，最小 0.72。离线合成的中文语音
 * （3 种音色，每种 14 句）重新说一遍，平常不到 0.2，说的是别的话最小 0.61，所以界线放在中间。认不出来时主人还可以自己
 * 选，把别的话当成台词就没有人发现了，所以拿不准的都不认。
 */
const SAME_WORDS = 0.45;
const STUCK_TOO_LONG_MS = 300;
/** 短一些：少的常常是最后一个字，被视频的结尾切掉了。 */
const UNSAID_TOO_LONG_MS = 160;
/** 断断续续缺了这么多，就是中间少了字，或者换成了别的话。真的那一条是 0.15。 */
const GAPS_AT_MOST = 0.55;
/** 快慢可以差多少。 */
const RESPOKEN_LENGTH = { min: 0.75, max: 1.45 };

/** 录音对不上，但听起来是同样的话，只是快慢和停顿不同。只换掉一两个字的分不出来，所以导出之前请主人听一遍。 */
export function isRespoken({ respoken }: HeardLine): boolean {
  if (!respoken) return false;
  const { startMs, endMs, recordedMs, distance, stuckMs, missedMs, gaps, isApart } = respoken;
  const length = (endMs - startMs) / recordedMs;
  return (
    isApart &&
    distance <= SAME_WORDS &&
    stuckMs <= STUCK_TOO_LONG_MS &&
    missedMs <= UNSAID_TOO_LONG_MS &&
    gaps <= GAPS_AT_MOST &&
    length >= RESPOKEN_LENGTH.min &&
    length <= RESPOKEN_LENGTH.max
  );
}

/**
 * 一段里每一句在视频里几时说。全都对得上时才有：要么就是我们的录音，要么是照着重新说了一遍。只有一两个字的，重新
 * 说的分不清，但录音对得上就算。
 */
function spansOf(heard: readonly HeardLine[]): { isAgain: boolean; spans: TimeSpan[] } | null {
  const isWhole = (line: HeardLine) => heardAs(line) === 'whole';
  if (heard.every(isWhole)) return { isAgain: false, spans: [...heard] };
  const fits = (line: HeardLine) =>
    isRespoken(line) || (isWhole(line) && (line.respoken?.stuckMs ?? 0) <= STUCK_TOO_LONG_MS);
  if (!heard.every(fits)) return null;
  return {
    isAgain: true,
    spans: heard.map((line) => (isRespoken(line) ? (line.respoken ?? line) : line)),
  };
}

/** 这一句在视频里大概几时说，认不出来时也给最可能的地方。视频里没有人说话时为 null。 */
export const likelyPlaceOf = (line: HeardLine): TimeSpan | null => {
  const { startMs, endMs } = heardAs(line) === 'whole' ? line : (line.respoken ?? NOWHERE);
  return endMs > startMs ? { startMs, endMs } : null;
};
const NOWHERE = { startMs: 0, endMs: 0 };

/** 一个镜头的声音用哪里的，以及为什么。 */
export type TimelineVoice =
  /** 视频自己的声音，它就是我们的录音，和嘴对得上。 */
  | 'video'
  /** 视频自己的声音：模型照着录音重新说了一遍，听起来是同样的话，快慢和停顿不一样。 */
  | 'respoken'
  /** 视频自己的声音，是主人听过之后选的。 */
  | 'chosen'
  /** 照角色的标准音重说的那一条，里面连现场声都有，见 ADR 0031。 */
  | 'revoiced'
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

/** 放的是视频自己的声音，不再另外放我们的配音。 */
export const playsVideo = (voice: TimelineVoice) =>
  voice === 'video' || voice === 'respoken' || voice === 'chosen' || voice === 'revoiced';

/** 整段没有台词的视频，它自己的声音怎么样，由后台听出来。 */
export type Ambience =
  /** 有动作和环境的声音，没有人说话，成片里默认放。 */
  | 'clear'
  /** 像是有人在说话，多半是模型自己编的，不能直接放。 */
  | 'talking'
  /** 没有声音，或者全是静音。 */
  | 'silent'
  /** 刚做好，还没有听过。 */
  | 'checking'
  /** 没有听成，不知道里面有什么。 */
  | 'unknown';
/** 像是有人说话的有这么久，就算有。 */
const TALKING_MS = 200;
/**
 * 本来就要他吼叫、哭笑的，要有这么久才算。真的把动作念出来的都比这长；认错的哭声和笑声，一半以上比这短。
 */
const VOICED_TALKING_MS = 1000;

/** 没有台词的视频里是不是有人在说话。sounds 是拍的时候写明要有的声音，每个镜头一段，没有写就是空的。 */
export const isTalking = (talkMs: number, sounds: readonly string[]): boolean =>
  talkMs >= (sounds.some(asksForVoices) ? VOICED_TALKING_MS : TALKING_MS);

/** heard 是后台听出来的，还没有听过时为 null。sounds 见 isTalking。 */
export function ambienceOf(
  heard: { hasSound: boolean; isSilent: boolean; talkMs: number | null; problem: string } | null,
  sounds: readonly string[],
): Ambience {
  if (!heard) return 'checking';
  if (heard.problem) return 'unknown';
  if (!heard.hasSound || heard.isSilent) return 'silent';
  if (heard.talkMs === null) return 'checking';
  return isTalking(heard.talkMs, sounds) ? 'talking' : 'clear';
}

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
 * 每句台词写现在用哪一段配音。放视频自己的声音时，spoken 按镜头的编号给出台词的时间。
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
  if (heard.some((line) => heardAs(line) === 'partial')) return without('partial');
  const found = spansOf(heard);
  if (!found) return without('unmatched');
  // 后一句要在前一句说完之后。落在前一句中间的，是碰巧有一点像。
  const { isAgain, spans } = found;
  const isInOrder = spans.every(
    ({ startMs, endMs }, index) =>
      endMs > startMs && startMs >= (spans[index - 1]?.endMs ?? 0) - OVERLAP_MS,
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

  let next = 0;
  const spoken = placeSpoken(
    shots.map((shot, index) => {
      const isLast = index === shots.length - 1;
      const fromMs = next;
      next += isLast ? Number.POSITIVE_INFINITY : (video.shots[index]?.durationMs ?? 0);
      return {
        ...{ id: shot.id, durationMs: shot.durationMs, fromMs, toMs: next },
        lines: spans.filter((_, at) => lines[at]?.index === index),
      };
    }),
  );
  return spoken ? { voice: isAgain ? 'respoken' : 'video', spoken } : without('recut');
}

/**
 * 几个镜头用同一个视频，把每个镜头的台词从视频的时间换成从它自己那一截算起。fromMs 到 toMs 是它在视频里的那一截，
 * durationMs 是镜头现在写好的时长。接不上时为 null。
 */
export function placeSpoken(
  shots: readonly {
    id: string;
    durationMs: number;
    fromMs: number;
    toMs: number;
    /** 从视频的开头算起。 */
    lines: readonly TimeSpan[];
  }[],
): Map<string, SpokenShot> | null {
  const spoken = new Map<string, SpokenShot>();
  for (const [index, { id, durationMs, fromMs, toMs, lines }] of shots.entries()) {
    const lengthMs = toMs - fromMs;
    // 有一句话跨过了换镜头的地方。这时前后两截要正好接着放，中间停一下，话就断了。
    const isCrossed = shots.some((shot, at) =>
      shot.lines.some((line) => (at <= index ? line.endMs > toMs : line.startMs < toMs)),
    );
    if (isCrossed && durationMs > lengthMs) return null;
    const endMs = Math.max(0, ...lines.map((line) => line.endMs + SPEECH_TAIL_MS - fromMs));
    spoken.set(id, {
      lines: lines.map((line) => ({ startMs: line.startMs - fromMs, endMs: line.endMs - fromMs })),
      neededMs: isCrossed ? lengthMs : Math.min(lengthMs, endMs),
    });
  }
  return spoken;
}

/** 一个视频照标准音重说之后的声音，时间和视频一样。 */
export interface Revoiced {
  soundId: string;
  /** 每一句几时说，字幕照它。整个视频的台词都在里面。 */
  lines: RevoicedLine[];
  /** 不是 ok 的，主人听过说对才放。 */
  verdict: SpeechVerdict;
  /** 核对出来哪里不对。details 里有台词的内容。 */
  problems: string[];
  details: string[];
  /** 照的是以前的标准音。 */
  isOld?: true;
  /** 不是重说的：拍的时候就照标准音说，声音就是视频自己的，见 ADR 0032。 */
  isNative?: true;
  /** 拍的时候只能带一个人的标准音，里面还有人没有照自己的标准音说过。这时声音就是视频自己的。 */
  isPartial?: true;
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
      /** 整段没有台词时，视频自己的声音怎么样。有台词的、模拟的为 null。 */
      ambience: Ambience | null;
      /** soundId 放多响，0 到 1。照原来那么响时不写。 */
      soundLevel?: number;
      /** 拍的时候就照标准音说，嘴形照的不是配音，见 ADR 0032。 */
      isNative?: true;
      /** 从开场图开始拍的，常常比镜头长：把镜头的时长改长，不用重拍就能用上后面的。 */
      isOpened?: true;
      /** 照角色的标准音重说的那一条。没有的不写。放不放由 applyVoices 决定。 */
      revoiced?: Revoiced;
      /** 给这个视频补的现场声，时间和视频一样，见 ADR 0030。没有补过的不写；照设置算过之后，不放的也不写。 */
      fieldId?: string;
      /** 补出来的里面像是有人在说话，主人听过、打开了才放。没有的不写。 */
      fieldTalks?: true;
      /** 锁着配音拍的，除了人声没有别的声音，现在可以补现场声。不能补的不写。 */
      canAddField?: true;
      /** fieldId 放多响，由成片的设置算出。 */
      fieldLevel?: number;
      /** 这个镜头在视频里的那一截到哪里为止，不管现在放不放得到。 */
      ownToMs: number;
      /** 整个视频有多长。 */
      videoMs: number;
      /** 在别处做好、导进来的。 */
      isUploaded?: true;
      /** MV 里唱的镜头，开头挪到了视频开始之前多少毫秒：裁掉的开头要还回来这么多，嘴才对得上歌。没有挪早的不写。 */
      earlyMs?: number;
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
  /** 念我们的配音要多久，说之前停多久。 */
  recordedMs: number;
  pauseMs: number;
  /** 视频自己的声音里大概几时说这一句，从视频的开头算起。有没有认出来都给，主人自己选时从这里开始调。没有视频时为 null。 */
  inVideo: TimeSpan | null;
  /** 唱的：声音在歌里，不用配音，时间照歌的，见 lyrics.ts。只有照成片的设置算过之后才有。 */
  sung?: true;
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
  /** 这个地点有做好的环境声。没有的不写。 */
  hasBed?: true;
  /** playsVideo 时，放 picture.soundId，台词的 speech 只用来说明是哪一次配音，不再另外放。 */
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
  locationId?: string;
}

/** 音量的折线：在 atMs 时是 level，两点之间直线变化。 */
export interface LevelPoint {
  atMs: number;
  /** 0 到 1。 */
  level: number;
}

/** 一个地点的环境声，循环着垫在它的镜头下面。 */
export interface TimelineBed {
  locationId: string;
  mediaId: string;
  durationMs: number;
}

/** 环境声的一遍。levels 是音量的折线，时间从整集的开头算起，首尾和别的一遍重叠着渐变。 */
export interface BedPass extends TimeSpan {
  mediaId: string;
  levels: LevelPoint[];
  shotIds: string[];
}

/** 整集从头到尾的清单，按先后排好。 */
export interface EpisodeTimeline {
  episodeId: string;
  workId: string;
  /** 做好了、能用的环境声。没有时不写。 */
  beds?: TimelineBed[];
  /** 照歌切的 MV：镜头从几时到几时照歌里的切点，不跟着台词和裁切变，见 song-cut.ts。 */
  followsSong?: true;
  /** 音乐是这一集的歌，它是主声，所以镜头自己没有声音也不算安静。照成片的设置算过之后才有。 */
  hasSong?: true;
  /** 那首歌怎么放，平常的预演也要放它。成片页的在计划里。 */
  song?: FinalMusic;
  /** 照成片的设置铺好的环境声，见 bed.ts。还没有照设置算过的、不放的不写。 */
  bedPasses?: BedPass[];
  label: string;
  aspectRatio: AspectRatio;
  /** 每秒几帧，照这一集大多数视频的。不写就是 DEFAULT_FRAME_RATE。 */
  frameRate?: FrameRate;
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
