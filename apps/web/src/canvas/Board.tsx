import type { EpisodeCanvas, EpisodeProgress } from '@green-fruit/shared';
import {
  Background,
  MiniMap,
  type OnNodeDrag,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import { Zap } from 'lucide-react';
import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../ui/Button.tsx';
import { useLocked } from '../ui/locked.ts';
import { type BoardNode, buildNodes, useStableNodes } from './board-nodes.ts';
import {
  type Box,
  type CanvasLayout,
  dropIndex,
  layoutCanvas,
  PANE_MARGIN,
  shotToward,
} from './layout.ts';
import { stepOver } from './moving.ts';
import { BoardContext, NODE_TYPES } from './nodes.tsx';
import { type FillQuotes, priceOf } from './prices.ts';
import { secondStepOf } from './second-step.ts';
import type { Target } from './state.ts';
import { Toolbar } from './Toolbar.tsx';
import { usePaneSize } from './usePaneSize.ts';
import { DropMark, Wires } from './Wires.tsx';

interface Props {
  canvas: EpisodeCanvas;
  progress: EpisodeProgress;
  target: Target;
  /** 选中的镜头展开了制作过程。 */
  isExpanded: boolean;
  playingShotId: string | null;
  quotes: FillQuotes;
  onSelect: (target: Target, expand?: boolean) => void;
  /** 打开一个镜头的页面。 */
  onOpen: (shotId: string) => void;
  /** 把镜头移到这一场的第几个位置，从 0 开始。 */
  onMove: (shotId: string, to: number) => Promise<void>;
  /** 打开报价框：一场的编号，或者 episode。 */
  onFill: (scope: string) => void;
  /** 放制作过程的位置，展开时才有。 */
  onSlot: (slot: HTMLElement | null) => void;
  /** 要去右边处理任务。 */
  onAttend: () => void;
}

/** 画布本身：节点、连线、小地图和缩放。知道自己有多宽之后才排。 */
export function Board(props: Props) {
  const pane = useRef<HTMLDivElement>(null);
  const size = usePaneSize(pane);
  return (
    <div ref={pane} className="canvas-pane">
      {size && (
        <ReactFlowProvider>
          <Flow {...props} pane={{ width: size.width, height: size.height - DOCK }} />
        </ReactFlowProvider>
      )}
    </div>
  );
}

/** 画布下面放按钮的一条有多高，和 canvas.css 里的一致。 */
const DOCK = 54;
const ZOOM = { min: 0.15, max: 1.5 };
/** 四周最多能移出去这么多，不会移到什么都看不见的地方。 */
const OUTSIDE = 320;

interface Drag {
  shotId: string;
  position: { x: number; y: number };
  /** 现在放手的话，排在这一场的第几个。 */
  to: number;
}

function Flow({
  canvas,
  progress,
  target,
  isExpanded,
  playingShotId,
  quotes,
  onSelect,
  onOpen,
  onMove,
  onFill,
  onSlot,
  onAttend,
  pane,
}: Props & { pane: { width: number; height: number } }) {
  // MV 的先后由歌里的切点定，在“照歌切”里改。
  const isLocked = useLocked(false) || canvas.episode.work.kind === 'mv';
  const flow = useReactFlow();
  const landscape = canvas.aspectRatio === '16:9';
  const selectedShot = target?.kind === 'shot' ? target.id : null;
  const openedShotId = isExpanded ? selectedShot : null;
  const layout = useMemo(
    () =>
      layoutCanvas({
        scenes: canvas.episode.scenes,
        references: canvas.references,
        hasScript: canvas.script !== null,
        landscape,
        paneWidth: pane.width,
        openedShotId,
      }),
    [canvas, landscape, pane.width, openedShotId],
  );
  const [drag, setDrag] = useState<Drag | null>(null);
  const nodes = useStableNodes(
    useMemo(
      () => buildNodes({ canvas, progress, layout, target, drag, playingShotId, quotes, isLocked }),
      [canvas, progress, layout, target, drag, playingShotId, quotes, isLocked],
    ),
  );
  const boxOf = (shotId: string) => layout.shots.find(({ id }) => id === shotId)?.box;
  /** 选中的镜头，展开着的话连同下面的制作过程。画布矮得放不下两样时，只要制作过程：要点的都在那里。 */
  const openedBox = (zoom = 1): Box | undefined => {
    const box = selectedShot ? boxOf(selectedShot) : undefined;
    const process = layout.process?.box;
    if (!box || !process) return box;
    const both = { ...box, height: process.y + process.height - box.y };
    return both.height * zoom > pane.height - FOOT - 2 * EDGE ? process : both;
  };

  // 打开时按宽度放好，从上面开始；地址里写着镜头的，直接停在那个镜头。
  const [initial] = useState(() => startAt(layout, pane, openedBox()));

  /** 不在看得见的地方时才移过去，刚好露出来就停。上面一行收起来时，下面的不跟着跳。 */
  const reveal = (box: Box, shiftY: number) => {
    const { x, y, zoom } = flow.getViewport();
    const left = box.x * zoom + x;
    // 排法变了之后，先让选中的镜头留在屏幕上原来的地方。
    const top = (box.y - shiftY) * zoom + y;
    const nudge = (start: number, length: number, room: number) =>
      start < EDGE || length > room - 2 * EDGE
        ? EDGE - start
        : Math.min(0, room - EDGE - start - length);
    const dx =
      left < 0 || left + box.width * zoom > pane.width
        ? nudge(left, box.width * zoom, pane.width)
        : 0;
    const dy =
      top < 0 || top + box.height * zoom > pane.height - FOOT
        ? nudge(top, box.height * zoom, pane.height - FOOT)
        : 0;
    const next = { x, y: y - shiftY * zoom, zoom };
    if (shiftY !== 0) void flow.setViewport(next);
    if (dx === 0 && dy === 0) return;
    const go = () => void flow.setViewport({ x: next.x + dx, y: next.y + dy, zoom }, moving());
    if (!isClicked.current) return go();
    isClicked.current = false;
    waiting.current = setTimeout(() => {
      waiting.current = undefined;
      go();
    }, DOUBLE_CLICK_MS);
  };
  /** 刚用鼠标点了镜头。可能是双击的第一下，马上移走的话，第二下就点到别处去了。 */
  const isClicked = useRef(false);
  /** 等着移过去的。没有时为 undefined。 */
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(waiting.current), []);
  const center = (box: Box, zoom: number) =>
    void flow.setCenter(box.x + box.width / 2, box.y + box.height / 2, { zoom, ...moving() });
  const fit = () => {
    const { width, height } = layout;
    const zoom = Math.min(
      1,
      (pane.width - 2 * PANE_MARGIN) / width,
      (pane.height - 2 * PANE_MARGIN) / height,
    );
    center({ x: 0, y: 0, width, height }, Math.max(zoom, ZOOM.min));
  };

  const board = useRef<HTMLDivElement>(null);
  const before = useRef(layout);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在换了镜头、展开和收起时移过去，平移和刷新时不动
  useLayoutEffect(() => {
    const old = before.current.shots.find(({ id }) => id === selectedShot)?.box;
    before.current = layout;
    const now = selectedShot ? boxOf(selectedShot) : undefined;
    const box = openedBox(flow.getZoom());
    clearTimeout(waiting.current);
    waiting.current = undefined;
    if (now && box) reveal(box, old ? now.y - old.y : 0);
  }, [selectedShot, openedShotId]);

  // 打开下面的抽屉、窗口变矮时，正看着的会落到外面去，要点的按钮就没有了。原来就没在看它的，不替人移。
  const paneBefore = useRef(pane);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在画布的大小变了时
  useLayoutEffect(() => {
    const { width, height } = paneBefore.current;
    paneBefore.current = pane;
    const { x, y, zoom } = flow.getViewport();
    const box = openedBox(zoom);
    if (!box || (width === pane.width && height === pane.height)) return;
    const [left, top] = [box.x * zoom + x, box.y * zoom + y];
    const wasSeen =
      left < width && left + box.width * zoom > 0 && top < height && top + box.height * zoom > 0;
    if (!wasSeen && waiting.current === undefined) return;
    clearTimeout(waiting.current);
    waiting.current = undefined;
    isClicked.current = false;
    reveal(box, 0);
  }, [pane.width, pane.height]);

  const scene = (shotId: string) => {
    const sceneId = layout.shots.find(({ id }) => id === shotId)?.sceneId;
    return layout.shots.filter((one) => one.sceneId === sceneId);
  };
  const isGivenUp = useRef(false);
  const onNodeDrag: OnNodeDrag<BoardNode> = (_, node) => {
    if (node.type !== 'shot' || isGivenUp.current) return;
    const { id } = node.data.shot;
    setDrag({ shotId: id, position: node.position, to: dropIndex(scene(id), node.position) });
  };
  const onNodeDragStop: OnNodeDrag<BoardNode> = () => {
    if (drag) void onMove(drag.shotId, drag.to);
    setDrag(null);
    isGivenUp.current = false;
  };
  // 拖到一半按 Esc 就算了：卡片马上回到原处，松手时什么都不问。
  const isDragging = drag !== null;
  useEffect(() => {
    if (!isDragging) return;
    const giveUp = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      isGivenUp.current = true;
      setDrag(null);
    };
    window.addEventListener('keydown', giveUp, { capture: true });
    return () => window.removeEventListener('keydown', giveUp, { capture: true });
  }, [isDragging]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey) return;
    isClicked.current = false;
    if (event.key === '+' || event.key === '=') void flow.zoomIn();
    else if (event.key === '-') void flow.zoomOut();
    else if (event.key === '0') fit();
    else if (event.key === 'Escape' && target) onSelect(isExpanded ? target : null);
    else if (!onShotKey(event)) return;
    event.preventDefault();
  }

  /** 焦点在镜头上时的方向键。返回有没有用到。 */
  function onShotKey({ target: element, key, altKey }: KeyboardEvent): boolean {
    const shotId = (element as HTMLElement).dataset.shot;
    if (!shotId) return false;
    if (altKey) {
      const step = ({ ArrowLeft: -1, ArrowRight: 1 } as const)[key as 'ArrowLeft' | 'ArrowRight'];
      if (!step) return false;
      const own = canvas.episode.scenes.find(({ shots }) => shots.some(({ id }) => id === shotId));
      if (own) void onMove(shotId, stepOver(own.shots, shotId, step));
      return true;
    }
    if (key === 'Enter') {
      // 第一下展开制作过程，再按一下去分镜页。
      if (openedShotId === shotId) onOpen(shotId);
      else onSelect({ kind: 'shot', id: shotId }, true);
      return true;
    }
    const next = shotToward(layout.shots, shotId, key);
    if (!next) return key.startsWith('Arrow');
    // 焦点马上过去，按住方向键连着走时才不会漏。
    focusShot(board.current, next);
    if (next !== selectedShot) onSelect({ kind: 'shot', id: next });
    return true;
  }

  // 用 Tab 走到看不见的定稿时，画布移过去。放在 ref 里，换了排法不用重画全部节点。
  const reach = useRef<(key: string) => void>(() => {});
  reach.current = (key) => {
    const box = layout.references.find((one) => one.key === key)?.box;
    isClicked.current = false;
    if (box) reveal(box, 0);
  };
  const actions = useMemo(
    () => ({
      onSelect,
      onExpand: (id: string, byMouse: boolean) => {
        isClicked.current = byMouse;
        onSelect({ kind: 'shot', id }, true);
      },
      onOpen,
      onFill,
      onSlot,
      onAttend,
      onReach: (key: string) => reach.current(key),
    }),
    [onSelect, onOpen, onFill, onSlot, onAttend],
  );
  const whole = priceOf(quotes.whole);
  /** 选中着镜头、或者右边收起时，“下一步”看不见，所以按钮上也写。 */
  const usual = canvas.episode.work.kind === 'mv' ? '补齐整支' : '补齐整集';
  const second = secondStepOf(progress.shots, quotes.whole, usual);
  const selectedBox = selectedShot ? boxOf(selectedShot) : undefined;
  const attending = progress.shots.flatMap(({ shotId, attentionJobId }) =>
    attentionJobId ? (boxOf(shotId) ?? []) : [],
  );
  return (
    <BoardContext value={actions}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 按键都来自里面的按钮，这里只是统一处理 */}
      <div ref={board} className="canvas-board" onKeyDown={onKeyDown}>
        <ReactFlow<BoardNode>
          nodes={nodes}
          nodeTypes={NODE_TYPES}
          defaultViewport={initial}
          minZoom={ZOOM.min}
          maxZoom={ZOOM.max}
          translateExtent={[
            [-OUTSIDE, -OUTSIDE],
            // 内容比画布小时，也要能停在左上角。
            [
              Math.max(layout.width + OUTSIDE, pane.width),
              Math.max(layout.height + OUTSIDE, pane.height),
            ],
          ]}
          // 节点由已有的内容排好，不能接线、不能随意摆放。
          nodesConnectable={false}
          elementsSelectable={false}
          nodesFocusable={false}
          disableKeyboardA11y
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={null}
          panActivationKeyCode={null}
          panOnScroll
          zoomOnDoubleClick={false}
          nodeDragThreshold={6}
          // 自己动手移了画布，就不用再替人移。
          onMoveStart={(event) => event && clearTimeout(waiting.current)}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onPaneClick={() => target && onSelect(null)}
          attributionPosition="bottom-left"
        >
          <Background gap={20} size={1.5} />
          <Wires layout={layout} canvas={canvas} target={target} />
          {drag && <DropMark siblings={scene(drag.shotId)} drag={drag} />}
          <Overall layout={layout} pane={pane} attending={attending} />
        </ReactFlow>
        <div className="canvas-dock">
          {whole && (whole.text || !whole.isRead || whole.expired > 0) && (
            <Button
              variant="primary"
              icon={Zap}
              className="canvas-fill"
              onClick={() => onFill('episode')}
            >
              {second ? second.text : usual}
              {whole.text && ` · ${whole.text}`}
            </Button>
          )}
          <Toolbar
            onFit={fit}
            onLocate={selectedBox && (() => center(selectedBox, Math.max(flow.getZoom(), 0.8)))}
          />
        </div>
      </div>
    </BoardContext>
  );
}

