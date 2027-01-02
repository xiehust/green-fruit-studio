import {
  type FinalSettings,
  fillLyrics,
  LYRIC_MIN_MS,
  type Lyric,
  lyricsFrom,
  type TimedMusic,
  type TimelineShot,
} from '@green-fruit/shared';
import { AudioLines, Mic, Play, Timer } from 'lucide-react';
import { type RefObject, useMemo } from 'react';
import { Link } from 'react-router';
import { musicPath } from '../links.ts';
import type { PreviewPlayer } from '../preview/player.ts';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { Switch } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { SecondsField } from '../ui/SecondsField.tsx';

/** 听一句时，从开口之前这么久放起。 */
const BEFORE_MS = 500;

/**
 * 哪几句台词是唱的，在歌里几时唱。字幕照这个时间出，不用配音。shots 是照现在的设置排好的，刚标成唱的时候，先照它所在的镜头
 * 估一个时间。
 */
export function LyricsPanel({
  workId,
  shots,
  song,
  music,
  lyrics,
  onChange,
  player,
}: {
  workId: string;
  shots: readonly TimelineShot[];
  song: TimedMusic;
  music: NonNullable<FinalSettings['music']>;
  lyrics: readonly Lyric[];
  onChange: (lyrics: Lyric[]) => void;
  player: RefObject<PreviewPlayer | null>;
}) {
  const { fromMs, atMs = 0 } = music;
  const inSong = (episodeMs: number) =>
    Math.min(song.durationMs, Math.max(0, Math.round(episodeMs - atMs + fromMs)));
  const inEpisode = (songMs: number) => songMs - fromMs + atMs;
  const lines = shots.flatMap((shot) => shot.lines.map((line) => ({ ...line, shot })));
  const { phrases } = song;
  const texts = JSON.stringify(lines.map(({ lineId, text }) => ({ lineId, text })));
  /** 歌词对好的时间，台词和歌词一字不差的才有。 */
  const found = useMemo(
    () => (phrases ? lyricsFrom(phrases, JSON.parse(texts), fromMs) : []),
    [phrases, texts, fromMs],
  );
  const lyricOf = new Map(lyrics.map((one) => [one.lineId, one]));
  /**
   * 歌词里找得到的用对好的时间。别的先照镜头的起止估：几句在一个镜头里的平分。镜头为了念完台词延长的，标成唱的之后就不延
   * 长了；isAll 是前面的也一起标，它们延长的也要减掉。
   */
  const guess = ({ lineId, shot }: (typeof lines)[number], isAll = false): Lyric => {
    const known = found.find((one) => one.lineId === lineId);
    if (known) return known;
    const index = shot.lines.findIndex((one) => one.lineId === lineId);
    const before = shots.slice(0, shots.indexOf(shot));
    const earlierMs = isAll ? before.reduce((sum, one) => sum + one.extendedMs, 0) : 0;
    const from = shot.startMs - earlierMs;
    const share = (shot.endMs - shot.startMs - shot.extendedMs) / shot.lines.length;
    const startMs = Math.min(song.durationMs - LYRIC_MIN_MS, inSong(from + index * share));
    const endMs = Math.max(startMs + LYRIC_MIN_MS, inSong(from + (index + 1) * share));
    return { lineId, startMs, endMs };
  };
  /** 重新写过的，就不再是照原来那首的。 */
  const set = ({ lineId, startMs, endMs }: Lyric) =>
    onChange([...lyrics.filter((one) => one.lineId !== lineId), { lineId, startMs, endMs }]);
  const rest = lines.filter(({ lineId }) => !lyricOf.has(lineId));
  /** 照歌词填会变的那几句。 */
  const fresh = found.filter(({ lineId, startMs, endMs }) => {
    const own = lyricOf.get(lineId);
    return own?.startMs !== startMs || own.endMs !== endMs;
  });
  const own = new Set(lines.map(({ lineId }) => lineId));
  const old = lyrics.filter(({ lineId, outdated }) => outdated && own.has(lineId)).length;
  const beyond = lyrics.filter(({ endMs }) => endMs > song.durationMs).length;
  return (
    <div className="inspector-section">
      <h2>唱的台词</h2>
      {lines.length === 0 ? (
        <p className="muted">这一集没有台词。歌词写成台词之后，就能在这里对好时间。</p>
      ) : (
        <p className="muted">
          标成唱的，不用配音，字幕照歌里的时间出。时间从歌的开头算起，
          {phrases ? '和歌词一字不差的用对好的时间，别的先照镜头估。' : '没有调过的是照镜头估的。'}
        </p>
      )}
      {(old > 0 || beyond > 0) && (
        <Notice tone="warning">
          {old > 0 &&
            `换过歌，有 ${old} 句${phrases ? '在新的歌词里找不到，' : ''}时间还是照原来那首的，下面标出来了，要重新对。`}
          {beyond > 0 && `有 ${beyond} 句的时间超出了这首歌，歌放完了字幕还会出。`}
        </Notice>
      )}
      {lines.length > 0 && !phrases && (
        <p className="muted">
          这首歌还没有对过歌词。去<Link to={musicPath(workId)}>“音乐”页</Link>
          对好，每句的时间就能直接用。
        </p>
      )}
      {fresh.length > 0 && (
        <div className="actions">
          <Button
            size="small"
            icon={AudioLines}
            onClick={() => onChange(fillLyrics(lyrics, fresh))}
          >
            照歌词的时间填 {fresh.length} 句
          </Button>
        </div>
      )}
      {rest.length > 1 && (
        <div className="actions">
          <Button
            size="small"
            icon={Mic}
            onClick={() => onChange([...lyrics, ...rest.map((line) => guess(line, true))])}
          >
            {rest.length === lines.length ? '全部标成唱的' : `其余 ${rest.length} 句也标成唱的`}
          </Button>
        </div>
      )}
      {lines.map((line) => {
        const lyric = lyricOf.get(line.lineId);
        const name = `“${line.text}”`;
        const here = () => inSong(player.current?.position ?? 0);
        return (
          <fieldset key={line.lineId} className="final-lyric" aria-label={line.text}>
            <Switch
              checked={lyric !== undefined}
              onChange={(on) =>
                on
                  ? set(guess(line))
                  : onChange(lyrics.filter(({ lineId }) => lineId !== line.lineId))
              }
            >
              <span className="visually-hidden">镜头 {line.shot.number} 这一句是唱的：</span>
              {line.text}
            </Switch>
            <span className="final-lyric-side">
              镜头 {line.shot.number}
              {lyric?.outdated && <Badge tone="warn">照原来那首的</Badge>}
              {lyric && (
                <IconButton
                  unlocked
                  icon={Play}
                  size="small"
                  label={`听${name}`}
                  onClick={() => {
                    player.current?.pause();
                    player.current?.seek(inEpisode(lyric.startMs) - BEFORE_MS);
                    void player.current?.play();
                  }}
                />
              )}
            </span>
            {lyric && (
              <div className="final-times">
                <SecondsField
                  label={`${name}从歌的第几秒开始`}
                  hideLabel
                  value={lyric.startMs}
                  max={lyric.endMs - LYRIC_MIN_MS}
                  onChange={(startMs) => set({ ...lyric, startMs })}
                />
                <IconButton
                  icon={Timer}
                  size="small"
                  label={`${name}从播放头停着的地方开始`}
                  onClick={() => {
                    const startMs = Math.min(here(), song.durationMs - LYRIC_MIN_MS);
                    set({
                      ...lyric,
                      startMs,
                      endMs: Math.max(lyric.endMs, startMs + LYRIC_MIN_MS),
                    });
                  }}
                />
                <span aria-hidden="true">到</span>
                <SecondsField
                  label={`${name}到歌的第几秒结束`}
                  hideLabel
                  value={lyric.endMs}
                  min={lyric.startMs + LYRIC_MIN_MS}
                  max={song.durationMs}
                  onChange={(endMs) => set({ ...lyric, endMs })}
                />
                <IconButton
                  icon={Timer}
                  size="small"
                  label={`${name}到播放头停着的地方结束`}
                  onClick={() => {
                    const endMs = Math.max(here(), LYRIC_MIN_MS);
                    set({
                      ...lyric,
                      endMs,
                      startMs: Math.min(lyric.startMs, endMs - LYRIC_MIN_MS),
                    });
                  }}
                />
              </div>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}
