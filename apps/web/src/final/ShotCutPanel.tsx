import {
  type Ambience,
  chooseField,
  DEFAULT_FRAME_RATE,
  describeLength,
  type FinalSettings,
  type FrameRate,
  frameAt,
  isPlainCut,
  isSong,
  limitTrim,
  msOfFrame,
  playsField,
  playsOwnSound,
  playsVideo,
  type ShotCut,
  shotCutOf,
  snapTrim,
  type TimelineShot,
  trimLimits,
  unusedCutOf,
} from '@green-fruit/shared';
import { Clapperboard, Scissors } from 'lucide-react';
import { type RefObject, useState } from 'react';
import { Link } from 'react-router';
import { shotPagePath } from '../links.ts';
import type { PreviewPlayer } from '../preview/player.ts';
import { shotName } from '../preview/words.ts';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { Switch } from '../ui/Field.tsx';
import { Slider } from '../ui/Slider.tsx';

const seconds = (ms: number) => `${(ms / 1000).toFixed(ms % 100 === 0 ? 1 : 2)} 秒`;
/** 停在结尾之前一点点，看得到裁完之后的最后一帧。 */
const LAST_FRAME_MS = 60;

/** 选中的镜头：开头结尾裁掉多少，放不放视频自己的声音。shots 是没有裁过的，已经照主人选的换过声音。 */
export function ShotCutPanel({
  shots,
  index,
  cuts,
  music,
  frameRate = DEFAULT_FRAME_RATE,
  cutPage,
  onChange,
  player,
}: {
  shots: readonly TimelineShot[];
  index: number;
  cuts: readonly ShotCut[];
  music: FinalSettings['music'];
  frameRate?: FrameRate | undefined;
  /** MV 的长短由歌里的切点定，不在这里裁，写明去哪里改。漫剧为 null。 */
  cutPage: string | null;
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
  const bySong = cutPage && (
    <p className="muted">
      放 {describeLength(shot.endMs - shot.startMs, frameRate)}
      ，从几时到几时由歌里的切点定。要改长改短，
      <Link to={cutPage}>去“照歌切”</Link>。
    </p>
  );
  if (picture.kind !== 'video') {
    return (
      <div className="inspector-section">
        {header}
        {bySong || (
          <p className="muted">
            这个镜头还没有视频，先用地点图和配音代替，不能裁。生成并选用之后再来。
          </p>
        )}
      </div>
    );
  }

  const limits = trimLimits(shots, index);
  const { jobId } = picture;
  const cut: ShotCut = {
    ...{ shotId, jobId, ownSound: null },
    ...shotCutOf(cuts, shot),
    ...limitTrim(shotCutOf(cuts, shot) ?? { headMs: 0, tailMs: 0 }, limits),
  };
  const fullMs = shot.endMs - shot.startMs;
  /** 视频后面还有多少没有用上。 */
  const spareMs = picture.videoMs - fullMs;
  const save = (next: ShotCut) => {
    setNote('');
    const rest = cuts.filter((one) => one.shotId !== shotId || one.jobId !== jobId);
    onChange(isPlainCut(next) ? rest : [...rest, next]);
  };
  const change = (changes: Partial<ShotCut>) => save({ ...cut, ...changes });
  /** 看着裁：改开头就停在新的开头，改结尾就停在新的结尾。换上新的清单之后才移得过去。 */
  const look = (insideMs: number) => {
    requestAnimationFrame(() => player.current?.seekTo({ shotId, insideMs }));
  };
  const snap = (trim: Pick<ShotCut, 'headMs' | 'tailMs'>) =>
    snapTrim(trim, limits, { fullMs, frameRate });
  const setHead = (headMs: number) => {
    change(snap({ headMs, tailMs: cut.tailMs }));
    look(0);
  };
  const setTail = (tailMs: number) => {
    const next = snap({ headMs: cut.headMs, tailMs });
    change(next);
    look(fullMs - next.headMs - next.tailMs - LAST_FRAME_MS);
  };
  /** 用播放头停着的地方裁。 */
  const cutHere = (edge: 'head' | 'tail') => {
    const place = player.current?.place;
    if (place?.shotId !== shotId) return setNote('播放头不在这个镜头里，请先移过来');
    const at = cut.headMs + place.insideMs;
    const wanted = edge === 'head' ? at : fullMs - at;
    const max =
      edge === 'head'
        ? Math.min(limits.headMs, limits.totalMs + limits.moreMs - Math.max(0, cut.tailMs))
        : Math.min(limits.tailMs, limits.totalMs - cut.headMs);
    if (edge === 'head') setHead(Math.min(max, wanted));
    else setTail(Math.min(max, wanted));
    if (wanted > max + 1000 / frameRate) {
      setNote('再多就裁到台词，或者太短了，已经裁到最多');
    }
  };
  const hasLines = shot.lines.some(({ sung }) => !sung);
  const sound = soundOf(shot, music);
  const isPlaying = playsOwnSound(shot, cut, music);
  const unused = unusedCutOf(cuts, shot);
  return (
    <div className="inspector-section">
      {header}
      {bySong || (
        <>
          <p className="muted">
            现在放 {describeLength(fullMs - cut.headMs - cut.tailMs, frameRate)}，镜头写的是{' '}
            {seconds(fullMs)}
            {hasLines && '。不能裁到台词'}
          </p>
          {picture.isOpened && spareMs >= SPARE_MIN_MS && (
            <p className="hint">
              拍出来的有 {seconds(picture.videoMs)}，这里只用了前 {seconds(fullMs)}。想用后面的，
              <Link to={shotPagePath(shotId)}>去把镜头的时长改长</Link>
              （最长 {Math.floor(picture.videoMs / 100) / 10} 秒，不用重拍），再回来裁掉不要的。
            </p>
          )}
          {unused && (
            <p className="hint" role="status">
              换过候选。原来那个{describeCut(unused)}
              ，画面不一样了，所以没有用上；换回去还在。
            </p>
          )}
          <Trim
            label="开头裁掉"
            value={cut.headMs}
            max={Math.min(limits.headMs, limits.totalMs + limits.moreMs - Math.max(0, cut.tailMs))}
            frameRate={frameRate}
            onChange={setHead}
          />
          <Trim
            label="结尾裁掉"
            value={Math.max(0, cut.tailMs)}
            max={Math.max(0, Math.min(limits.tailMs, limits.totalMs - cut.headMs))}
            frameRate={frameRate}
            onChange={setTail}
          />
          {limits.moreMs >= 1000 / frameRate && (
            <Trim
              label="结尾多放"
              value={Math.max(0, -cut.tailMs)}
              max={limits.moreMs}
              frameRate={frameRate}
              note="视频后面还有"
              onChange={(moreMs) => setTail(moreMs === 0 ? 0 : -moreMs)}
            />
          )}
          {cut.tailMs + Math.min(cut.headMs, limits.moreMs) > 1000 / frameRate &&
            cut.headMs > 0 && (
              <div className="actions">
                {/* 只想换一个开头、长短不变，是最常见的一种。 */}
                <Button size="small" onClick={() => setTail(-Math.min(cut.headMs, limits.moreMs))}>
                  {limits.moreMs >= cut.headMs
                    ? `结尾补上，还是放 ${seconds(fullMs)}`
                    : '结尾补到视频放完为止'}
                </Button>
              </div>
            )}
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
        </>
      )}
      {/* 台词放的就是视频自己的声音时，没有什么可以叠的，见下面的“台词的声音”。 */}
      {!playsVideo(shot.voice) && (
        <div className="final-group">
          <Switch
            checked={isPlaying}
            disabled={!sound.canChoose}
            // 选得和平常一样的不用记，以后听出别的来还照平常的。
            onChange={(on) =>
              change({ ownSound: on === playsOwnSound(shot, undefined, music) ? null : on })
            }
          >
            {hasLines ? '再叠上视频自己的声音' : '放视频自己的声音'}
          </Switch>
          <p className="hint">{sound.text}</p>
          {isPlaying && sound.canChoose && hasLines && (
            <p className="hint warn">
              这个镜头有台词，视频里要是也有人说话，会听到两遍。只要视频里的，在下面选。
            </p>
          )}
        </div>
      )}
      {(picture.fieldId || picture.canAddField) && hasLines && shot.voice !== 'revoiced' && (
        <div className="final-group">
          <Switch
            checked={playsField(shot, cut, music)}
            disabled={!picture.fieldId}
            onChange={(on) => save(chooseField(shot, cut, on, music))}
          >
            放补的现场声
          </Switch>
          <p className="hint">
            {!picture.fieldId
              ? '这一段还没有补，说话之外是安静的。在“声音”里补。'
              : picture.fieldTalks
                ? '补出来的里面像是有人在说话，所以先不放。打开听一遍，没有的话就留着，不然在“声音”里再补一次。'
                : `脚步、衣服这些声音，叠在配音下面。${LOUDER}`}
          </p>
        </div>
      )}
    </div>
  );
}

/** 剩下不到这么多的不用说。 */
const SPARE_MIN_MS = 300;

const describeCut = ({ headMs, tailMs, ownSound, fieldSound }: ShotCut) =>
  [
    headMs > 0 && `开头裁了 ${seconds(headMs)}`,
    tailMs > 0 && `结尾裁了 ${seconds(tailMs)}`,
    tailMs < 0 && `结尾多放了 ${seconds(-tailMs)}`,
    ownSound !== null && (ownSound ? '放着视频自己的声音' : '关掉了视频自己的声音'),
    fieldSound !== undefined && (fieldSound ? '放着补的现场声' : '关掉了补的现场声'),
  ]
    .filter(Boolean)
    .join('、');

/** 能不能放视频自己的声音，以及为什么。 */
function soundOf(
  { picture }: TimelineShot,
  music: FinalSettings['music'],
): { canChoose: boolean; text: string } {
  if (picture.kind === 'video' && picture.ownSoundId) {
    if (picture.ambience === 'silent') {
      return { canChoose: false, text: '这个视频从头到尾没有声音。' };
    }
    if (isSong(music)) {
      return { canChoose: true, text: `歌是主声，镜头自己的声音平常不放。${LOUDER}` };
    }
    if (picture.ambience === 'talking' && picture.isUploaded) {
      return { canChoose: true, text: '里面像是有人在说话，所以先不放。打开听一遍再决定。' };
    }
    return { canChoose: true, text: OWN_SOUNDS[picture.ambience ?? 'speech'] };
  }
  const isSimulated = picture.kind === 'video' && picture.simulated;
  const text = isSimulated
    ? '模拟的视频没有自己的声音。'
    : '这个视频没有声音，或者刚做好、还没有取出来。';
  return { canChoose: false, text };
}

const LOUDER = '放多响在“声音”里调。';
const OWN_SOUNDS: Record<Exclude<Ambience, 'silent'> | 'speech', string> = {
  speech: `例如雨声、脚步声。有台词的平常只放配音。${LOUDER}`,
  clear: `没有台词，里面也没有人说话，所以平常就放。${LOUDER}`,
  talking: '里面像是有人在说话，可能是模型自己编的，所以先不放。打开听一遍，没有的话就留着。',
  checking: '还在听里面有没有人说话，听完之前先不放。',
  unknown: '没有听成里面有没有人说话，先不放。打开听一遍再决定。',
};

function Trim({
  label,
  value,
  max,
  frameRate,
  note = '最多',
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  /** 每次动一帧。 */
  frameRate: number;
  note?: string;
  onChange: (value: number) => void;
}) {
  // 拖的时候数第几帧，不数毫秒：一帧常常不是整数毫秒。
  const frames = Math.floor((max * frameRate) / 1000 + 0.01);
  const toMs = (frame: number) => (frame === frames ? max : msOfFrame(frame, frameRate));
  return (
    <div className="final-range">
      <span>{label}</span>
      <b>{seconds(value)}</b>
      <Slider
        label={label}
        value={Math.min(frames, frameAt(value, frameRate))}
        max={Math.max(1, frames)}
        step={1}
        disabled={frames === 0}
        format={(frame) => seconds(toMs(frame))}
        onChange={(frame) => onChange(toMs(frame))}
      />
      <span className="hint">{frames === 0 ? '不能再裁' : `${note} ${seconds(max)}`}</span>
    </div>
  );
}
