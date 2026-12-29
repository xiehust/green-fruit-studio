import {
  type CanvasReference,
  mediaUrl,
  SHOT_SIZE_LABELS,
  sceneLabel,
  seconds,
} from '@green-fruit/shared';
import type { NodeProps, NodeTypes } from '@xyflow/react';
import {
  Check,
  CircleCheck,
  FileText,
  Link2,
  Lock,
  MapPin,
  Mic,
  UserRound,
  Video,
} from 'lucide-react';
import { createContext, memo, useContext, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { APPROVAL_LOOKS } from '../ApprovalBadge.tsx';
import { episodeShotsPath, scriptPath } from '../links.ts';
import { Picture } from '../MediaPlayer.tsx';
import { lookOfShot } from '../stages.ts';
import { Badge } from '../ui/Badge.tsx';
import { classes } from '../ui/classes.ts';
import type { ReferenceNode, SceneNode, ScriptNode, SegmentNode, ShotNode } from './board-nodes.ts';
import { type Mark, marksOf, type Target } from './state.ts';

/** 节点里的操作。不放进节点的数据里，数据才能直接比较有没有变。 */
export const BoardContext = createContext<{
  onSelect: (target: Target) => void;
  onOpen: (shotId: string) => void;
} | null>(null);
function useBoard() {
  const board = useContext(BoardContext);
  if (!board) throw new Error('只能放在画布里');
  return board;
}

const ScriptCard = memo(function ScriptCard({
  data: { workId, script, scenes, shots, totalMs },
}: NodeProps<ScriptNode>) {
  return (
    <article className="canvas-card" aria-label="剧本">
      <header>
        <FileText size={14} strokeWidth={2.1} className="canvas-script-icon" aria-hidden />
        {script ? (
          <Link to={scriptPath(workId, script.id)} className="strong-link">
            剧本
          </Link>
        ) : (
          <strong>剧本</strong>
        )}
        {script && (
          <Badge tone="ok" icon={Check}>
            已确认
          </Badge>
        )}
      </header>
      <p className="canvas-excerpt">{script ? script.excerpt : '这一集是手工建的，没有剧本。'}</p>
      <p className="muted">
        {scenes} 场 · {shots} 个镜头 · {seconds(totalMs)} 秒
      </p>
    </article>
  );
});

const ReferenceCard = memo(function ReferenceCard({
  data: { reference, color, uses, selected, emphasis },
}: NodeProps<ReferenceNode>) {
  const { onSelect } = useBoard();
  const { kind, id, name, approvedNumber, status, voice } = reference;
  const Icon = kind === 'look' ? UserRound : MapPin;
  return (
    <button
      type="button"
      className={classes('canvas-card', 'canvas-reference', selected && 'selected', emphasis)}
      aria-pressed={selected}
      onClick={() => onSelect(selected ? null : { kind, id })}
    >
      <span className="canvas-card-header">
        <Icon size={14} strokeWidth={2.1} style={{ color }} aria-hidden />
        <strong className="cut">{name}</strong>
        <Badge tone={APPROVAL_LOOKS[status].tone} icon={approvedNumber === null ? undefined : Lock}>
          {approvedNumber === null ? '没定稿' : `第 ${approvedNumber} 版`}
        </Badge>
      </span>
      <span className="canvas-card-pictures">
        <ReferencePictures reference={reference} />
      </span>
      <span className="muted cut">
        {kind === 'look' && `${voice ?? '还没选音色'} · `}用在 {uses} 个镜头
      </span>
    </button>
  );
});

function ReferencePictures({ reference: { kind, images } }: { reference: CanvasReference }) {
  if (images.length === 0) return <span className="blank" />;
  // 脸最好认，放在最前面。地点只放全景。
  const shown =
    kind === 'look'
      ? images.toSorted((a, b) => Number(b.purpose === 'face') - Number(a.purpose === 'face'))
      : images.filter(({ purpose }) => purpose === 'wide').slice(0, 1);
  const pictures = shown.length > 0 ? shown : images.slice(0, 1);
  return pictures.map(({ id }) => <Picture key={id} id={id} width={kind === 'look' ? 160 : 640} />);
}

const SceneFrame = memo(function SceneFrame({
  data: { scene, number, shots, totalMs, counts, episodeId },
}: NodeProps<SceneNode>) {
  const label = sceneLabel(number, scene.location.name, scene.time);
  return (
    <section className="canvas-scene" aria-label={label}>
      <header>
        <h2 className="cut" title={label}>
          {label}
        </h2>
        <span className="muted">
          {shots} 个镜头 · {seconds(totalMs)} 秒
        </span>
        <span className="canvas-scene-counts">
          {counts.selected > 0 && (
            <Badge tone="ok" icon={CircleCheck}>
              {counts.selected} 已选用
            </Badge>
          )}
          {counts.waiting > 0 && <Badge tone="warn">{counts.waiting} 待处理</Badge>}
          {counts.active > 0 && <Badge tone="run">{counts.active} 生成中</Badge>}
          {counts.untouched > 0 && <Badge>{counts.untouched} 没生成</Badge>}
        </span>
      </header>
      {shots === 0 && (
        <p className="muted">
          还没有镜头。<Link to={episodeShotsPath(episodeId)}>去新建</Link>
        </p>
      )}
    </section>
  );
});

const SegmentFrame = memo(function SegmentFrame({ data: { label } }: NodeProps<SegmentNode>) {
  return (
    <div className="canvas-segment">
      {label && (
        <span>
          <Link2 size={12} strokeWidth={2.2} aria-hidden />
          {label}
        </span>
      )}
    </div>
  );
});

const ShotCard = memo(function ShotCard({
  data: { shot, progress, selected, emphasis, tabbable, landscape },
}: NodeProps<ShotNode>) {
  const { onSelect, onOpen } = useBoard();
  const { id, number, size, durationMs, action } = shot;
  const look = progress && lookOfShot(progress);
  const marks = progress && marksOf(progress);
  const videoId = progress?.videoId;
  const { isHovering, ...hover } = useHover();
  const sizeLabel = size && SHOT_SIZE_LABELS[size];
  const length = `${seconds(durationMs)} 秒`;
  return (
    <button
      type="button"
      data-shot={id}
      tabIndex={tabbable ? 0 : -1}
      aria-pressed={selected}
      className={classes('canvas-shot', landscape && 'landscape', selected && 'selected', emphasis)}
      onClick={() => onSelect({ kind: 'shot', id })}
      onDoubleClick={() => onOpen(id)}
      {...hover}
    >
      <span className={classes('canvas-shot-picture', !videoId && 'empty')}>
        <Picture id={videoId} width={landscape ? 640 : 320} />
        {videoId && isHovering && (
          <video
            src={mediaUrl(videoId)}
            autoPlay
            loop
            muted
            playsInline
            tabIndex={-1}
            aria-hidden="true"
          />
        )}
        <span className="canvas-shot-name">
          <span className="visually-hidden">镜头 </span>
          {number}
          {sizeLabel && ` · ${sizeLabel}`}
        </span>
        <span className="canvas-shot-length">{length}</span>
        {look && (
          <span className={classes('canvas-shot-state', look.tone)}>
            <look.icon size={13} strokeWidth={2.2} aria-hidden />
            <span className="cut">{look.text}</span>
          </span>
        )}
      </span>
      <span className="canvas-shot-action">{action || '还没有填写动作'}</span>
      {marks && (
        <span className="canvas-shot-marks">
          <MarkIcon icon={Mic} mark={marks.speech ?? { tone: undefined, text: '没有台词' }} />
          <MarkIcon icon={Video} mark={marks.video} />
          <MarkIcon icon={CircleCheck} mark={marks.selection} />
        </span>
      )}
    </button>
  );
});

function MarkIcon({ icon: Icon, mark: { tone, text } }: { icon: typeof Mic; mark: Mark }) {
  return (
    <span className={`tone-${tone ?? 'none'}`} title={text}>
      <Icon size={13} strokeWidth={2} aria-hidden />
      <span className="visually-hidden">{text}</span>
    </span>
  );
}

/** 鼠标停住一会儿才算，移动画布时路过的不算。系统里选了减少动态效果时不播放。 */
const HOVER_AFTER_MS = 350;
function useHover() {
  const [isOver, setOver] = useState(false);
  const [isHovering, setHovering] = useState(false);
  useEffect(() => {
    if (!isOver || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = setTimeout(() => setHovering(true), HOVER_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setHovering(false);
    };
  }, [isOver]);
  return {
    isHovering,
    onPointerEnter: () => setOver(true),
    onPointerLeave: () => setOver(false),
  };
}

export const NODE_TYPES: NodeTypes = {
  script: ScriptCard,
  reference: ReferenceCard,
  scene: SceneFrame,
  segment: SegmentFrame,
  shot: ShotCard,
};
