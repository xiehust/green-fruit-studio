import { z } from 'zod';
import type { TimeSpan } from './timeline.ts';
import type { VoiceSample } from './voices.ts';

/*
 * 照角色的声音重说，见 ADR 0031。一个角色有一段定稿的标准音，拍好的台词视频照它把话重新说一遍，画面不变，现场声一起
 * 出来。
 */

/** 标准音多长。太短听不准音色，太长要传的太大。 */
export const REFERENCE_VOICE_MS = { min: 4000, max: 10_000 };
/** 几句配音接成标准音时，最多用几句。 */
export const REFERENCE_VOICE_TAKES_MAX = 6;

/** 标准音从哪里来：选好的音色的试听，或者主人挑的几句配音，按先后。 */
export const referenceVoiceSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('sample') }),
  z.strictObject({
    kind: z.literal('takes'),
    jobIds: z
      .array(z.uuid())
      .min(1, '请至少选一句配音')
      .max(REFERENCE_VOICE_TAKES_MAX, `最多选 ${REFERENCE_VOICE_TAKES_MAX} 句`),
  }),
]);
export type ReferenceVoiceSource = z.infer<typeof referenceVoiceSourceSchema>;
export const newReferenceVoiceSchema = z.strictObject({
  requestId: z.uuid(),
  source: referenceVoiceSourceSchema,
});

/** 一段做好的标准音。没有定稿的只能听，不能用。 */
export interface ReferenceVoice {
  id: string;
  mediaId: string;
  durationMs: number;
  source: ReferenceVoiceSource['kind'];
  createdAt: string;
  approvedAt: string | null;
}
/** 能拿来做标准音的一句配音。 */
export interface ReferenceVoiceTake {
  jobId: string;
  mediaId: string;
  durationMs: number;
  text: string;
  shotNumber: number | null;
}
/** 一个角色的标准音现在怎么样，不带能挑的配音。角色页和设定页用同一份。 */
export interface VoiceState {
  characterId: string;
  voiceId: string | null;
  /** 选的是真的音色。模拟的提示音做不了标准音，要换一个。 */
  isRealVoice: boolean;
  /** 现在用着的。 */
  approved: ReferenceVoice | null;
  /** 刚做好、还没有定稿的。 */
  draft: ReferenceVoice | null;
  /** 选好的音色有没有试听能用，没有时写明为什么。 */
  sample: { mediaId: string; durationMs: number } | null;
  sampleProblem: string;
  /** 主人后来换过音色，定稿的标准音还是以前那个的。照样能用。 */
  isVoiceChanged: boolean;
  /** 刚做好的那一段也是照以前的音色做的，不用听了。 */
  isDraftOld: boolean;
}
export interface ReferenceVoices extends VoiceState {
  takes: ReferenceVoiceTake[];
}
/** 设定页“角色的声音”里的一个人。 */
export interface SpeakerVoice extends VoiceState {
  name: string;
  /** 音色的名称。没有选为 null。 */
  voiceName: string | null;
  /** 几个镜头等着他的声音才能拍。照配音拍的、已经配好音的不算。 */
  shots: number;
  lines: number;
  /** 选好的真的音色还没有试听。没有选、选的是模拟的，或者已经有试听了，是 null。 */
  audition: Audition | null;
}
/** 给一个音色做试听：多少钱，现在能不能做。同一个音色几个人用的，做一次就都有了。 */
export interface Audition extends Omit<VoiceSample, 'result'> {
  /** 现在为什么做不了，例如没有密钥。能做时是空的。 */
  blocked: string;
}
export interface WorkVoices {
  /** 有镜头要照标准音说。没有时，标准音只在成片页重说台词时用得上，不做也能拍。 */
  isNeeded: boolean;
  /** 有台词的角色，按新建的先后。 */
  people: SpeakerVoice[];
}

