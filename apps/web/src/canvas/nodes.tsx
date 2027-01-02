import {
  type CanvasReference,
  mediaUrl,
  SHOT_SIZE_LABELS,
  sceneLabel,
  seconds,
  TIMELINE_STATE_LABELS,
  TIMELINE_STATES,
} from '@green-fruit/shared';
import type { NodeProps, NodeTypes } from '@xyflow/react';
import {
  Box,
  Check,
  CircleCheck,
  FileText,
  Link2,
  Lock,
  MapPin,
  Mic,
  Music,
  Play,
  TriangleAlert,
  UserRound,
  Video,
  Zap,
} from 'lucide-react';
import { createContext, memo, useContext, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { APPROVAL_LOOKS } from '../ApprovalBadge.tsx';
import { cutPath, episodeShotsPath, musicPath, previzPath, scriptPath } from '../links.ts';
import { Picture } from '../MediaPlayer.tsx';
import { STATE_TONES } from '../preview/words.ts';
import { usePlace } from '../shell/place.tsx';
import { lookOfShot } from '../stages.ts';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { Tooltip } from '../ui/Tooltip.tsx';
import type {
  ProcessNode,
  ReferenceNode,
  SceneNode,
  ScriptNode,
  SegmentNode,
  ShotNode,
} from './board-nodes.ts';
import { referenceKey } from './layout.ts';
import { type Mark, marksOf, type Target } from './state.ts';

/** 节点里的操作。不放进节点的数据里，数据才能直接比较有没有变。 */
export const BoardContext = createContext<{
  onSelect: (target: Target) => void;
  /** 选中一个镜头，展开它的制作过程。 */
  onExpand: (shotId: string, byMouse: boolean) => void;
  onOpen: (shotId: string) => void;
  /** 打开一场的报价框。 */
  onFill: (sceneId: string) => void;
  /** 要去右边处理任务，收起着就先展开。 */
  onAttend: () => void;
  onSlot: (slot: HTMLElement | null) => void;
  /** 焦点到了一份定稿，要让它看得见。 */
  onReach: (key: string) => void;
} | null>(null);
function useBoard() {
  const board = useContext(BoardContext);
  if (!board) throw new Error('只能放在画布里');
  return board;
}

const ScriptCard = memo(function ScriptCard({
  data: { workId, script, song, episodeId, scenes, shots, totalMs },
}: NodeProps<ScriptNode>) {
  if (song !== undefined) {
    return (
      <article className="canvas-card" aria-label="歌">
        <header>
          <Music size={14} strokeWidth={2.1} className="canvas-script-icon" aria-hidden />
          <Link to={musicPath(workId)} className="strong-link">
            歌
          </Link>
          {song?.isTimed && (
            <Badge tone="ok" icon={Check}>
              对过歌词
            </Badge>
          )}
        </header>
        <p className="canvas-excerpt">{song?.name ?? '还没有选歌。'}</p>
        <p className="muted">
          <Link to={cutPath(episodeId)}>{shots} 个镜头</Link> · {seconds(totalMs)} 秒
        </p>
      </article>
    );
  }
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
  data: { reference, color, uses, hasVoice, selected, emphasis },
}: NodeProps<ReferenceNode>) {
  const { onSelect, onReach } = useBoard();
  const { kind, id, name, approvedNumber, status, voice } = reference;
  const Icon = kind === 'look' ? UserRound : MapPin;
  return (
    <button
      type="button"
      className={classes('canvas-card', 'canvas-reference', selected && 'selected', emphasis)}
      aria-pressed={selected}
      onClick={() => onSelect(selected ? null : { kind, id })}
      onFocus={() => onReach(referenceKey(reference))}
    >
      <span className="canvas-card-header">
        <Icon size={14} strokeWidth={2.1} style={{ color }} aria-hidden />
        <strong className="cut">{name}</strong>
        <Badge tone={APPROVAL_LOOKS[status].tone} icon={approvedNumber === null ? undefined : Lock}>
          {approvedNumber === null
            ? '没定稿'
            : `第 ${approvedNumber} 版${status === 'changed' ? '，有改动' : ''}`}
        </Badge>
      </span>
      <span className="canvas-card-pictures">
        <ReferencePictures reference={reference} />
      </span>
      <span className="muted cut">
        {kind === 'look' && hasVoice && `${voice ?? '还没选音色'} · `}用在 {uses} 个镜头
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
  data: { scene, number, shots, totalMs, counts, episodeId, fill },
}: NodeProps<SceneNode>) {
  const { onFill } = useBoard();
  const label = scene.section ?? sceneLabel(number, scene.location.name, scene.time);
  return (
    <section className="canvas-scene" aria-label={label}>
      <header>
        <h2 className="cut" title={label}>
          {label}
        </h2>
        <span className="muted cut canvas-scene-size">
          {shots} 个镜头 · {seconds(totalMs)} 秒
        </span>
        <span className="canvas-scene-counts">
          {TIMELINE_STATES.filter((state) => counts[state] > 0).map((state) => (
            <Badge
              key={state}
              tone={STATE_TONES[state]}
              icon={state === 'selected' ? CircleCheck : undefined}
            >
              {counts[state]} {TIMELINE_STATE_LABELS[state]}
            </Badge>
          ))}
        </span>
        {fill && shots > 0 && (fill.text || fill.blocked > 0 || !fill.isRead) && (
          <Button size="small" icon={Zap} onClick={() => onFill(scene.id)}>
            <span>
              {(fill.text || !fill.isRead) && '补齐'}
              <span className="canvas-scene-number">第 {number} 场</span>
              {fill.text ? ` · ${fill.text}` : fill.isRead && '还缺什么'}
            </span>
          </Button>
        )}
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
  data: {
    shot,
    together,
    progress,
    selected,
    emphasis,
    tabbable,
    landscape,
    playing,
    attend,
    previz,
  },
}: NodeProps<ShotNode>) {
  const { onExpand, onOpen, onAttend } = useBoard();
  const { id, number, size, durationMs, action } = shot;
  const look = progress && lookOfShot(progress);
  const marks = progress && marksOf(progress);
  /** MV 唱的是歌，没有配音。 */
  const isMv = usePlace().summary?.work.kind === 'mv';
  const videoId = progress?.videoId;
  const { isHovering, ...hover } = useHover();
  const sizeLabel = size && SHOT_SIZE_LABELS[size];
  const length = `${seconds(durationMs)} 秒`;
  return (
    <>
      <button
        type="button"
        data-shot={id}
        tabIndex={tabbable ? 0 : -1}
        aria-pressed={selected}
        className={classes(
          'canvas-shot',
          landscape && 'landscape',
          selected && 'selected',
          emphasis,
        )}
        onClick={({ detail }) => onExpand(id, detail > 0)}
        onDoubleClick={() => onOpen(id)}
        {...hover}
      >
        <span className={classes('canvas-shot-picture', !videoId && 'empty')}>
          <Picture id={videoId} width={landscape ? 640 : 320} atMs={progress?.videoAtMs ?? 0} />
          {videoId && isHovering && (
            <video
              src={`${mediaUrl(videoId)}#t=${(progress?.videoAtMs ?? 0) / 1000}`}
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
          {playing && (
            <span className="canvas-shot-playing">
              <Play size={11} aria-hidden />
              正在放
            </span>
          )}
          {look && (
            <span className={classes('canvas-shot-state', look.tone)}>
              <look.icon size={13} strokeWidth={2.2} aria-hidden />
              <span className="cut">{look.text}</span>
            </span>
          )}
        </span>
        {together.length > 0 && (
          <span className="visually-hidden">和镜头 {together.join('、')} 合成一段</span>
        )}
        {previz && (
          <span className="visually-hidden">{previz.mismatch ? '白模对不上' : '有白模'}</span>
        )}
        <span className="canvas-shot-action">{action || '还没有填写动作'}</span>
        {marks && (
          <span className="canvas-shot-marks">
            {!isMv && (
              <MarkIcon icon={Mic} mark={marks.speech ?? { tone: undefined, text: '没有台词' }} />
            )}
            <MarkIcon icon={Video} mark={marks.video} />
            <MarkIcon icon={CircleCheck} mark={marks.selection} />
          </span>
        )}
      </button>
      {previz?.isFirst && (
        <PrevizMark
          shotId={id}
          numbers={[number, ...together]}
          mismatch={previz.mismatch}
          tabbable={tabbable}
        />
      )}
      {attend && (
        <Link
          to={attend}
          // 和展开的样子一起记，见 CanvasPage。
          replace={attend.startsWith('/episodes/')}
          className="attend-link canvas-shot-attend nodrag"
          tabIndex={tabbable ? 0 : -1}
          onClick={onAttend}
        >
          去处理<span className="visually-hidden">镜头 {number} 的任务</span>
        </Link>
      )}
    </>
  );
});

/** 这一段有白模，点了直接去看。对不上的换成警告的样子，写明为什么。 */
function PrevizMark({
  shotId,
  numbers,
  mismatch,
  tabbable,
}: {
  shotId: string;
  numbers: readonly number[];
  mismatch: string;
  tabbable: boolean;
}) {
  const label = mismatch ? '白模对不上' : '白模';
  const why = mismatch && `${mismatch}。改好或者去掉它，才能生成`;
  const Icon = mismatch ? TriangleAlert : Box;
  return (
    <Tooltip text={why || `打开镜头 ${numbers.join('、')} 的白模`}>
      <Link
        to={previzPath(shotId)}
        className={classes('canvas-shot-previz', 'nodrag', mismatch && 'warn')}
        aria-label={`镜头 ${numbers.join('、')} 的${label}${why && `：${why}`}`}
        draggable={false}
        tabIndex={tabbable ? 0 : -1}
      >
        <span>
          <Icon size={12} strokeWidth={2.2} aria-hidden />
          {label}
        </span>
      </Link>
    </Tooltip>
  );
}

/** 这么久还没有放进内容，多半是没有读到。原因写在右边一栏，它可能收起着。 */
const TOO_LONG_MS = 8000;

/** 展开的制作过程，读到之前先占好位置。 */
const ProcessFrame = memo(function ProcessFrame({ data: { pointerX } }: NodeProps<ProcessNode>) {
  const { onSlot } = useBoard();
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), TOO_LONG_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <section className="canvas-process" aria-label="制作过程">
      <span className="canvas-process-pointer" style={{ left: pointerX }} />
      <div ref={onSlot} className="canvas-process-content" />
      <p className="canvas-process-waiting">
        {isLate ? '还没有读到，原因写在右边一栏。' : '正在读取…'}
      </p>
    </section>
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
  process: ProcessFrame,
};
