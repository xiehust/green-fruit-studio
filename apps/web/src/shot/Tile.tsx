import { mediaUrl, seconds, VIDEO_MODE_LABELS } from '@green-fruit/shared';
import {
  Check,
  FileText,
  History,
  Maximize2,
  RotateCw,
  TriangleAlert,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { FreshnessNotice } from '../FreshnessNotice.tsx';
import { JumpButton } from '../JumpButton.tsx';
import { formatPrice } from '../money.ts';
import { MANAGED } from '../one-sound.ts';
import { describeSelection, SelectButton } from '../SelectButton.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { Modal } from '../ui/Modal.tsx';
import type { NamedCandidate } from './Compare.tsx';
import { useJobs, useShot } from './ShotProvider.tsx';
import type { SyncPlayer } from './sync-player.ts';
import { usePlayerState } from './useSyncPlayer.ts';

/** 一个候选：画面、字幕、写明的依据，和选用。 */
export function Tile({
  candidate,
  player,
  captions,
  isExpired,
  sound,
  onSound,
  onZoom,
}: {
  candidate: NamedCandidate;
  player: SyncPlayer;
  captions: boolean;
  /** 就是“下一步”里说的那个。 */
  isExpired: boolean;
  /** 放的是它的声音。 */
  sound: boolean;
  onSound: () => void;
  onZoom: () => void;
}) {
  const jobs = useJobs();
  const isSelected = jobs.selection?.jobId === candidate.jobId;
  const name = `候选 ${candidate.number}`;
  return (
    <article
      id={`candidate-${candidate.jobId}`}
      tabIndex={-1}
      className={classes('candidate-tile', isSelected && 'selected')}
      aria-label={name}
    >
      <div className={classes('tile-picture', candidate.aspectRatio === '16:9' && 'landscape')}>
        <SyncedVideo candidate={candidate} player={player} />
        <span className="tile-number" aria-hidden="true">
          {candidate.number}
        </span>
        <div className="tile-tools">
          <IconButton
            unlocked
            icon={sound ? Volume2 : VolumeX}
            size="small"
            label={sound ? `关掉${name}的声音` : `放${name}的声音`}
            aria-pressed={sound}
            onClick={onSound}
          />
          <IconButton
            unlocked
            icon={Maximize2}
            size="small"
            label={`放大${name}，和定稿对照`}
            onClick={onZoom}
          />
        </div>
        {captions && <CaptionLine player={player} captions={candidate.captions} />}
        <VideoProblem candidate={candidate} player={player} />
      </div>
      <CandidateInfo candidate={candidate} isExpired={isExpired} />
    </article>
  );
}

/** 交给播放器一起放的视频。点画面也是播放和暂停。 */
export function SyncedVideo({
  candidate: { jobId, number, result },
  player,
}: {
  candidate: NamedCandidate;
  player: SyncPlayer;
}) {
  const attach = useCallback(
    (video: HTMLVideoElement | null) => {
      if (!video) return;
      const detach = player.attach(jobId, video);
      video.addEventListener('click', player.toggle);
      return () => {
        video.removeEventListener('click', player.toggle);
        detach();
      };
    },
    [player, jobId],
  );
  const source = { src: mediaUrl(result.mediaId), preload: 'auto' as const, playsInline: true };
  return <video ref={attach} {...source} {...MANAGED} aria-label={`候选 ${number}的视频`} />;
}

/** 这个候选的视频没有读到。别的照样能放。 */
export function VideoProblem({
  candidate: { jobId, number },
  player,
}: {
  candidate: NamedCandidate;
  player: SyncPlayer;
}) {
  const state = usePlayerState(player).broken[jobId];
  if (!state) return null;
  return (
    <div className="video-problem" role="alert">
      <p>
        {state === 'loading'
          ? `候选 ${number}还没有读到，读到了会自己跟上`
          : `候选 ${number}的视频没有读到`}
      </p>
      {state === 'failed' && (
        <Button unlocked size="small" icon={RotateCw} onClick={() => player.retry(jobId)}>
          重试
        </Button>
      )}
    </div>
  );
}

/** 说到哪一句，就显示哪一句。 */
export function CaptionLine({
  player,
  captions,
}: {
  player: SyncPlayer;
  captions: NamedCandidate['captions'];
}) {
  const [at, setAt] = useState(-1);
  useEffect(
    () =>
      player.onTime((time) => {
        const ms = time * 1000;
        setAt(captions.findIndex(({ startMs, endMs }) => ms >= startMs && ms < endMs));
      }),
    [player, captions],
  );
  const text = captions[at]?.text;
  return text ? <p className="tile-caption">{text}</p> : null;
}

/** 今天的只写几点几分。 */
function describeTime(at: string) {
  const time = new Date(at);
  const isToday = time.toDateString() === new Date().toDateString();
  return time.toLocaleString('zh-CN', {
    ...(isToday ? {} : { month: 'numeric', day: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 画面下面：什么时候、用什么模型、花了多少，过期了是哪里改了，以及选用。 */
export function CandidateInfo({
  candidate,
  isExpired,
  label,
}: {
  candidate: NamedCandidate;
  isExpired: boolean;
  /** 重叠对比时写明是左边还是右边。 */
  label?: string;
}) {
  const { shot, refresh } = useShot();
  const jobs = useJobs();
  const { jobId, number, createdAt, modelLabel, mode, costCents, simulated, free, result } =
    candidate;
  const { imported } = candidate;
  const { selection } = jobs;
  const isSelected = selection?.jobId === jobId;
  const name = `候选 ${number}`;
  const time = new Date(createdAt).toLocaleString('zh-CN');
  return (
    <div className="tile-info">
      <div className="tile-row">
        <div className="tile-facts">
          <p>
            <strong>
              {label && `${label}：`}
              {name}
            </strong>{' '}
            {isSelected && (
              <Badge tone="ok" icon={Check}>
                已选用
              </Badge>
            )}
            {candidate.expired && (
              <Badge tone="warn" icon={History}>
                可能过期
              </Badge>
            )}
          </p>
          {imported ? (
            <p
              className="muted tile-file"
              title={`${time} 导入“${imported.name}”，${seconds(result.durationMs)} 秒`}
            >
              {describeTime(createdAt)} 导入的 · 没有花费 · {imported.name}
            </p>
          ) : (
            <p className="muted" title={`${time} 生成，${seconds(result.durationMs)} 秒`}>
              {describeTime(createdAt)} 生成 · {modelLabel}
              {free ? ' · ' : `（${VIDEO_MODE_LABELS[mode]}）· 花费 `}
              {formatPrice(costCents, simulated, free)}
            </p>
          )}
        </div>
        <div className="tile-actions">
          <Basis candidate={candidate}>
            {isSelected && selection && <p>{describeSelection(selection)}。</p>}
          </Basis>
          <SelectButton
            url={`/api/segments/${shot.segment.id}/selection`}
            jobId={jobId}
            selection={selection}
            name={name}
            onChanged={refresh}
          />
        </div>
      </div>
      {candidate.soundNotes.map((note) => (
        <p key={note} className="tile-note">
          <TriangleAlert size={14} aria-hidden />
          {note}
        </p>
      ))}
      <FreshnessNotice jobId={jobId} freshness={candidate} onChanged={refresh}>
        {isExpired ? (
          <JumpButton to="next">有影响，重做</JumpButton>
        ) : (
          <span className="muted">有影响的话，不选用它就行</span>
        )}
      </FreshnessNotice>
    </div>
  );
}

/** 这个候选是照什么生成的。 */
function Basis({ candidate, children }: { candidate: NamedCandidate; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { number, approvals, content, prompt, createdAt, upscale } = candidate;
  const body = useRef<HTMLDivElement>(null);
  const { imported, result, frameRate } = candidate;
  if (imported) {
    return (
      <>
        <IconButton
          unlocked
          icon={FileText}
          size="small"
          label={`候选 ${number}是从哪里来的`}
          onClick={() => setOpen(true)}
        />
        <Modal open={open} onClose={() => setOpen(false)} title={`候选 ${number}是导入的`}>
          <div ref={body} className="modal-body">
            <p>{new Date(createdAt).toLocaleString('zh-CN')} 导入，没有花费。</p>
            {children}
            <dl className="pairs">
              <div>
                <dt>文件</dt>
                <dd>{imported.name}</dd>
              </div>
              <div>
                <dt>画面</dt>
                <dd>
                  {seconds(result.durationMs)} 秒，每秒 {Number(frameRate.toFixed(2))} 帧，
                  {imported.isOriginal ? '原样留下' : '转成了浏览器放得了的格式（H.264）'}
                </dd>
              </div>
            </dl>
            <p className="muted">它不是照提示词和定稿做的，所以改了那些，也不会标成“可能过期”。</p>
          </div>
        </Modal>
      </>
    );
  }
  return (
    <>
      <IconButton
        unlocked
        icon={FileText}
        size="small"
        label={`候选 ${number}生成时的内容和提示词`}
        onClick={() => setOpen(true)}
      />
      <Modal open={open} onClose={() => setOpen(false)} title={`候选 ${number}生成时的内容`} wide>
        <div ref={body} className="modal-body">
          <p>{new Date(createdAt).toLocaleString('zh-CN')} 生成。</p>
          {children}
          {upscale && <p className="muted">{upscale}。</p>}
          <dl className="pairs">
            <div>
              <dt>定稿</dt>
              <dd>{approvals.join('；')}</dd>
            </div>
            {content.map(({ label, value }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <h3>提示词</h3>
          <pre className="prompt">{prompt}</pre>
        </div>
      </Modal>
    </>
  );
}
