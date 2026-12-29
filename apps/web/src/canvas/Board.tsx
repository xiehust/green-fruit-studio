import type { EpisodeCanvas, EpisodeProgress } from '@green-fruit/shared';
import {
  Background,
  MiniMap,
  type OnNodeDrag,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { type BoardNode, buildNodes, useStableNodes } from './board-nodes.ts';
import { type Box, dropIndex, layoutCanvas, PANE_MARGIN, shotToward } from './layout.ts';
import { BoardContext, NODE_TYPES } from './nodes.tsx';
import type { Target } from './state.ts';
import { Toolbar } from './Toolbar.tsx';
import { usePaneSize } from './usePaneSize.ts';
import { DropMark, Wires } from './Wires.tsx';

interface Props {
  canvas: EpisodeCanvas;
  progress: EpisodeProgress;
  target: Target;
  onSelect: (target: Target) => void;
  /** 打开一个镜头的页面。 */
  onOpen: (shotId: string) => void;
  /** 把镜头移到这一场的第几个位置，从 0 开始。 */
  onMove: (shotId: string, to: number) => Promise<void>;
}

/** 画布本身：节点、连线、小地图和缩放。知道自己有多宽之后才排。 */
export function Board(props: Props) {
  const pane = useRef<HTMLDivElement>(null);
  const size = usePaneSize(pane);
  return (
    <div ref={pane} className="canvas-pane">
      {size && (
        <ReactFlowProvider>
          <Flow {...props} pane={size} />
        </ReactFlowProvider>
      )}
    </div>
  );
}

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
  onSelect,
  onOpen,
  onMove,
  pane,
}: Props & { pane: { width: number; height: number } }) {
  const flow = useReactFlow();
  const landscape = canvas.aspectRatio === '16:9';
  const layout = useMemo(
    () =>
      layoutCanvas({
        scenes: canvas.episode.scenes,
        references: canvas.references,
        hasScript: canvas.script !== null,
        landscape,
        paneWidth: pane.width,
      }),
    [canvas, landscape, pane.width],
  );
  const [drag, setDrag] = useState<Drag | null>(null);
  const nodes = useStableNodes(
    useMemo(
      () => buildNodes({ canvas, progress, layout, target, drag }),
      [canvas, progress, layout, target, drag],
    ),
  );
  const selectedShot = target?.kind === 'shot' ? target.id : null;
  const boxOf = (shotId: string) => layout.shots.find(({ id }) => id === shotId)?.box;

  // 打开时按宽度放好，从上面开始；地址里写着镜头的，直接停在那个镜头。
  const [initial] = useState(() =>
    startAt(layout, pane, selectedShot ? boxOf(selectedShot) : undefined),
  );

  /** 不在看得见的地方时才移过去，不然点一下画布就跳。 */
  const reveal = (box: Box | undefined) => {
    if (!box) return;
    const { x, y, zoom } = flow.getViewport();
    const left = box.x * zoom + x;
    const top = box.y * zoom + y;
    const isVisible =
      left >= 0 &&
      top >= 0 &&
      left + box.width * zoom <= pane.width &&
      top + box.height * zoom <= pane.height;
    if (!isVisible) center(box, zoom);
  };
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在换了镜头时移过去，平移和刷新时不动
  useEffect(() => {
    if (selectedShot) reveal(boxOf(selectedShot));
  }, [selectedShot]);

  const scene = (shotId: string) => {
    const sceneId = layout.shots.find(({ id }) => id === shotId)?.sceneId;
    return layout.shots.filter((one) => one.sceneId === sceneId);
  };
  const onNodeDrag: OnNodeDrag<BoardNode> = (_, node) => {
    if (node.type !== 'shot') return;
    const { id } = node.data.shot;
    setDrag({ shotId: id, position: node.position, to: dropIndex(scene(id), node.position) });
  };
  const onNodeDragStop: OnNodeDrag<BoardNode> = () => {
    if (drag) void onMove(drag.shotId, drag.to);
    setDrag(null);
  };

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey) return;
    if (event.key === '+' || event.key === '=') void flow.zoomIn();
    else if (event.key === '-') void flow.zoomOut();
    else if (event.key === '0') fit();
    else if (event.key === 'Escape' && target) onSelect(null);
    else if (!onShotKey(event)) return;
    event.preventDefault();
  }

  /** 焦点在镜头上时的方向键。返回有没有用到。 */
  function onShotKey({ target: element, key, altKey }: KeyboardEvent): boolean {
    const shotId = (element as HTMLElement).dataset.shot;
    if (!shotId) return false;
    if (altKey) {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[key];
      if (!step) return false;
      void onMove(shotId, scene(shotId).findIndex(({ id }) => id === shotId) + step);
      return true;
    }
    if (key === 'Enter') {
      onOpen(shotId);
      return true;
    }
    const next = shotToward(layout.shots, shotId, key);
    if (!next) return key.startsWith('Arrow');
    // 焦点马上过去，按住方向键连着走时才不会漏。
    focusShot(board.current, next);
    if (next !== selectedShot) onSelect({ kind: 'shot', id: next });
    return true;
  }

  const actions = useMemo(() => ({ onSelect, onOpen }), [onSelect, onOpen]);
  const selectedBox = selectedShot ? boxOf(selectedShot) : undefined;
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
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onPaneClick={() => target && onSelect(null)}
          attributionPosition="bottom-left"
        >
          <Background gap={20} size={1.5} />
          <Wires layout={layout} canvas={canvas} target={target} />
          {drag && <DropMark siblings={scene(drag.shotId)} drag={drag} />}
          <MiniMap<BoardNode>
            ariaLabel="小地图"
            pannable
            zoomable
            nodeClassName={(node) => node.className ?? ''}
            nodeBorderRadius={12}
            width={168}
            height={116}
          />
          <Toolbar
            onFit={fit}
            onLocate={selectedBox && (() => center(selectedBox, Math.max(flow.getZoom(), 0.8)))}
          />
        </ReactFlow>
      </div>
    </BoardContext>
  );
}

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
