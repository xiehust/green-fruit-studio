import {
  playsVideo,
  SPOKEN_MIN_MS,
  sharingVideo,
  suggestTimes,
  type TimelineShot,
  type TimelineVoice,
  type VoiceChoice,
  voiceChoiceOf,
} from '@green-fruit/shared';
import { Play, Timer } from 'lucide-react';
import { type RefObject, useState } from 'react';
import type { PreviewPlayer } from '../preview/player.ts';
import { Button } from '../ui/Button.tsx';
import { Segmented } from '../ui/Field.tsx';
import { Slider } from '../ui/Slider.tsx';

const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} 秒`;
const STEP_MS = 20;
/** 听一句时，从开口之前这么久放起。 */
const BEFORE_MS = 500;

type Use = 'auto' | VoiceChoice['use'];
const USES: readonly { value: Use; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'video', label: '只放视频的' },
  { value: 'files', label: '只放录音' },
];
/** 有重说的时候是四样，写短一些才放得下。 */
const WITH_REVOICED: typeof USES = [
  { value: 'auto', label: '自动' },
  { value: 'video', label: '视频的' },
  { value: 'files', label: '录音' },
  { value: 'revoiced', label: '重说的' },
];

/** 自动时用的是哪里的，为什么。 */
const FOUND: Record<TimelineVoice, string> = {
  revoiced: '照角色的标准音重说过，听写核对没有问题，所以放重说的，里面连现场声都有。',
  video: '视频里就是你的配音，和口型对得上，所以放视频自己的声音。',
  respoken:
    '视频里照着你的配音重新说了一遍，听起来是同样的话，所以放视频自己的声音。个别字换了认不出来，导出之前请听一遍。',
  chosen: '放视频自己的声音。',
  files: '放的是你的配音。',
  checking: '还在比视频里的声音和你的配音，先放配音。',
  unmatched:
    '没有认出视频里说的是不是这几句，先放配音，口型可能对不上。听一遍，对的话选“只放视频的”。',
  partial: '视频里有话没有说完，先放配音，口型可能对不上。',
  unknown: '没有比成视频里的声音，先放配音，口型可能对不上。听一遍，对的话选“只放视频的”。',
  changed: '视频是照以前的配音做的，先放现在的配音，口型可能对不上。',
  recut: '镜头改长了，视频里的话接不上，先放配音。',
};

/**
 * 台词放哪里的声音。认不准时由主人听过自己选；选了视频的，每一句几时开口、几时说完从估出来的开始，可以拖着调。
 * found 是自动认的，shots 是照现在的设置换过声音、裁好的。
 */
export function VoicePanel({
  found,
  shots,
  index,
  voices,
  onChange,
  player,
}: {
  found: readonly TimelineShot[];
  shots: readonly TimelineShot[];
  index: number;
  voices: readonly VoiceChoice[];
  onChange: (voices: VoiceChoice[]) => void;
  player: RefObject<PreviewPlayer | null>;
}) {
  const [note, setNote] = useState('');
  const auto = found[index];
  const shot = shots[index];
  if (!auto || shot?.picture.kind !== 'video' || shot.lines.length === 0) return null;
  // 唱的，声音就是那首歌。
  if (sharingVideo(shots, shot.picture.jobId).some(({ lines }) => lines.some((one) => one.sung))) {
    return null;
  }
  const { jobId, ownSoundId, videoMs, fromMs, revoiced, isNative: isFilmed } = shot.picture;
  if (!ownSoundId && !revoiced) return null;
  const sharing = sharingVideo(found, jobId);
  const choice = voiceChoiceOf(voices, shot);
  // 选的是以前重说的那一条，就和没有选过一样。
  const isOldRevoice = choice?.use === 'revoiced' && choice.soundId !== revoiced?.soundId;
  const use: Use = isOldRevoice ? 'auto' : (choice?.use ?? 'auto');
  /** 拍的时候就照标准音说的，重说的就是视频自己的那一条，不列两遍；没有配音的也不列录音。 */
  const isNative = revoiced?.isNative === true;
  const hasFiles = sharing.some(({ lines }) => lines.some(({ speech }) => speech !== null));
  const options = (revoiced ? WITH_REVOICED : USES)
    .filter(
      ({ value }) =>
        (value !== 'video' || (ownSoundId && !isNative)) &&
        (value !== 'files' || hasFiles || !isNative),
    )
    .map((one) => (isNative && one.value === 'revoiced' ? { ...one, label: '视频的' } : one));

  const change = (next: VoiceChoice | null) => {
    setNote('');
    const rest = voices.filter((one) => one.jobId !== jobId);
    onChange(next ? [...rest, next] : rest);
  };
  const choose = (next: Use) =>
    change(
      next === 'auto'
        ? null
        : {
            ...{ jobId, use: next, lines: next === 'video' ? suggestTimes(sharing) : [] },
            ...(next === 'revoiced' ? { soundId: revoiced?.soundId } : {}),
          },
    );
  const setTime = (lineId: string, times: { startMs?: number; endMs?: number }) =>
    choice &&
    change({
      ...choice,
      lines: choice.lines.map((line) => (line.lineId === lineId ? { ...line, ...times } : line)),
    });
  /** 换上新的清单之后才移得过去。 */
  const look = (videoAtMs: number) =>
    requestAnimationFrame(() =>
      player.current?.seekTo({
        shotId: shot.shotId,
        insideMs: Math.max(0, videoAtMs - fromMs),
      }),
    );
  /** 播放头停着的地方，是视频的第几毫秒。 */
  const here = (min: number, max: number) => {
    const place = player.current?.place;
    if (place?.shotId !== shot.shotId) {
      setNote('播放头不在这个镜头里，请先移过来');
      return null;
    }
    const at = Math.round(fromMs + place.insideMs);
    if (at < min || at > max) {
      setNote('这里在前一句说完之前，或者在后一句开口之后，不能用');
      return null;
    }
    return at;
  };

  const isUsed = shot.voice === 'chosen';
  const which = isNative ? '拍出来的台词' : '重说的那一条';
  const listen = isNative
    ? '听一遍，对的话选“视频的”，不对就在“声音”里再说一遍。'
    : '选“重说的”听一遍，对的话留着。';
  const numbers = sharing.map(({ number }) => number).join('、');
  return (
    <div className="inspector-section">
      <Segmented label="台词的声音" value={use} options={options} onChange={choose} />
      <p className="hint">
        {use === 'auto' &&
          (auto.voice === 'revoiced' && isNative
            ? '拍的时候就照角色的标准音说，放的是视频自己的声音，里面连现场声都有。'
            : auto.voice === 'revoiced' && revoiced?.verdict !== 'ok'
              ? '照角色的标准音重说过。没有别的声音能放，所以先放着它。'
              : isFilmed && !playsVideo(auto.voice)
                ? hasFiles
                  ? '拍的时候照标准音说，嘴形和以前的配音对不上。先放着以前的配音。'
                  : '拍的时候照标准音说，不用配音。现在用不上视频的声音，先没有声音。'
                : FOUND[auto.voice])}
        {use === 'auto' &&
          auto.hasExtraSound &&
          '里面还有一点别的声音，放一遍听听，不要的话选“只放录音”。'}
        {use === 'video' && '只放视频自己的声音，不再放配音。放一遍听听，字幕照下面的时间。'}
        {use === 'revoiced' && '放照角色的标准音重说的，里面连现场声都有。字幕照它说的时间。'}
        {use === 'files' &&
          (playsVideo(auto.voice)
            ? '只放你的配音，照台词的长短依次排，口型可能对不上。'
            : '只放你的配音。')}
        {sharing.length > 1 && ` 镜头 ${numbers} 是同一个视频，一起换。`}
      </p>
      {revoiced && revoiced.verdict !== 'ok' && use !== 'revoiced' && (
        <div className="final-group">
          <p className="hint warn" role="status">
            {revoiced.verdict === 'unchecked'
              ? `${which}没有核对过，${listen}`
              : `${which}：${revoiced.problems.join('；')}。也可能是听写听错了，${listen}`}
          </p>
          {revoiced.details.map((detail) => (
            <p key={detail} className="hint">
              {detail}
            </p>
          ))}
        </div>
      )}
      {revoiced?.isPartial && (
        <p className="hint warn" role="status">
          里面还有人没有照自己的标准音说，不用配音：到“声音”里照角色的声音重说，好了会自动接上。
        </p>
      )}
      {revoiced?.isOld && (
        <p className="hint warn">重说之后，标准音又换过。要照新的再说一遍，在“声音”里重做。</p>
      )}
      {use === 'revoiced' && shot.voice !== 'revoiced' && (
        <p className="hint warn" role="status">
          重说之后，台词或者镜头的时长改了，没有用上。
        </p>
      )}
      {use === 'video' && !isUsed && (
        <div className="final-group">
          <p className="hint warn" role="status">
            选过之后，台词或者镜头的时长改了，没有用上。
          </p>
          <div className="actions">
            <Button size="small" onClick={() => choose('video')}>
              照现在的台词重新估
            </Button>
          </div>
        </div>
      )}
      {use === 'video' &&
        isUsed &&
        choice?.lines.map((line, at) => {
          const own = shot.lines.findIndex(({ lineId }) => lineId === line.lineId);
          if (own === -1) return null;
          const min = choice.lines[at - 1]?.endMs ?? 0;
          const max = choice.lines[at + 1]?.startMs ?? videoMs;
          const setStart = (startMs: number) => {
            setTime(line.lineId, { startMs });
            look(startMs);
          };
          const lastStart = line.endMs - SPOKEN_MIN_MS;
          const firstEnd = line.startMs + SPOKEN_MIN_MS;
          const name = `第 ${own + 1} 句`;
          return (
            <fieldset key={line.lineId} className="final-line" aria-label={name}>
              <p>{line.text}</p>
              <Edge
                label={`${name}开口`}
                value={line.startMs}
                min={min}
                max={lastStart}
                videoMs={videoMs}
                onChange={setStart}
                onHere={() => {
                  const now = here(min, lastStart);
                  if (now !== null) setTime(line.lineId, { startMs: now });
                }}
              />
              <Edge
                label={`${name}说完`}
                value={line.endMs}
                min={firstEnd}
                max={max}
                videoMs={videoMs}
                onChange={(endMs) => setTime(line.lineId, { endMs })}
                onHere={() => {
                  const now = here(firstEnd, max);
                  if (now !== null) setTime(line.lineId, { endMs: now });
                }}
              />
              <div className="actions">
                <Button
                  unlocked
                  size="small"
                  icon={Play}
                  onClick={() => {
                    player.current?.pause();
                    player.current?.seekTo({
                      shotId: shot.shotId,
                      insideMs: Math.max(0, line.startMs - fromMs - BEFORE_MS),
                    });
                    void player.current?.play();
                  }}
                >
                  听这一句
                </Button>
              </div>
            </fieldset>
          );
        })}
      {note && (
        <p className="hint" role="status">
          {note}
        </p>
      )}
    </div>
  );
}

/** 开口或者说完的时间。滑块的两头是整个视频，只能在 min 和 max 之间动。 */
function Edge({
  label,
  value,
  min,
  max,
  videoMs,
  onChange,
  onHere,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  videoMs: number;
  onChange: (value: number) => void;
  onHere: () => void;
}) {
  return (
    <div className="final-range">
      <span>{label}</span>
      <b>{seconds(value)}</b>
      <Slider
        label={label}
        value={value}
        max={videoMs}
        step={STEP_MS}
        disabled={max <= min}
        format={seconds}
        onChange={(next) => onChange(Math.max(min, Math.min(max, next)))}
      />
      <Button size="small" icon={Timer} onClick={onHere}>
        用播放头停着的时间
      </Button>
    </div>
  );
}
