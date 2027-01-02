import { type Candidate, describeStall, type Job, needsPerson } from '@green-fruit/shared';
import { Clapperboard, Columns3, GitCompare, Maximize } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { formatDeadline } from '../generate/ModeCards.tsx';
import { JumpButton } from '../JumpButton.tsx';
import { VideoThumb } from '../MediaPlayer.tsx';
import { expiredCandidate } from '../NextSteps.tsx';
import { PausedJobs } from '../PausedJobs.tsx';
import { Problem } from '../Problems.tsx';
import { RetiredCandidates } from '../segment/RetiredCandidates.tsx';
import { classes } from '../ui/classes.ts';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Segmented } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { ProgressBar } from '../ui/Progress.tsx';
import { useImportVideos } from './ImportVideos.tsx';
import { ChosenCandidate, NextShot } from './NextShot.tsx';
import { Overlay } from './Overlay.tsx';
import { References } from './References.tsx';
import { useJobs, useShot } from './ShotProvider.tsx';
import type { SyncPlayer } from './sync-player.ts';
import { Tile } from './Tile.tsx';
import { Transport } from './Transport.tsx';
import {
  CAPACITY,
  firstStage,
  fitTiles,
  type Stage,
  toggled,
  type View,
  withNew,
} from './tiles.ts';
import { useSelect } from './useSelect.ts';
import { useShotKeys } from './useShotKeys.ts';
import { usePlayerState } from './useSyncPlayer.ts';
import { Zoom } from './Zoom.tsx';

/** 换镜头时留着的选择。 */
export interface CompareChoices {
  view: View;
  captions: boolean;
  /** 不放声音。 */
  muted: boolean;
}

export interface NamedCandidate extends Candidate {
  /** 第几个候选。先生成的是 1，之后再生成也不会变。 */
  number: number;
}

const GAP = 14;
/** 画面下面的时间、模型、花费和按钮。 */
const BELOW = { wide: 58, narrow: 96 };
const NARROW = 240;
/** 算画面多大时，下面多留的一点。 */
const SPARE = 24;
/** 左边的定稿。 */
const REFERENCES = 128;

/**
 * 分镜页中间：定稿放在左边，候选放在旁边，一起播放、一起逐帧，看好了就选用。
 *
 * 候选多于 3 个时，上面有一排小图，点一下放上来或拿下去；最多同时放 3 个，再多画面太小，也放不流畅。
 */
