import {
  type Candidate,
  describeStall,
  type Job,
  type LineSpeech,
  mediaUrl,
  needsPerson,
  type ShotJobs,
  seconds,
} from '@green-fruit/shared';
import {
  ArrowRight,
  Check,
  History,
  type LucideIcon,
  Mic,
  Pause,
  Play,
  Plus,
  Video,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { api } from '../api.ts';
import { useJump } from '../jump.ts';
import { Picture } from '../MediaPlayer.tsx';
import { formatYuan } from '../money.ts';
import { candidateName } from '../NextSteps.tsx';
import { MANAGED, useOneSound } from '../one-sound.ts';
import { Problem } from '../Problems.tsx';
import { NotRead, useJobs, useShot } from '../shot/ShotProvider.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useAction } from '../useAction.ts';

/**
 * 点开一个镜头之后，它的制作过程：配音 → 候选 → 选用。放在画布上，读的是右边一栏同一份内容，
 * 所以在哪边选用、生成，两边都马上看得到。
 */
export function ShotProcess({
  landscape,
  onShowPanel,
  onClose,
}: {
  landscape: boolean;
  /** 右边一栏收起着的话，先展开。 */
  onShowPanel: () => void;
  onClose: () => void;
}) {
  const { shot, jobs } = useShot();
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 按键都来自里面的按钮，这里只是统一处理
    <div
      className="canvas-process-body"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      }}
    >
      <header className="canvas-process-header">
        <h3>镜头 {shot.number} 的制作过程</h3>
        <IconButton unlocked icon={X} label="收起制作过程" size="small" onClick={onClose} />
      </header>
      {jobs ? <Steps landscape={landscape} onShowPanel={onShowPanel} /> : <NotRead />}
    </div>
  );
}

function Steps({ landscape, onShowPanel }: { landscape: boolean; onShowPanel: () => void }) {
  const { shot, characters, running, refresh } = useShot();
  const jobs = useJobs();
  const { choose, busy, problem } = useChoose(shot.segment.id, jobs, refresh);
  /** 正在放哪一个：一句配音，或者一个候选。一次只放一个。 */
  const [playing, setPlaying] = useState<string | null>(null);
  // 换着放时，前一个停下来的消息可能晚到，不能把后一个也停了。
  const play = (id: string, on: boolean) =>
    setPlaying((now) => (on ? id : now === id ? null : now));
  useOneSound(playing !== null, () => setPlaying(null));
  const spokenMs = jobs.lines.reduce((sum, { take }) => sum + (take?.durationMs ?? 0), 0);
  const jump = useJump();
  /** 去右边的一处，收起着就先展开。 */
  const goSide = (id: string) => {
    flushSync(onShowPanel);
    jump(id);
  };
  const nameOf = (id: string) => characters.find((one) => one.id === id)?.name ?? '';
  return (
    <>
      {problem && <Problem text={problem} />}
      <div className="canvas-process-steps">
        {shot.lines.length > 0 && (
          <>
            <Step
              icon={Mic}
              title="配音"
              of={shot.number}
              note={spokenMs > 0 && `${seconds(spokenMs)} 秒`}
            >
              {/* biome-ignore lint/a11y/noNoninteractiveTabindex: 台词多时要能用键盘滚动 */}
              <ul className="canvas-lines nowheel nodrag" tabIndex={0} aria-label="台词的配音">
                {shot.lines.map((line) => (
                  <Line
                    key={line.id}
                    name={nameOf(line.characterId)}
                    text={line.text}
                    speech={jobs.lines.find(({ lineId }) => lineId === line.id)}
                    isPlaying={playing === line.id}
                    onPlay={(on) => play(line.id, on)}
                    waitingId={
                      jobs.jobs.find((job) => job.lineId === line.id && needsPerson(job))?.id
                    }
                    onAttend={(jobId) => goSide(`job-${jobId}`)}
                  />
                ))}
              </ul>
            </Step>
            <ArrowRight size={16} className="canvas-process-arrow" aria-hidden />
          </>
        )}
        <Step icon={Video} title="候选" of={shot.number} note={describeCandidates(jobs, running)}>
          <ul className={classes('canvas-candidates nowheel nodrag', landscape && 'landscape')}>
            {jobs.candidates.map((candidate) => (
              <CandidateTile
                key={candidate.jobId}
                candidate={candidate}
                name={candidateName(jobs.candidates, candidate)}
                isSelected={jobs.selection?.jobId === candidate.jobId}
                isPlaying={playing === candidate.jobId}
                busy={busy}
                onPlay={(on) => play(candidate.jobId, on)}
                onChoose={() => void choose(candidate.jobId)}
              />
            ))}
            <li>
              <button type="button" className="canvas-more" onClick={() => goSide('generate')}>
                <Plus size={18} aria-hidden />
                {jobs.candidates.length > 0 ? '再出几个' : '生成视频'}
              </button>
            </li>
          </ul>
        </Step>
      </div>
    </>
  );
}