/**
 * 一个人的标准音到哪一步了。pick：还没有选真的音色；audition：选了，还没有做过试听，要先花几分钱做一次；make：有试听，能做，还没有
 * 做；listen：做好了，等主人听；ready：正在用；remake：换过音色，要重做，以前那一段照样用着，新的音色不一定有试听。
 */
export type VoiceStep = 'pick' | 'audition' | 'make' | 'listen' | 'ready' | 'remake';
export function voiceStepOf({
  isRealVoice,
  approved,
  draft,
  sample,
  isVoiceChanged,
  isDraftOld,
}: VoiceState): VoiceStep {
  if (draft && !isDraftOld) return 'listen';
  if (approved && !isVoiceChanged) return 'ready';
  if (!isRealVoice) return 'pick';
  if (approved) return 'remake';
  return sample ? 'make' : 'audition';
}
/** 还挡着镜头的人：要他的声音，又没有定稿的标准音。 */
export const lacksVoice = ({ shots, approved }: Pick<SpeakerVoice, 'shots' | 'approved'>) =>
  shots > 0 && approved === null;

// ---- 自动核对 ----

/** 一句台词听写出来怎么样。时间从视频的开头算起，是实际说的时候。 */
export interface CheckedLine extends TimeSpan {
  lineId: string;
  /** 听写出来的字。 */
  said: string;
  /** 漏掉的、说错的字，照台词的先后。 */
  missed: string;
  /** 这一句一共几个字，错了几个，连着最多错几个。 */
  total: number;
  wrong: number;
  wrongInRow: number;
  /** 比标准音轻多少分贝，更响的是负数。 */
  quieterDb?: number;
}
/** 对一条重说的声音听写、量相似度的结果。只有这个人自己的几句。 */
export interface SpeechCheck {
  lines: CheckedLine[];
  /** 别人的几句在这条声音里几时说。拍的时候就照标准音说的，要照这个请他们重说。 */
  others?: (TimeSpan & { lineId: string })[];
  /** 台词以外多说的话。 */
  extra: string;
  /** 和标准音有多像，-1 到 1。话太短、量不准时为 null。 */
  alike: number | null;
}

/** 只有这么一两个字的，例如大吼一声，和平常说话差得多，相似度不准：真的听着没问题的也只有 0.34 到 0.4。 */
const SHORT_LINE = 2;
export const isShortLine = (text: string): boolean =>
  (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) <= SHORT_LINE;

/** 像到这个程度才算同一个人。照标准音重说的在 0.75 以上，换一个角色到不了 0.45。 */
export const SAME_VOICE = 0.65;
/** 听写自己也会错，所以错这么多以内的不算，但是连着错两个字的算。 */
const WRONG_SHARE = 0.15;
const WRONG_IN_ROW = 2;
/**
 * 比标准音轻这么多分贝，就像耳语：画面里嘴张得很小的，字和音色可能照样算对。真的机器上重说的 84 句，正常的最多轻 1 分贝，没
 * 有音高的 10 句轻 11 到 30 分贝。
 */
export const WHISPER_DB = 10;
/** 多出一个字，多半是把别的声音听成了字。 */
const EXTRA_MAX = 1;

/** ok：自动放进成片。bad：有不对的地方，主人听过说对才用。unchecked：没有核对，也要主人听过。 */
export type SpeechVerdict = 'ok' | 'bad' | 'unchecked';
export interface JudgedSpeech {
  verdict: SpeechVerdict;
  /** 哪里不对，只有编号和数字，没有台词的内容。 */
  problems: string[];
  /** 和台词有关的内容，给人看，或者放进 agent 的 data。 */
  details: string[];
}

/** 一句的字全错，再短也算：可能一声都没有出。 */
const isLineWrong = ({ total, wrong, wrongInRow }: CheckedLine) =>
  total > 0 &&
  (wrong >= total || wrongInRow >= WRONG_IN_ROW || wrong > Math.max(1, total * WRONG_SHARE));

