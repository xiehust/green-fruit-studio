import {
  describeDoubts,
  describeStall,
  findDoubts,
  jobStatusLabel,
  MACHINE_WAIT_MINUTES,
  MUSIC_BUSY_WORDS,
  type Music,
  type MusicJobKind,
  type MusicPiece,
  needsPerson,
} from '@green-fruit/shared';
import { Check, ChevronDown, CircleCheck, Headphones, TriangleAlert, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { ago, useNow } from '../ago.ts';
import { api } from '../api.ts';
import { recordPath } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Panel } from '../ui/Panel.tsx';
import { ProgressBar } from '../ui/Progress.tsx';
import { notify } from '../ui/Toast.tsx';
import { useAction } from '../useAction.ts';
import { HowToStart } from './HowToStart.tsx';
import { findSung, Lyrics } from './Lyrics.tsx';
import { SongPlayer, type SongPlayerHandle } from './SongPlayer.tsx';

/** 先显示这么多批，以前的收起来。还在做的不收，不然看不到它做到哪里。 */
const BATCHES_SHOWN = 3;
const isUnfinished = ({ job }: MusicPiece) => !job.result && job.status !== 'failed';

/** 出好的和正在出的，一批一批地列，新的在前。听过，选一首放进这部作品的音乐。 */
/** 就用这一首拍。返回有没有换成：已经切过镜头的会先问。 */
export type UseSong = ((musicId: string, name: string) => Promise<boolean>) | null;

export function Pieces({
  url,
  pieces,
  onUse,
  onChanged,
}: {
  url: string;
  pieces: readonly MusicPiece[];
  /** MV 才有。 */
  onUse: UseSong;
  onChanged: () => Promise<void>;
}) {
  const now = useNow();
  const [isAll, setAll] = useState(false);
  // 看到它还在做的，做好了也留着，不然正好在眼前消失。
  const [kept] = useState(() => new Set<string>());
  // 取消了的不用再看，记录里还有。
  const shown = pieces.filter(({ job }) => job.status !== 'cancelled');
  const batches = [...Map.groupBy(shown, ({ job }) => job.requestId).values()];
  if (batches.length === 0) {
    return (
      <Panel title="候选">
        <EmptyState icon={Headphones}>
          还没有出过。在左边写好再出几首，做好就能在这里听，挑一首{onUse ? '来拍' : '放进成片'}。
        </EmptyState>
      </Panel>
    );
  }
  for (const own of batches) if (own[0] && own.some(isUnfinished)) kept.add(own[0].job.requestId);
  const visible = batches.filter(
    (own, index) => isAll || index < BATCHES_SHOWN || kept.has(own[0]?.job.requestId ?? ''),
  );
  return (
    <>
      {visible.map((own) => {
        const [first] = own;
        if (!first) return null;
        const unit = first.makes === 'song' ? '首' : '段';
        return (
          <Panel
            key={first.job.requestId}
            className="music-batch"
            title={first.name}
            note={`${own.length} ${unit}${first.makes === 'song' ? '歌' : '配乐'}，${ago(first.job.createdAt, now)}出的`}
            aria-label={`${first.name}的候选`}
          >
            <p className="muted song-style">{first.style}</p>
            <ul className="pieces">
              {own.map((piece) => (
                <Piece key={piece.job.id} {...{ url, piece, unit, onUse, onChanged }} />
              ))}
            </ul>
          </Panel>
        );
      })}
      {visible.length < batches.length && (
        <div>
          <Button unlocked variant="quiet" icon={ChevronDown} onClick={() => setAll(true)}>
            还有以前的 {batches.length - visible.length} 批
          </Button>
        </div>
      )}
    </>
  );
}

