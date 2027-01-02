import { mediaUrl } from '@green-fruit/shared';
import { Pause, Play } from 'lucide-react';
import {
  memo,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { clock } from '../preview/words.ts';
import { peaksOf } from '../shot/waveform.ts';
import { IconButton } from '../ui/Button.tsx';

/** 一首歌画这么多根竖线，太窄的屏幕上会挤在一起，所以不再多。 */
const BARS = 160;

export interface SongPlayerHandle {
  /** 从这里开始放。 */
  playFrom(atMs: number): void;
}

/** 一首歌或一段配乐：播放、波形和时间。拖波形能从中间听。 */
export function SongPlayer({
  mediaId,
  durationMs,
  label,
  onTime,
  ref,
}: {
  mediaId: string;
  durationMs: number;
  label: string;
  /** 放到哪里了，每一帧说一次；停下时是 null。 */
  onTime?: (atMs: number | null) => void;
  ref?: Ref<SongPlayerHandle>;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const bars = useRef<HTMLSpanElement>(null);
  const [isPlaying, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const tell = useRef(onTime);
  useEffect(() => {
    tell.current = onTime;
  });
  // 每首都要把整个文件读来算，所以滚到看得见才读。
  useEffect(() => {
    const element = bars.current;
    if (!element) return;
    let gone = false;
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
      seen.disconnect();
      peaksOf(mediaId, BARS).then(
        (found) => !gone && setPeaks(found),
        // 画不出来不影响听。
        () => {},
      );
    });
    seen.observe(element);
    return () => {
      gone = true;
      seen.disconnect();
    };
  }, [mediaId]);
  const show = useCallback(
    (ms: number) => {
      setAt(Math.round(ms / 100) * 100);
      bars.current?.style.setProperty('--at', `${Math.min(100, (ms / durationMs) * 100)}%`);
    },
    [durationMs],
  );
  // 依赖里不能有每次都会变的：外面会跟着它重画，那样就停不下来。
  useEffect(() => {
    const element = audio.current;
    if (!isPlaying || !element) return;
    let frame = 0;
    const follow = () => {
      show(element.currentTime * 1000);
      tell.current?.(element.currentTime * 1000);
      frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => {
      cancelAnimationFrame(frame);
      tell.current?.(null);
    };
  }, [isPlaying, show]);
  const play = () => void audio.current?.play().catch(() => setFailed(true));
  const seek = (ms: number) => {
    if (audio.current) audio.current.currentTime = ms / 1000;
    show(ms);
  };
  useImperativeHandle(ref, () => ({
    playFrom(ms) {
      seek(ms);
      play();
    },
  }));
  return (
    <div className="song-player">
      <IconButton
        unlocked
        className="song-play"
        icon={isPlaying ? Pause : Play}
        label={`${isPlaying ? '暂停' : '播放'}${label}`}
        onClick={() => {
          if (audio.current?.paused) play();
          else audio.current?.pause();
        }}
      />
      <span ref={bars} className="song-bars">
        <Bars peaks={peaks} />
        <input
          type="range"
          aria-label={`${label}的进度`}
          aria-valuetext={clock(at)}
          min={0}
          max={durationMs}
          step={100}
          value={Math.min(at, durationMs)}
          onChange={(event) => seek(Number(event.target.value))}
        />
      </span>
      <span className="song-time">
        {clock(at)} / {clock(durationMs)}
      </span>
      {failed && <span className="song-failed">放不出来，请刷新页面再试</span>}
      {/* biome-ignore lint/a11y/useMediaCaption: 歌词就在旁边 */}
      <audio
        ref={audio}
        src={mediaUrl(mediaId)}
        preload="metadata"
        aria-label={label}
        onPlay={() => {
          setFailed(false);
          setPlaying(true);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => show(0)}
      />
    </div>
  );
}

/** 波形。放的时候只有颜色变，所以不跟着重画。 */
const Bars = memo(function Bars({ peaks }: { peaks: number[] | null }) {
  return (
    <svg
      viewBox={`0 0 ${BARS * 3} 40`}
      preserveAspectRatio="none"
      aria-hidden="true"
      data-ready={peaks !== null}
    >
      {(peaks ?? new Array<number>(BARS).fill(0)).map((peak, index) => {
        const height = Math.max(1.5, peak * 38);
        return (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: 竖线的个数和先后不会变
            key={index}
            x={index * 3 + 0.5}
            y={20 - height / 2}
            width={2}
            height={height}
          />
        );
      })}
    </svg>
  );
});
