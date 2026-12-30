import {
  limitTrim,
  type ShotCut,
  shotCutOf,
  type TimelineShot,
  TRIM_STEP_MS,
  trimLimits,
  unusedCutOf,
} from '@green-fruit/shared';
import { Clapperboard, Scissors } from 'lucide-react';
import { type RefObject, useState } from 'react';
import { shotPagePath } from '../links.ts';
import type { PreviewPlayer } from '../preview/player.ts';
import { shotName } from '../preview/words.ts';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { Switch } from '../ui/Field.tsx';
import { Slider } from '../ui/Slider.tsx';

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} 秒`;
/** 停在结尾之前一点点，看得到裁完之后的最后一帧。 */
const LAST_FRAME_MS = 60;

/** 选中的镜头：开头结尾裁掉多少，放不放视频自己的声音。shots 是没有裁过的。 */
export function ShotCutPanel({
  shots,
  index,
  cuts,
  onChange,
  player,
}: {
  shots: readonly TimelineShot[];
  index: number;
  cuts: readonly ShotCut[];
  onChange: (cuts: ShotCut[]) => void;
  player: RefObject<PreviewPlayer | null>;
}) {
  const [note, setNote] = useState('');
  const shot = shots[index];
  if (!shot) return null;
  const { shotId, picture } = shot;
  const header = (
    <header className="final-shot">
      <h2>{shotName(shot)}</h2>
      <ButtonLink to={shotPagePath(shotId)} size="small" icon={Clapperboard}>
        去分镜页
      </ButtonLink>
    </header>
  );
  if (picture.kind !== 'video') {
    return (
      <div className="inspector-section">
        {header}
        <p className="muted">
          这个镜头还没有视频，先用地点图和配音代替，不能裁。生成并选用之后再来。
        </p>
      </div>
    );
  }

  const limits = trimLimits(shots, index);
  const { jobId } = picture;
  const cut: ShotCut = {
    ...{ shotId, jobId, ownSound: false },
    ...shotCutOf(cuts, shot),
    ...limitTrim(shotCutOf(cuts, shot) ?? { headMs: 0, tailMs: 0 }, limits),
  };
  const fullMs = shot.endMs - shot.startMs;
  const change = (changes: Partial<ShotCut>) => {
    setNote('');
    const next = { ...cut, ...changes };
    const rest = cuts.filter((one) => one.shotId !== shotId || one.jobId !== jobId);
    const isPlain = next.headMs === 0 && next.tailMs === 0 && !next.ownSound;
    onChange(isPlain ? rest : [...rest, next]);
  };
  /** 看着裁：改开头就停在新的开头，改结尾就停在新的结尾。换上新的清单之后才移得过去。 */
  const look = (insideMs: number) => {
    requestAnimationFrame(() => player.current?.seekTo({ shotId, insideMs }));
  };
  const setHead = (headMs: number) => {
    change({ headMs });
    look(0);
  };
  const setTail = (tailMs: number) => {
    change({ tailMs });
    look(fullMs - cut.headMs - tailMs - LAST_FRAME_MS);
  };
  /** 用播放头停着的地方裁。 */
  const cutHere = (edge: 'head' | 'tail') => {
    const place = player.current?.place;
    if (place?.shotId !== shotId) return setNote('播放头不在这个镜头里，请先移过来');
    const step = (ms: number) => Math.round(ms / TRIM_STEP_MS) * TRIM_STEP_MS;
    const at = cut.headMs + place.insideMs;
    const wanted = edge === 'head' ? step(at) : step(fullMs - at);
    const max =
      edge === 'head'
        ? Math.min(limits.headMs, limits.totalMs - cut.tailMs)
        : Math.min(limits.tailMs, limits.totalMs - cut.headMs);
    if (edge === 'head') setHead(Math.min(max, wanted));
    else setTail(Math.min(max, wanted));
    if (wanted > max) setNote('再多就裁到台词，或者太短了，已经裁到最多');
  };
  const hasLines = shot.lines.length > 0;
  const sound = soundOf(shot);
  const unused = unusedCutOf(cuts, shot);
  return (
    <div className="inspector-section">
      {header}
      <p className="muted">
        裁完 {seconds(fullMs - cut.headMs - cut.tailMs)}，原来 {seconds(fullMs)}
        {hasLines && '。不能裁到台词'}
      </p>
      {unused && (
        <p className="hint" role="status">
          换过候选。原来那个{describeCut(unused)}
          ，画面不一样了，所以没有用上；换回去还在。
        </p>
      )}
      <Trim
        label="开头裁掉"
        value={cut.headMs}
        max={Math.min(limits.headMs, limits.totalMs - cut.tailMs)}
        onChange={setHead}
      />
      <Trim
        label="结尾裁掉"
        value={cut.tailMs}
        max={Math.min(limits.tailMs, limits.totalMs - cut.headMs)}
        onChange={setTail}
      />
      <div className="actions">
        <Button size="small" icon={Scissors} onClick={() => cutHere('head')}>
          从现在这一帧开始
        </Button>
        <Button size="small" icon={Scissors} onClick={() => cutHere('tail')}>
          到现在这一帧结束
        </Button>
      </div>
      {note && (
        <p className="hint" role="status">
          {note}
        </p>
      )}
      <div className="final-group">
        <Switch
          checked={sound.isPlaying || cut.ownSound}
          disabled={!sound.canChoose}
          onChange={(ownSound) => change({ ownSound })}
        >
          放视频自己的声音
        </Switch>
        <p className="hint">{sound.text}</p>
        {cut.ownSound && sound.canChoose && hasLines && (
          <p className="hint warn">这个镜头有台词，视频里要是也有人说话，会听到两遍。</p>
        )}
      </div>
    </div>
  );
}

const describeCut = ({ headMs, tailMs, ownSound }: ShotCut) =>
  [
    headMs > 0 && `开头裁了 ${seconds(headMs)}`,
    tailMs > 0 && `结尾裁了 ${seconds(tailMs)}`,
    ownSound && '放着视频自己的声音',
  ]
    .filter(Boolean)
    .join('、');

/** 视频自己的声音现在放不放、能不能选，以及为什么。 */
function soundOf({ picture, voice }: TimelineShot): {
  isPlaying: boolean;
  canChoose: boolean;
  text: string;
} {
  if (voice === 'video') {
    const text = '视频里就是你的配音，和口型对得上，所以放的就是它自己的声音。';
    return { isPlaying: true, canChoose: false, text };
  }
  if (picture.kind === 'video' && picture.ownSoundId) {
    const text = '例如雨声、脚步声。平常视频是静音的，只放配音。';
    return { isPlaying: false, canChoose: true, text };
  }
  const isSimulated = picture.kind === 'video' && picture.simulated;
  const text = isSimulated
    ? '模拟的视频没有自己的声音。'
    : '这个视频没有声音，或者刚做好、还没有取出来。';
  return { isPlaying: false, canChoose: false, text };
}

function Trim({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="final-range">
      <span>{label}</span>
      <b>{seconds(value)}</b>
      <Slider
        label={label}
        value={value}
        max={Math.max(TRIM_STEP_MS, max)}
        step={TRIM_STEP_MS}
        disabled={max === 0}
        format={seconds}
        onChange={onChange}
      />
      <span className="hint">{max === 0 ? '不能再裁' : `最多 ${seconds(max)}`}</span>
    </div>
  );
}