export function Compare({
  room,
  reminders,
  player,
  choices,
  onChoices,
}: {
  /** 中间这一栏有多大。 */
  room: { width: number; height: number };
  /** 标题下面的提醒。 */
  reminders: ReactNode;
  player: SyncPlayer;
  choices: CompareChoices;
  onChoices: (choices: CompareChoices) => void;
}) {
  const { shot, preview, running, paused } = useShot();
  const jobs = useJobs();
  const references = preview?.references ?? [];
  const { selection } = jobs;
  const candidates = useMemo<NamedCandidate[]>(
    () =>
      [...jobs.candidates].reverse().map((candidate, index) => ({
        ...candidate,
        number: index + 1,
      })),
    [jobs.candidates],
  );
  const ids = candidates.map(({ jobId }) => jobId);
  const [stage, setStage] = useState<Stage>(() =>
    firstStage(
      candidates.map(({ jobId: id, expired }) => ({ id, expired })),
      selection?.jobId ?? null,
    ),
  );
  /** 上次看过的候选，用来知道多了哪几个。 */
  const [seen, setSeen] = useState(ids);
  if (seen.join() !== ids.join()) {
    setSeen(ids);
    setStage(withNew(stage, ids, seen));
  }
  // 只有一个时，叠在一起没有意义。
  const view = choices.view === 'overlay' && candidates.length < 2 ? 'side' : choices.view;
  const shown = candidates.filter(({ jobId }) => stage[view].includes(jobId));

  const { sound, broken } = usePlayerState(player);
  // 没有选过声音，或者选的那个拿下去了、读不到，就放第一个的。
  const playable = shown.filter(({ jobId }) => broken[jobId] === undefined);
  const first = playable.find(({ jobId }) => jobId === selection?.jobId) ?? playable[0];
  const isSoundShown = playable.some(({ jobId }) => jobId === sound);
  const { muted } = choices;
  useEffect(() => {
    if (muted) player.setSound(null);
    else if (!isSoundShown) player.setSound(first?.jobId ?? null);
  }, [player, muted, isSoundShown, first?.jobId]);

  // 几个镜头合成一段时，从这个镜头开始的地方看起。
  const own = shown[0]?.shots.find(({ id }) => id === shot.id);
  const start = (own?.startMs ?? 0) / 1000;
  useEffect(() => player.reset(start), [player, start]);

  const { choose, busy, problem } = useSelect();
  /** 键盘按了还没放上来的那个：先放上来看，再按一次才选用。 */
  const pick = (candidate: NamedCandidate) => {
    if (!stage[view].includes(candidate.jobId)) {
      setStage(toggled(stage, view, candidate.jobId));
      return;
    }
    if (candidate.jobId !== selection?.jobId) void choose(candidate.jobId);
  };
  const frameRate = shown[0]?.frameRate ?? 24;
  useShotKeys({
    toggle: player.toggle,
    step: (frames) => player.step(frames, frameRate),
    choose: (number) => {
      const candidate = candidates.find((one) => one.number === number);
      if (candidate && !busy) pick(candidate);
    },
  });
  /** 正在放大对照的那张定稿。 */
  const [zoom, setZoom] = useState<{ imageId: string | null } | null>(null);
  const expired = expiredCandidate(jobs);
  const importing = useImportVideos();

  // 上面多出来的几条，每条占一些高度，画面让出来，不用滚动就能看到播放和选用。
  const above =
    (expired || jobs.jobs.some(needsPerson) ? 66 : 0) +
    (candidates.length > CAPACITY[view] ? 70 : 0) +
    (running.length > 0 ? 72 : 0) +
    (paused.length > 0 ? 92 : 0) +
    importing.rows * 62 +
    // 播放下面多写一行：和哪个镜头合成一段。
    ((shown[0]?.shots.length ?? 0) > 1 ? 16 : 0);
  const ratio = candidates[0]?.aspectRatio === '16:9' ? 16 / 9 : 9 / 16;
  const width = room.width - REFERENCES - GAP - 48;
  const height = Math.max(270, room.height - 184 - above);
  const tiles = (below: number) =>
    fitTiles({
      width,
      height,
      count: Math.max(1, view === 'overlay' ? 1 : shown.length),
      ratio,
      gap: GAP,
      below,
    });
  const wide = tiles(BELOW.wide);
  const fit = wide.width >= NARROW ? wide : tiles(BELOW.narrow);

  return (
    <div className="compare">
      <section
        id="candidates"
        tabIndex={-1}
        aria-label="候选"
        className="compare-main"
        style={{ '--references': `${REFERENCES}px`, '--gap': `${GAP}px` } as React.CSSProperties}
      >
        <header className="shot-header">
          <h1>镜头 {shot.number}</h1>
          <span className="muted cut" title={shot.scene.label}>
            {shot.scene.label} ·{' '}
            {candidates.length > 0 ? `${candidates.length} 个候选` : '没有候选'}
          </span>
          {candidates.length > 1 && (
            <Segmented<View>
              unlocked
              label="怎么看"
              hideLabel
              value={view}
              options={[
                { value: 'side', label: '并排', icon: Columns3 },
                { value: 'single', label: '单个', icon: Maximize },
                { value: 'overlay', label: '重叠对比', icon: GitCompare },
              ]}
              onChange={(next) => onChoices({ ...choices, view: next })}
            />
          )}
          <span className="shot-import">{importing.button}</span>
        </header>
        {reminders}
        {candidates.length > CAPACITY[view] && (
          <Strip
            candidates={candidates}
            shown={stage[view]}
            selectedId={selection?.jobId ?? null}
            view={view}
            onToggle={(id) => setStage(toggled(stage, view, id))}
          />
        )}
        {importing.status}
        <Running />
        {paused.length > 0 && (
          <Notice tone="warning">
            <PausedJobs jobs={paused} />
          </Notice>
        )}
        {/* 画面矮时也占满到最下面，播放那一行和“下一个要处理的”才一直在同一个地方，可以接着点。 */}
        <div
          className="compare-stage"
          style={shown.length > 0 ? { minHeight: height + SPARE } : undefined}
        >
          <References references={references} onZoom={(imageId) => setZoom({ imageId })} />
          {shown.length === 0 ? (
            <div className="nothing-yet">
              {running.length + paused.length === 0 && <NothingYet />}
              <NextShot />
            </div>
          ) : view === 'overlay' && shown[0] && shown[1] ? (
            <Overlay
              left={shown[0]}
              right={shown[1]}
              width={fit.width}
              player={player}
              captions={choices.captions}
              expired={expired}
            />
          ) : (
            <div
              className="tiles"
              style={{ gridTemplateColumns: `repeat(${fit.columns}, ${fit.width}px)` }}
            >
              {shown.map((candidate) => (
                <Tile
                  key={candidate.jobId}
                  candidate={candidate}
                  player={player}
                  captions={choices.captions}
                  isExpired={candidate.jobId === expired?.jobId}
                  sound={sound === candidate.jobId}
                  onSound={() => {
                    onChoices({ ...choices, muted: sound === candidate.jobId });
                    player.setSound(sound === candidate.jobId ? null : candidate.jobId);
                  }}
                  onZoom={() => setZoom({ imageId: null })}
                />
              ))}
            </div>
          )}
        </div>
        {shown.length > 0 && (
          <Transport
            player={player}
            count={shown.length}
            frameRate={frameRate}
            captions={choices.captions}
            hasCaptions={shown.some((one) => one.captions.length > 0)}
            shots={shown[0]?.shots ?? []}
            shotId={shot.id}
            onCaptions={(captions) => onChoices({ ...choices, captions })}
          >
            <NextShot />
          </Transport>
        )}
        <Problem text={problem} />
        <ChosenCandidate />
        <RetiredCandidates candidates={jobs.retired} segment={shot.segment} />
      </section>
      {zoom && (
        <Zoom
          references={references}
          imageId={zoom.imageId}
          candidates={shown}
          player={player}
          frameRate={frameRate}
          onClose={() => setZoom(null)}
        />
      )}
    </div>
  );
}

