import {
  type HeardDifference,
  MUSIC_LIMITS,
  type MusicJobKind,
  type MusicMakes,
  type MusicProtocol,
  type Protocol,
  type SongTiming,
  sungCharacters,
  sungLines,
  toStorable,
} from '@green-fruit/shared';
import { z } from 'zod';
import type { VendorIdentity } from './video.ts';

/*
 * 做音乐的模型，见 ADR 0040。一个只做歌，或者只做配乐。接新的一家时，在 MUSIC_MODELS 里加一行，再实现 MusicVendor；收费的
 * free 填 false，预算和批准照别的任务一样走。
 */

export interface MusicModel {
  /** 任务靠它认出是哪一个，也是主人选的编号。 */
  model: string;
  label: string;
  makes: MusicMakes;
  /** 真的做，但不收钱，例如自部署的。 */
  free: boolean;
  /** 一首多少分。 */
  cents: number;
  protocol: Protocol;
  priceNote: string;
  /** 能不能给一首现成的歌对歌词、分人声。 */
  listens: boolean;
}

const OWN = {
  free: true,
  cents: 0,
  priceNote: 'studio 不另外计费，机器的费用按你自己的开机时间算',
} as const;

export const SELF_HOSTED_YUE2: MusicModel & { protocol: MusicProtocol } = {
  ...OWN,
  model: 'self-hosted-yue2',
  label: '自部署 YuE2',
  makes: 'song',
  protocol: 'self_hosted_yue2',
  listens: true,
};
export const SELF_HOSTED_STABLE_AUDIO: MusicModel & { protocol: MusicProtocol } = {
  ...OWN,
  model: 'self-hosted-stable-audio',
  label: '自部署 Stable Audio 3',
  makes: 'score',
  protocol: 'self_hosted_stable_audio',
  listens: false,
};

/** 能选的全部音乐模型。数据库的 is_on_own_machine 也写了自部署的几个，加一个要另写迁移。 */
export const MUSIC_MODELS: readonly MusicModel[] = [SELF_HOSTED_YUE2, SELF_HOSTED_STABLE_AUDIO];
export const findMusicModel = (id: string) => MUSIC_MODELS.find(({ model }) => model === id);
/** 给现成的歌对歌词、分人声用哪个。 */
export const LISTENING_MODEL = SELF_HOSTED_YUE2;

/** 交给任务的快照。执行时只读它。 */
export interface MusicInput {
  /** 给人看的，例如“海风电台 · 2 号”。 */
  title: string;
  name: string;
  /** 原样留着主人写的，发出去的时候才换写法，见 toModelLyrics。配乐为空。 */
  lyrics: string;
  /** 歌的风格，或者配乐的描述。对歌词的为空。 */
  style: string;
  /** 配乐多长。歌由模型自己定。 */
  seconds: number | null;
  seed: number;
  /** 对歌词、分人声的是哪一段，和它的文件。 */
  source: { musicId: string; mediaId: string } | null;
  /** 只有模拟的才看，这里总是 success。 */
  scenario: string;
}

export interface MusicRequestToVendor
  extends Pick<MusicInput, 'lyrics' | 'style' | 'seconds' | 'seed'> {
  jobId: string;
  kind: MusicJobKind;
  /** 要对歌词的那首歌，FLAC。 */
  song: Uint8Array | null;
  /** 机器确实开着，马上要做。只用来更新界面，不能抛出错误。 */
  onReady?: () => Promise<void>;
  /** 人不等了。 */
  signal?: AbortSignal;
}

/** 一次请求就有结果，没有任务编号。错误的分法和 ImageVendor 一样。 */
export interface MusicVendor extends VendorIdentity {
  /** 机器一直没有开时，等多久就不再等。只有自己部署的才填。 */
  giveUpAfterMs?: number;
  make(request: MusicRequestToVendor): Promise<{
    /** 原样存下来的内容，之后由 openPack 拆开。 */
    pack: Uint8Array;
    /** 按实际用量算的钱。不填就是报的价。 */
    cents?: number | null;
  }>;
}

// ---- 每句几时唱 ----