function Piece({
  url,
  piece,
  unit,
  onUse,
  onChanged,
}: {
  url: string;
  piece: MusicPiece;
  unit: string;
  onUse: UseSong;
  onChanged: () => Promise<void>;
}) {
  const { job, number, name, timing, timingProblem, notes, musicId } = piece;
  const { run, busy, problem } = useAction();
  const player = useRef<SongPlayerHandle>(null);
  const [sungIndex, setSungIndex] = useState(-1);
  const [isOpen, setOpen] = useState(false);
  const title = `${name} ${number} 号`;
  const hasDoubts = timing !== null && findDoubts(timing).some(({ note }) => note !== '');
  const choose = () =>
    run('放进音乐', async () => {
      const music = await api<Music>('POST', `${url}/choices`, { body: { jobId: job.id } });
      if (onUse && piece.makes === 'song') {
        await onUse(music.id, music.name);
        return;
      }
      await onChanged();
      notify(`“${music.name}”放进了这部作品的音乐，在成片页能选它`);
    });
  const cancel = () =>
    run('取消', async () => {
      try {
        await api('POST', `/api/jobs/${job.id}/cancel`);
      } finally {
        await onChanged();
      }
    });
  return (
    <li id={`job-${job.id}`} className="piece" tabIndex={-1}>
      <div className="piece-head">
        <strong>{number} 号</strong>
        {timing?.bpm && <span className="muted">{Math.round(timing.bpm)} BPM</span>}
        {timing?.lines[0] && (
          <span className="muted">{(timing.lines[0].startMs / 1000).toFixed(1)} 秒开始唱</span>
        )}
        {timing && (
          <Badge tone={hasDoubts ? 'warn' : 'ok'} icon={hasDoubts ? TriangleAlert : CircleCheck}>
            {describeDoubts(timing)}
          </Badge>
        )}
        {job.result && (
          <div className="piece-actions">
            {musicId ? (
              <Badge tone="ok" icon={Check}>
                已经放进音乐
              </Badge>
            ) : (
              <Button size="small" icon={Check} disabled={busy} onClick={() => void choose()}>
                {onUse ? `用 ${number} 号拍` : `用这一${unit}`}
              </Button>
            )}
          </div>
        )}
      </div>
      {job.result ? (
        <SongPlayer
          ref={player}
          mediaId={job.result.mediaId}
          durationMs={job.result.durationMs}
          label={title}
          onTime={(ms) => setSungIndex(findSung(timing, ms))}
        />
      ) : (
        <Making {...{ job, unit, busy }} onCancel={() => void cancel()} />
      )}
      {notes && <p className="hint warning-text">{notes}。</p>}
      {timingProblem && <p className="hint">{timingProblem}。</p>}
      {timing && (
        <>
          <Button
            unlocked
            size="small"
            variant="quiet"
            icon={ChevronDown}
            className="piece-more"
            aria-expanded={isOpen}
            onClick={() => setOpen(!isOpen)}
          >
            {isOpen ? '收起歌词' : '看每一句'}
          </Button>
          {isOpen && (
            <Lyrics
              timing={timing}
              sungIndex={sungIndex}
              onPlay={(ms) => player.current?.playFrom(ms)}
            />
          )}
        </>
      )}
      <Problem text={problem} />
    </li>
  );
}

/** 还没有做好的，或者没有做成的。 */
export function Making({
  job,
  unit,
  busy,
  onCancel,
}: {
  job: MusicPiece['job'];
  unit: string;
  busy: boolean;
  onCancel: () => void;
}) {
  const isMaking = job.status === 'submitting' && !job.stall && !job.cancelRequested;
  const isOff = job.stall === 'off' && !job.cancelRequested;
  const isWaiting = job.status === 'queued' && !job.stall && !job.problem;
  const status = job.cancelRequested
    ? '正在取消'
    : job.stall
      ? describeStall(job.stall)
      : jobStatusLabel(job);
  if (job.status === 'failed') return <Problem text={`没有做成：${job.problem}`} />;
  return (
    <div className="piece-making">
      <p role="status">
        <strong>{status}</strong>
        <span className="muted">
          {job.cancelRequested
            ? '一两秒就好。机器可能还在做这一首，做完才轮到下一首'
            : isMaking
              ? `${MUSIC_BUSY_WORDS[job.kind as MusicJobKind]}。关掉页面也不影响`
              : isWaiting
                ? '机器一次只做一件，轮到就开始'
                : isOff
                  ? `还没有交出去。开好就自动接着做，最多等 ${MACHINE_WAIT_MINUTES.start} 分钟`
                  : job.problem}
        </span>
      </p>
      {isOff && (
        <p className="hint">
          <HowToStart makes={job.kind === 'score' ? 'score' : 'song'} />
        </p>
      )}
      {isMaking && <ProgressBar label={`${job.text}：${status}`} value={null} />}
      {needsPerson(job) && <Link to={recordPath(job.workId, job.id)}>去“生成记录”处理</Link>}
      {job.canCancel && (
        <Button size="small" icon={X} disabled={busy} onClick={onCancel}>
          不要这一{unit}
        </Button>
      )}
    </div>
  );
}
