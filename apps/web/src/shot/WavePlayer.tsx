import { type JobResult, mediaUrl, seconds } from '@green-fruit/shared';
import { Pause, Play } from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { BARS, peaksOf } from './waveform.ts';

/** 同时只放一句，点另一句时前一句停下。 */
let playing: HTMLAudioElement | null = null;

/** 一句配音：播放、波形和时长。拖波形能从中间听。 */
export function WavePlayer({
  result: { mediaId, durationMs },
  label,
  color,
}: {
  result: JobResult;
  label: string;
  /** 波形的颜色，每个角色一种。 */
  color: string;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const range = useRef<HTMLInputElement>(null);
  const [isPlaying, setPlaying] = useState(false);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  useEffect(() => {
    let gone = false;
    peaksOf(mediaId).then(
      (found) => !gone && setPeaks(found),
      // 画不出来不影响听。
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [mediaId]);
  useEffect(() => {
    const element = audio.current;
    if (!isPlaying || !element) return;
    let frame = 0;
    const follow = () => {
      showAt(range.current, element.currentTime * 1000, durationMs);
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [isPlaying, durationMs]);

  function toggle() {
    const element = audio.current;
    if (!element) return;
    if (!element.paused) return element.pause();
    playing?.pause();
    playing = element;
    void element.play().catch(() => {});
  }
  const source = { src: mediaUrl(mediaId), preload: 'metadata' as const };
  return (
    <div className="wave" style={{ '--wave': color } as CSSProperties}>
      <button
        type="button"
        className="wave-play"
        aria-label={`${isPlaying ? '暂停' : '播放'}${label}`}
        onClick={toggle}
      >
        {isPlaying ? <Pause size={12} aria-hidden /> : <Play size={12} aria-hidden />}
      </button>
      <span className="wave-bars">
        <svg
          viewBox={`0 0 ${BARS * 3} 24`}
          preserveAspectRatio="none"
          aria-hidden="true"
          data-ready={peaks !== null}
        >
          {(peaks ?? new Array<number>(BARS).fill(0)).map((peak, index) => {
            const height = Math.max(1.5, peak * 22);
            return (
              <rect
                // biome-ignore lint/suspicious/noArrayIndexKey: 竖线的个数和先后不会变
                key={index}
                x={index * 3 + 0.5}
                y={12 - height / 2}
                width={2}
                height={height}
              />
            );
          })}
        </svg>
        <input
          ref={range}
          type="range"
          aria-label={`${label}的进度`}
          min={0}
          max={durationMs}
          step={50}
          defaultValue={0}
          onChange={(event) => {
            const at = Number(event.target.value);
            if (audio.current) audio.current.currentTime = at / 1000;
            showAt(range.current, at, durationMs);
          }}
        />
      </span>
      <span className="wave-time">{seconds(durationMs)} 秒</span>
      <audio
        ref={audio}
        {...source}
        aria-label={label}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => showAt(range.current, 0, durationMs)}
      />
    </div>
  );
}

function showAt(range: HTMLInputElement | null, at: number, durationMs: number) {
  if (!range) return;
  range.value = String(at);
  range.setAttribute('aria-valuetext', `${(at / 1000).toFixed(1)} 秒`);
  range.parentElement?.style.setProperty(
    '--at',
    `${durationMs > 0 ? (at / durationMs) * 100 : 0}%`,
  );
}