/** 画布自己移一下、打开下面的抽屉时，会有一会儿看不见，不算。 */
const UNSEEN_MS = 600;
/**
 * 移到看不见的地方就停下：看不见的还在响，人找不到从哪里关。返回的 ref 放在正在放的那一个上。
 */
function useStopUnseen<E extends HTMLElement>(isPlaying: boolean, onStop: () => void) {
  const place = useRef<E>(null);
  const stop = useRef(onStop);
  useEffect(() => {
    stop.current = onStop;
  });
  useEffect(() => {
    if (!isPlaying || !place.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver((entries) => {
      clearTimeout(timer);
      if (entries.at(-1)?.isIntersecting === false) {
        timer = setTimeout(() => stop.current(), UNSEEN_MS);
      }
    });
    observer.observe(place.current);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [isPlaying]);
  return place;
}

function describeCandidates({ candidates, selection }: ShotJobs, running: readonly Job[]) {
  const [idle] = running.flatMap(({ stall }) => stall ?? []);
  const going = running.filter(({ stall }) => stall === null).length;
  if (going > 0) return `${going} 个正在做`;
  if (idle) return describeStall(idle);
  if (candidates.length === 0) return '还没有';
  return selection ? '可以随时换' : '选用一个';
}

function Step({
  icon: Icon,
  title,
  of,
  note,
  children,
}: {
  icon: LucideIcon;
  title: string;
  /** 哪个镜头的。右边也有一块叫“配音”，读屏软件要分得清。 */
  of: number;
  note: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="canvas-process-step" aria-label={`镜头 ${of} 的${title}`}>
      <h4>
        <Icon size={13} strokeWidth={2.1} aria-hidden />
        {title}
        <span className="muted">{note}</span>
      </h4>
      {children}
    </section>
  );
}

function Line({
  name,
  text,
  speech,
  isPlaying,
  onPlay,
  waitingId,
  onAttend,
}: {
  name: string;
  text: string;
  speech: LineSpeech | undefined;
  isPlaying: boolean;
  onPlay: (on: boolean) => void;
  /** 这一句等人处理的任务。 */
  waitingId: string | undefined;
  onAttend: (jobId: string) => void;
}) {
  // 过期的也能听，听过才好决定还能不能用。
  const current = speech?.takes.find(({ jobId }) => jobId === speech.currentId);
  const state = speech?.pending
    ? waitingId
      ? '等你处理'
      : '正在做'
    : speech?.sung
      ? '唱的，不用配音'
      : !current
        ? '还没有配音'
        : speech?.take
          ? `${seconds(current.result.durationMs)} 秒`
          : '可能过期';
  const place = useStopUnseen<HTMLLIElement>(isPlaying, () => onPlay(false));
  return (
    <li ref={place}>
      {current ? (
        <IconButton
          unlocked
          icon={isPlaying ? Pause : Play}
          size="small"
          label={`${isPlaying ? '停下' : '播放'}：${text}`}
          onClick={() => onPlay(!isPlaying)}
        />
      ) : (
        <span className="canvas-line-none">
          <Mic size={14} aria-hidden />
        </span>
      )}
      <span>
        <span className="canvas-line-text" title={text}>
          {name}：{text}
        </span>
        <span className={classes(waitingId || (current && !speech?.take) ? 'tone-warn' : 'muted')}>
          {state}
        </span>
        {waitingId && (
          <button type="button" className="attend-link" onClick={() => onAttend(waitingId)}>
            去处理<span className="visually-hidden">这句配音</span>
          </button>
        )}
      </span>
      {isPlaying && current && (
        <audio
          {...MANAGED}
          src={mediaUrl(current.result.mediaId)}
          autoPlay
          // 放完了，或者整集预演开始放、让它停下来。
          onPause={() => onPlay(false)}
        />
      )}
    </li>
  );
}

function CandidateTile({
  candidate: { result, costCents, simulated, free, expired },
  name,
  isSelected,
  isPlaying,
  busy,
  onPlay,
  onChoose,
}: {
  candidate: Candidate;
  name: string;
  isSelected: boolean;
  isPlaying: boolean;
  busy: boolean;
  onPlay: (on: boolean) => void;
  onChoose: () => void;
}) {
  const tile = useStopUnseen<HTMLLIElement>(isPlaying, () => onPlay(false));
  // 选用的可能排在后面，先露出来。只动这一条，不带着画布滚。
  useEffect(() => {
    const own = tile.current;
    const list = own?.parentElement;
    if (!isSelected || !own || !list) return;
    list.scrollLeft = own.offsetLeft - (list.clientWidth - own.offsetWidth) / 2;
  }, [isSelected, tile]);
  return (
    <li ref={tile} className={classes('canvas-candidate', isSelected && 'selected')}>
      <div className="canvas-candidate-picture">
        <Picture id={result.mediaId} width={320} />
        {isPlaying && (
          <video
            {...MANAGED}
            src={mediaUrl(result.mediaId)}
            autoPlay
            playsInline
            // 放完了，或者整集预演开始放、让它停下来。
            onPause={() => onPlay(false)}
            aria-label={`${name}的视频`}
          />
        )}
        <span className="canvas-candidate-name">
          {name}
          {expired && (
            <>
              <History size={12} strokeWidth={2.4} aria-hidden />
              <span className="visually-hidden">，可能过期</span>
            </>
          )}
        </span>
        <button
          type="button"
          className="canvas-play"
          aria-label={`${isPlaying ? '停下' : '播放'}${name}`}
          onClick={() => onPlay(!isPlaying)}
        >
          {isPlaying ? <Pause size={12} aria-hidden /> : <Play size={12} aria-hidden />}
        </button>
      </div>
      <Button
        size="small"
        variant={isSelected ? undefined : 'primary'}
        icon={isSelected ? Check : undefined}
        aria-label={`${isSelected ? '取消选用' : '选用'}${name}`}
        aria-pressed={isSelected}
        disabled={busy}
        onClick={onChoose}
      >
        {isSelected ? '已选用' : '选用'}
      </Button>
      <span className="muted">
        {free ? '不另外计费' : formatYuan(costCents)}
        {simulated && '（模拟）'}
      </span>
    </li>
  );
}

/** 选用一个，点选用着的就是取消。带上看到的选用，别处刚换过时不会盖掉。 */
function useChoose(segmentId: string, { selection }: ShotJobs, refresh: () => Promise<void>) {
  const { run, busy, problem } = useAction();
  const choose = (jobId: string) => {
    const isSelected = selection?.jobId === jobId;
    return run(isSelected ? '取消选用' : '选用', async () => {
      try {
        await api('POST', `/api/segments/${segmentId}/selection`, {
          body: { jobId: isSelected ? null : jobId, replaces: selection?.jobId ?? null },
        });
      } finally {
        await refresh();
      }
    });
  };
  return { choose, busy, problem };
}