/** numberOf 给出一句台词怎么称呼，例如“镜头 3 第 1 句”。 */
export function judgeSpeech(
  check: SpeechCheck | null,
  numberOf: (lineId: string) => string,
): JudgedSpeech {
  if (!check) return { verdict: 'unchecked', problems: [], details: [] };
  const { lines, extra, alike } = check;
  const wrong = lines.filter(isLineWrong);
  // 只听得懂中文，一个汉字都没有的对不了。
  const unread = lines.filter(({ total }) => total === 0);
  const hasExtra = [...extra].length > EXTRA_MAX;
  const faint = lines.filter(({ quieterDb = 0 }) => quieterDb >= WHISPER_DB);
  const isOther = alike !== null && alike < SAME_VOICE;
  const problems = [
    ...wrong.map(({ lineId }) => `${numberOf(lineId)}像是漏了字或者说错了`),
    ...faint.map(({ lineId }) => `${numberOf(lineId)}声音太轻，像耳语`),
    ...(hasExtra ? ['像是多说了台词里没有的话'] : []),
    ...(isOther
      ? [
          `听起来不像标准音，相似度 ${(Math.floor(alike * 100) / 100).toFixed(2)}，低于 ${SAME_VOICE}`,
        ]
      : []),
  ];
  const details = [
    ...wrong.map(
      ({ lineId, said, missed }) =>
        `${numberOf(lineId)}听写出来是“${said || '（没有听到）'}”${missed ? `，没有对上的字：${missed}` : ''}`,
    ),
    ...(hasExtra ? [`多出来的话：“${extra}”`] : []),
  ];
  if (problems.length > 0) return { verdict: 'bad', problems, details };
  return {
    verdict: unread.length > 0 ? 'unchecked' : 'ok',
    problems: unread.map(({ lineId }) => `${numberOf(lineId)}没有汉字，听写核对不了`),
    details,
  };
}

/** 几个人的合在一起：有一个不行就是不行。 */
export const worstOf = (verdicts: readonly SpeechVerdict[]): SpeechVerdict =>
  verdicts.includes('bad') ? 'bad' : verdicts.includes('unchecked') ? 'unchecked' : 'ok';

// ---- 接成一条 ----

/** 前一个人说完和后一个人开口差这么多以内的不算叠着：听写的时间只准到这样。 */
export const OVERLAP_MS = 150;
/** 几个人各说各的，接起来时前一个人还没有说完、后一个人就开口的，是哪两句。换人的地方会切掉前一个人的后半截。 */
export const findCutOff = <Line extends TimeSpan & { speakerId: string }>(
  lines: readonly Line[],
): { line: Line; next: Line }[] =>
  lines.flatMap((line, index) => {
    const next = lines[index + 1];
    return next && next.speakerId !== line.speakerId && line.endMs - next.startMs > OVERLAP_MS
      ? [{ line, next }]
      : [];
  });

/** 重说之后，一句台词几时说。 */
export interface RevoicedLine extends TimeSpan {
  lineId: string;
  /** 说的是哪几个字。之后改了台词，就不再用。 */
  text: string;
}

/**
 * 整条声音里哪一段用谁的：在两句之间的空隙中间换人。lines 要按先后，返回的首尾相接，从 0 到 totalMs。
 */
export function splitBySpeaker(
  lines: readonly (TimeSpan & { speakerId: string })[],
  totalMs: number,
): (TimeSpan & { speakerId: string })[] {
  const parts: (TimeSpan & { speakerId: string })[] = [];
  let lastEndMs = 0;
  for (const { speakerId, startMs, endMs } of lines) {
    const last = parts.at(-1);
    if (!last) parts.push({ speakerId, startMs: 0, endMs: totalMs });
    else if (last.speakerId !== speakerId) {
      const atMs = Math.round((lastEndMs + Math.max(startMs, lastEndMs)) / 2);
      last.endMs = atMs;
      parts.push({ speakerId, startMs: atMs, endMs: totalMs });
    }
    lastEndMs = Math.max(lastEndMs, endMs);
  }
  return parts.filter(({ startMs, endMs }) => endMs > startMs);
}
