import { z } from 'zod';
import {
  type EpisodeTimeline,
  layOutShots,
  type ShotTiming,
  type TimelineShot,
} from './timeline.ts';

/*
 * 歌，和唱的台词。歌是这一集的主声；唱的台词记着它在歌里的起止，字幕跟着歌走，不跟着镜头走，也不用配音。见 ADR 0038。
 */

/** 成片的设置里选的那段音乐，这里只看它怎么放。 */
export type ChosenMusic = {
  fromMs: number;
  role?: 'song' | undefined;
  atMs?: number | undefined;
} | null;

/** 音乐是这一集的主声。 */
export const isSong = (music: ChosenMusic): boolean => music?.role === 'song';

/** 一句唱的至少这么长。 */
export const LYRIC_MIN_MS = 100;
const ms = z
  .int()
  .min(0)
  .max(24 * 60 * 60_000);
/** 一句唱的台词，时间从歌的开头算起。 */
export const lyricSchema = z
  .strictObject({
    lineId: z.uuid(),
    startMs: ms,
    endMs: ms,
    /** 换过歌，这一句在新的歌词里找不到，时间还是照原来那首的。重新写过时间就没有了。 */
    outdated: z.literal(true).optional(),
  })
  .refine(({ startMs, endMs }) => endMs - startMs >= LYRIC_MIN_MS, '唱完要在开口之后');
export interface Lyric {
  lineId: string;
  startMs: number;
  endMs: number;
  outdated?: true | undefined;
}

/** 唱的不排在镜头里，也不会为了念完把镜头延长，所以后面的镜头会往前移。sung 是哪几句。 */
export function layOutSung(
  shots: readonly TimelineShot[],
  sung: ReadonlySet<string>,
): TimelineShot[] {
  let next = 0;
  return shots.map((shot) => {
    const startMs = next;
    const hasSung = shot.lines.some(({ lineId }) => sung.has(lineId));
    const own = hasSung ? withoutSung(shot, sung) : shot;
    next = startMs + own.endMs - own.startMs;
    const byMs = startMs - own.startMs;
    if (byMs === 0) return own;
    return {
      ...own,
      startMs,
      endMs: next,
      lines: own.lines.map((line) => ({
        ...line,
        startMs: line.startMs + byMs,
        endMs: line.endMs + byMs,
      })),
    };
  });
}

function withoutSung(shot: TimelineShot, sung: ReadonlySet<string>): TimelineShot {
  const spoken = shot.lines.filter(({ lineId }) => !sung.has(lineId));
  const [timing] = layOutShots([
    {
      durationMs: shot.endMs - shot.startMs - shot.extendedMs,
      lines: spoken.map(({ recordedMs, pauseMs }) => ({ durationMs: recordedMs, pauseMs })),
    },
  ]);
  const { lines: spans, ...times } = timing as ShotTiming;
  const moved = new Map(spoken.map(({ lineId }, index) => [lineId, spans[index]]));
  const { picture } = shot;
  return {
    ...shot,
    startMs: shot.startMs + times.startMs,
    endMs: shot.startMs + times.endMs,
    extendedMs: times.extendedMs,
    voice: 'files',
    hasExtraSound: false,
    picture:
      picture.kind === 'video'
        ? {
            ...picture,
            soundId: null,
            toMs: Math.min(picture.ownToMs, picture.fromMs + times.endMs - times.startMs),
          }
        : picture,
    lines: shot.lines.map((line) => {
      const span = moved.get(line.lineId);
      return span
        ? { ...line, startMs: shot.startMs + span.startMs, endMs: shot.startMs + span.endMs }
        : // 时间由 placeLyrics 写上。
          {
            ...line,
            startMs: shot.startMs,
            endMs: shot.startMs,
            speech: null,
            sung: true as const,
          };
    }),
  };
}

/** 唱的台词在成片里几时出来：歌从哪里开始放，它就跟着挪。没有放到的那几句没有长度。镜头都裁好之后才算。 */
export function placeLyrics(
  { shots, durationMs }: Pick<EpisodeTimeline, 'shots' | 'durationMs'>,
  lyrics: readonly Lyric[],
  music: ChosenMusic,
): TimelineShot[] {
  if (!music || !isSong(music) || lyrics.length === 0) return [...shots];
  const { fromMs, atMs = 0 } = music;
  const lyricOf = new Map(lyrics.map((one) => [one.lineId, one]));
  const inside = (at: number) => Math.min(durationMs, Math.max(atMs, atMs + at - fromMs));
  return shots.map((shot) =>
    shot.lines.some(({ sung }) => sung)
      ? {
          ...shot,
          lines: shot.lines.map((line) => {
            const lyric = line.sung && lyricOf.get(line.lineId);
            return lyric
              ? { ...line, startMs: inside(lyric.startMs), endMs: inside(lyric.endMs) }
              : line;
          }),
        }
      : shot,
  );
}
