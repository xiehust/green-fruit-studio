import type { CandidateShot } from '@green-fruit/shared';
import { Captions, Pause, Play, Repeat, StepBack, StepForward } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Problem } from '../Problems.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import type { SyncPlayer } from './sync-player.ts';
import { usePlayerState } from './useSyncPlayer.ts';

const clock = (time: number) => `${time.toFixed(2)}`;

/** 一起播放、循环、逐帧、拖进度，以及字幕开关。 */
export function Transport({
  player,
  count,
  frameRate,
  captions,
  hasCaptions,
  shots,
  shotId,
  onCaptions,
  children,
}: {
  player: SyncPlayer;
  count: number;
  frameRate: number;
  captions: boolean;
  hasCaptions: boolean;
  shots: readonly CandidateShot[];
  shotId: string;
  onCaptions: (captions: boolean) => void;
  /** 放在说明右边，一直看得到。 */
  children: ReactNode;
}) {
  const { playing, waiting, loop, duration, problem } = usePlayerState(player);
  const isOn = playing || waiting;
  const other = shots.filter(({ id }) => id !== shotId).map(({ number }) => number);
  const own = shots.find(({ id }) => id === shotId);
  return (
    <div className="transport">
      <div className="transport-row">
        <IconButton
          unlocked
          icon={StepBack}
          size="small"
          label="后退一帧"
          onClick={() => player.step(-1, frameRate)}
        />
        <Button
          unlocked
          variant="primary"
          icon={isOn ? Pause : Play}
          aria-label={isOn ? '暂停' : count > 1 ? '同步播放' : '播放'}
          title="空格"
          onClick={player.toggle}
        >
          {isOn ? '暂停' : count > 1 ? '同步播放' : '播放'}
        </Button>
        <IconButton
          unlocked
          icon={StepForward}
          size="small"
          label="前进一帧"
          onClick={() => player.step(1, frameRate)}
        />
        <Scrubber player={player} duration={duration} shots={shots} />
        <IconButton
          unlocked
          icon={Repeat}
          size="small"
          label="循环"
          aria-pressed={loop}
          className="toggle"
          onClick={() => player.setLoop(!loop)}
        />
        {hasCaptions && (
          <IconButton
            unlocked
            icon={Captions}
            size="small"
            label="字幕"
            aria-pressed={captions}
            className="toggle"
            onClick={() => onCaptions(!captions)}
          />
        )}
      </div>
      <div className="transport-bottom">
        <p className="muted transport-hint">
          {other.length > 0 && own && (
            <>
              和镜头 {other.join('、')} 合成一段，这个镜头是 {own.startMs / 1000}–{own.endMs / 1000}{' '}
              秒，一起选用。
            </>
          )}
          空格播放，← → 逐帧，按数字选用那个候选
        </p>
        {children}
      </div>
      <Problem text={problem} />
    </div>
  );
}

function Scrubber({
  player,
  duration,
  shots,
}: {
  player: SyncPlayer;
  duration: number;
  shots: readonly CandidateShot[];
}) {
  const input = useRef<HTMLInputElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  /** 拖之前正在播放，松手之后接着放。 */
  const wasPlaying = useRef(false);
  // 每一帧都在变，直接改，不更新整个页面。
  useEffect(
    () =>
      player.onTime((time) => {
        if (input.current) {
          input.current.value = String(time);
          input.current.style.setProperty('--at', `${duration > 0 ? (time / duration) * 100 : 0}%`);
          input.current.setAttribute('aria-valuetext', `${time.toFixed(1)} 秒`);
        }
        if (text.current) text.current.textContent = clock(time);
      }),
    [player, duration],
  );
  const release = () => {
    if (!wasPlaying.current) return;
    wasPlaying.current = false;
    player.play();
  };
  return (
    <>
      <span className="transport-time">
        <span ref={text}>{clock(0)}</span> <span className="muted">/ {clock(duration)} 秒</span>
      </span>
      <span className="scrubber">
        <input
          ref={input}
          type="range"
          aria-label="进度"
          min={0}
          max={duration || 1}
          step={0.01}
          defaultValue={0}
          onChange={(event) => {
            if (player.getState().playing) {
              wasPlaying.current = true;
              player.pause();
            }
            player.seek(Number(event.target.value));
          }}
          onPointerUp={release}
          onKeyUp={release}
          onBlur={release}
        />
        {duration > 0 &&
          shots
            .slice(1)
            .map(({ id, startMs }) => (
              <span
                key={id}
                className="scrubber-cut"
                style={{ left: `${(startMs / 10 / duration).toFixed(2)}%` }}
                aria-hidden="true"
              />
            ))}
      </span>
    </>
  );
}