/** 第一下和第二下隔得比这短，算双击。 */
const DOUBLE_CLICK_MS = 350;

/** 移过去之后，离边上留这么多。 */
const EDGE = 16;
/** 下边留出来的，不算看得见。 */
const FOOT = 12;

/** 移过去的时候滑一下，看得出是往哪边走。系统里选了减少动态效果时直接到。 */
const moving = () => ({
  duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 200,
});

/** 一打开时的位置和大小：左右刚好放下，字不会太小。 */
function startAt(
  layout: { width: number },
  pane: { width: number; height: number },
  box: Box | undefined,
) {
  const zoom = Math.min(1, (pane.width - 2 * PANE_MARGIN) / layout.width);
  const x = Math.max(PANE_MARGIN, (pane.width - layout.width * zoom) / 2);
  const isBelow = box && (box.y + box.height) * zoom + PANE_MARGIN > pane.height;
  const y = isBelow ? pane.height / 2 - (box.y + box.height / 2) * zoom : PANE_MARGIN;
  return { x, y, zoom };
}

/** 画布会自己移过去，不能让浏览器滚动它。 */
const focusShot = (board: HTMLElement | null, shotId: string) =>
  board?.querySelector<HTMLElement>(`[data-shot="${shotId}"]`)?.focus({ preventScroll: true });

