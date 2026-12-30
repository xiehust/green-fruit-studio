import type { EpisodeTimeline } from '@green-fruit/shared';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { IDLE, PreviewPlayer, playing } from './player.ts';
import { usePreferences } from './preferences.ts';

/** 放出来会不一样的内容。voice 只是说明，声音真的换了时 picture 会变。 */
const contentOf = ({ shots, scenes }: EpisodeTimeline) =>
  JSON.stringify([scenes, shots.map(({ state, active, voice, ...content }) => content)]);

/** 画面、台词或时间变了的镜头，写成编号。只是先后变了，或者删了镜头时，可能一个都没有。 */
function changedNumbers(before: EpisodeTimeline, after: EpisodeTimeline): number[] {
  const known = new Map(before.shots.map((one) => [one.shotId, one]));
  const own = ({
    picture,
    lines,
    action,
    size,
    startMs,
    endMs,
  }: EpisodeTimeline['shots'][number]) =>
    JSON.stringify([
      picture,
      lines.map((line) => [line.text, line.speech, line.endMs - line.startMs]),
      [action, size, endMs - startMs],
    ]);
  return after.shots.flatMap((shot) => {
    const old = known.get(shot.shotId);
    return old && own(old) === own(shot) ? [] : shot.number;
  });
}

/** 每个镜头从几时放到几时。 */
const spansOf = ({ shots }: EpisodeTimeline) =>
  JSON.stringify(shots.map(({ shotId, startMs, endMs }) => [shotId, startMs, endMs]));

const nothing = () => () => {};

/** 正在放哪个镜头，没有在放时为 null。页面用它做个记号，不要用它换选中的镜头。 */
export const usePlayingShot = () => useSyncExternalStore(playing.subscribe, playing.get);

/**
 * 把播放器放进页面。停着时清单一有变化就换上；在放时不打断，update 不为 null，由人决定什么时候换。
 */
export function usePreviewPlayer(
  latest: EpisodeTimeline,
  start: {
    /** 一开始停在哪个镜头。 */
    shotId: string | null;
    /** 或者停在哪个时间。 */
    ms: number | undefined;
    /** 马上开始放。 */
    plays: boolean;
    /** 主人在这一页改了什么。它变了，正在放也马上换上。 */
    revision?: string | undefined;
    /** 和导出来的一模一样，见 PreviewPlayer。 */
    isExact?: boolean;
  },
) {
  const host = useRef<HTMLDivElement>(null);
  const [player, setPlayer] = useState<PreviewPlayer | null>(null);
  const [shown, setShown] = useState(latest);
  const first = useRef({ ...start, timeline: latest });
  useEffect(() => {
    if (!host.current) return;
    const { timeline, shotId, ms, plays, isExact } = first.current;
    const created = new PreviewPlayer(host.current, timeline, { isExact });
    if (ms === undefined) {
      created.seekToShot(timeline.shots.findIndex((shot) => shot.shotId === shotId));
    } else created.seek(ms);
    if (plays) void created.play();
    setPlayer(created);
    return () => {
      created.destroy();
      setPlayer(null);
    };
  }, []);

  const state = useSyncExternalStore(
    player?.subscribe ?? nothing,
    player?.getState ?? (() => IDLE),
  );
  const { volume, isMuted } = usePreferences();
  useEffect(() => player?.setVolume(isMuted ? 0 : volume), [player, volume, isMuted]);

  const shownRevision = useRef(start.revision);
  const isOwnChange = start.revision !== shownRevision.current;
  const isStale = latest !== shown && contentOf(latest) !== contentOf(shown);
  const apply = useCallback(() => {
    // 只是进度变了时，不用动播放器。
    if (isStale) player?.setTimeline(latest);
    first.current = { ...first.current, timeline: latest };
    shownRevision.current = start.revision;
    setShown(latest);
  }, [player, latest, isStale, start.revision]);
  useEffect(() => {
    if (player && latest !== shown && (isOwnChange || !(state.isPlaying && isStale))) apply();
  }, [player, latest, shown, state.isPlaying, isStale, isOwnChange, apply]);

  const isWaiting = isStale && state.isPlaying && !isOwnChange;
  return {
    host,
    player,
    state,
    shown,
    update: isWaiting ? { numbers: changedNumbers(shown, latest), apply } : null,
    /** 等着换上的那一份，每个镜头的时间也变了。 */
    isMoved: isWaiting && spansOf(shown) !== spansOf(latest),
  };
}