/** 全部候选的小图，点一下放上来或拿下去。 */
function Strip({
  candidates,
  shown,
  selectedId,
  view,
  onToggle,
}: {
  candidates: readonly NamedCandidate[];
  shown: readonly string[];
  selectedId: string | null;
  view: View;
  onToggle: (id: string) => void;
}) {
  return (
    <div className="strip-row">
      <fieldset className="candidate-strip" aria-label="看哪几个候选">
        {candidates.map(({ jobId, number, result, expired }) => {
          const isShown = shown.includes(jobId);
          const isSelected = jobId === selectedId;
          return (
            <button
              key={jobId}
              type="button"
              aria-pressed={isShown}
              aria-label={[`看候选 ${number}`, isSelected && '已选用', expired && '可能过期']
                .filter(Boolean)
                .join('，')}
              className={classes(
                'strip-item',
                isShown && 'shown',
                isSelected && 'selected',
                expired && 'expired',
              )}
              onClick={() => onToggle(jobId)}
            >
              <VideoThumb videoId={result.mediaId} />
              <span>{number}</span>
            </button>
          );
        })}
      </fieldset>
      <span className="muted">
        {view === 'side' ? `最多同时放 ${CAPACITY.side} 个，点一下换进来` : '点一下换着看'}
      </span>
    </div>
  );
}

const describeIdle = ({ stall }: Job) =>
  stall === 'off' ? '在等：机器没开' : stall ? describeStall(stall) : '一直没有结果';

/** 正在进行的。批量要等很久，所以写明最晚到什么时候，不显示一直在动的进度条。 */
function Running() {
  const { running } = useShot();
  if (running.length === 0) return null;
  // 查不到进展的、一直没有结果的，都不能算正在生成。
  const idle = running.filter((job) => job.stall !== null || job.canStopWaiting);
  const going = running.filter((job) => !idle.includes(job));
  const isWaiting = going.every((job) => job.mode === 'batch');
  const deadline = going.flatMap((job) => job.expiresAt ?? []).sort()[0];
  const parts = [
    ...(going.length === 0
      ? []
      : [
          isWaiting
            ? `有 ${going.length} 个批量任务在等，闲时生成${deadline ? `，最晚到 ${formatDeadline(deadline)}` : ''}`
            : `正在生成 ${going.length} 个候选`,
        ]),
    ...[...Map.groupBy(idle, describeIdle)].map(([what, jobs]) => `${jobs.length} 个${what}`),
  ];
  const text = parts.join('，');
  return (
    <div className="generating">
      <span className="generating-text">
        {text}
        {idle[0] && <JumpButton to={`job-${idle[0].id}`}>去看看</JumpButton>}
      </span>
      {!isWaiting && <ProgressBar label={text} value={null} />}
    </div>
  );
}

/** 一个候选都没有时，说明差哪一步，直接带过去。 */
function NothingYet() {
  const { preview, shot } = useShot();
  const jobs = useJobs();
  const isSpeechMissing = jobs.lines.some(({ take, sung }) => !take && !sung);
  const isFilled = preview?.quote != null;
  // 画面里的人在唱的，要照着歌的口型拍，studio 里拍不了。画外的照平常拍。
  const sung = new Set(jobs.lines.flatMap((line) => (line.sung ? line.lineId : [])));
  const isSung = shot.lines.some(({ id, offscreen }) => sung.has(id) && !offscreen);
  if (isSung) {
    return (
      <EmptyState icon={Clapperboard}>
        画面里的人在唱，studio
        里还不能照着歌拍。在别处拍好之后，点上面的“导入视频”。画面里没有人在唱的，把这句改成画外音，就能在这里生成。
      </EmptyState>
    );
  }
  return (
    <EmptyState
      icon={Clapperboard}
      action={
        isFilled ? (
          <JumpButton to="generate">去生成视频</JumpButton>
        ) : isSpeechMissing ? (
          <JumpButton to="speech">去处理配音</JumpButton>
        ) : (
          <JumpButton to="generate">去看还差什么</JumpButton>
        )
      }
    >
      {isFilled
        ? '内容齐了，还没有生成过。每次成功生成的视频都是一个候选，也可以导入在别处拍好的。'
        : isSpeechMissing
          ? '还没有候选。先把台词的配音准备好，再生成视频。'
          : '还没有候选。先把右边的内容填完，再生成视频。'}
    </EmptyState>
  );
}