/** 小地图在右下角占着的地方，从画布的右边和下边量。 */
const MAP = { left: 184, right: 14, top: 132, bottom: 14 };
/** 一场的标题那一行，场的名字、几个待处理和补齐的按钮都在里面。 */
const TITLE_ROW = 48;

/**
 * 小地图。盖住展开的制作过程、等人处理的镜头，或者某一场的标题时先让开：那里有要点的按钮和要看的字。移开了就回来。
 * 画布移动时只重画这一小块。
 */
function Overall({
  layout,
  pane,
  attending,
}: {
  layout: CanvasLayout;
  pane: { width: number; height: number };
  /** 上面有“去处理”的镜头。 */
  attending: readonly Box[];
}) {
  const { x, y, zoom } = useViewport();
  /** 正按着它移动画布，不能从手底下消失。 */
  const [isHeld, setHeld] = useState(false);
  useEffect(() => {
    if (!isHeld) return;
    const release = () => setHeld(false);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, [isHeld]);
  const important = [
    ...(layout.process ? [layout.process.box] : []),
    ...layout.scenes.map(({ box }) => ({ ...box, height: TITLE_ROW })),
    ...attending,
  ];
  const isInWay = important.some((box) => {
    const left = box.x * zoom + x;
    const top = box.y * zoom + y;
    return (
      left + box.width * zoom > pane.width - MAP.left &&
      left < pane.width - MAP.right &&
      top + box.height * zoom > pane.height - MAP.top &&
      top < pane.height - MAP.bottom
    );
  });
  return (
    <div onPointerDownCapture={() => setHeld(true)}>
      <MiniMap<BoardNode>
        className={isInWay && !isHeld ? 'in-way' : ''}
        ariaLabel="小地图"
        pannable
        zoomable
        nodeClassName={(node) => node.className ?? ''}
        nodeBorderRadius={12}
        width={168}
        height={116}
      />
    </div>
  );
}