const seconds = z.number().min(0).max(3600);
const characterSchema = z.object({ text: z.string().max(40), start: seconds, end: seconds });
const listeningSchema = z.object({
  bpm: z.number().positive().max(1000).nullable(),
  beats: z.array(seconds).max(5000),
  downbeats: z.array(seconds).max(5000),
  differences: z
    .array(
      z.object({
        kind: z.enum(['missing', 'extra', 'different']),
        at: z.int().min(0),
        wanted: z.string().max(3000),
        heard: z.string().max(3000),
      }),
    )
    .max(3000),
  lines: z
    .array(
      z.object({
        section: z.string().max(100),
        text: z.string().max(3000),
        start: seconds,
        end: seconds,
        clear: z.number().min(0).max(1),
        characters: z.array(characterSchema).max(3000),
      }),
    )
    .max(1000),
});
const ms = (value: number) => Math.round(value * 1000);

/**
 * 读机器对出来的时间。它是外面来的，不相信任何一项：不是从小到大的、超出歌的长度的、和歌词对不上的，都当作没有对成，返回
 * 原因；歌照样留下。
 */
export function readListening(
  text: string,
  { durationMs, lyrics }: { durationMs: number; lyrics: string },
): SongTiming | { problem: string } {
  const broken = { problem: '机器给的歌词时间不对，没有用' };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return broken;
  }
  const parsed = listeningSchema.safeParse(json);
  if (!parsed.success) return broken;
  const { bpm, beats, downbeats, lines, differences } = parsed.data;
  // 转成 WAV 之后可能短一点点。
  const latest = durationMs + 500;
  const clamp = (value: number) => Math.min(ms(value), durationMs);
  const isRising = (values: readonly number[]) =>
    values.every((value, index) => index === 0 || value >= (values[index - 1] ?? 0));
  const all = lines.flatMap(({ characters }) => characters);
  const isSung =
    all.map((one) => one.text).join('') === sungLines(lyrics).flatMap(sungCharacters).join('') &&
    lines.every((line) => line.characters.length > 0 && line.end >= line.start) &&
    all.every(({ start, end }) => end >= start);
  // 一处不一样说的是歌词里的几个字，不会超出去；加起来也不会比歌词还多。
  const wanted = differences.map((one) => sungCharacters(one.wanted).length);
  const isAbout =
    differences.every(({ at }, index) => at + (wanted[index] ?? 0) <= all.length) &&
    wanted.reduce((sum, one) => sum + one, 0) <= all.length &&
    differences.length <= 2 * all.length + 1;
  const times = [...beats, ...downbeats, ...lines.map(({ end }) => end)];
  if (
    !isSung ||
    !isAbout ||
    !isRising(all.map(({ start }) => start)) ||
    !isRising(beats) ||
    !isRising(downbeats) ||
    times.some((time) => ms(time) > latest)
  ) {
    return broken;
  }
  return {
    durationMs,
    bpm: bpm && Math.round(bpm * 10) / 10,
    beats: beats.map(clamp),
    downbeats: downbeats.map(clamp),
    lines: lines.map(({ section, text: line, start, end, clear, characters }) => ({
      section: toStorable(section),
      text: toStorable(line),
      startMs: clamp(start),
      endMs: clamp(end),
      clear,
      characters: characters.map((one) => ({
        text: toStorable(one.text),
        startMs: clamp(one.start),
        endMs: clamp(one.end),
      })),
    })),
    differences: differences.map(
      (one): HeardDifference => ({
        ...one,
        wanted: toStorable(one.wanted),
        heard: toStorable(one.heard),
      }),
    ),
  };
}
/**
 * 歌做出来了，但要告诉主人的：没有唱完，或者没有一份谱合适。机器写的是英文的细节，这里换成他看得懂的。没有要说的为空字符串。
 */
export function describeResult(text: string): string {
  let said: { cut_short?: unknown; problems?: unknown } | null = null;
  try {
    said = JSON.parse(text);
  } catch {
    return '';
  }
  return [
    said?.cut_short === true && '可能没有唱完，模型到了上限。词短一些再出',
    Array.isArray(said?.problems) &&
      said.problems.length > 0 &&
      '写了几份谱都不太合适，用的是最接近的一份，可能漏唱、多唱，或者前奏很长',
  ]
    .filter(Boolean)
    .join('；');
}

/** 机器交回来的一份里有哪几个文件，各最多多大。上限照最长的歌、无损压缩算，多留一些。 */
export const PACK_FILES: Record<Exclude<MusicJobKind, 'score'>, Record<string, number>> = {
  song: { 'song.flac': 160e6, 'listening.json': 4e6, 'result.json': 1e6 },
  song_parts: { 'vocals.flac': 120e6, 'accompaniment.flac': 120e6, 'listening.json': 4e6 },
};
/** 太长的歌机器要听很久，交回来的也太大。 */
export const LISTENING_MAX_MS = Math.min(7 * 60_000, MUSIC_LIMITS.maxMs);
