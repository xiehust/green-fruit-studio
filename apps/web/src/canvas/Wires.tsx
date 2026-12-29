import type { EpisodeCanvas } from '@green-fruit/shared';
import { ViewportPortal } from '@xyflow/react';
import { memo } from 'react';
import { colorsOf, SCRIPT_COLOR } from './board-nodes.ts';
import { type CanvasLayout, type PlacedShot, referenceKey, SCRIPT_KEY } from './layout.ts';
import { findSelection, type Target, usedBy } from './state.ts';

/**
 * 从剧本和定稿连到用到它的场。只突出选中的那一个镜头或定稿的线，其余淡掉。
 * 线只画在左边一列和场之间，位置由排法算出，所以直接画，不用 React Flow 的接口和连线。
 */
export const Wires = memo(function Wires({
  layout,
  canvas,
  target,
}: {
  layout: CanvasLayout;
  canvas: EpisodeCanvas;
  target: Target;
}) {
  const colors = colorsOf(canvas).set(SCRIPT_KEY, SCRIPT_COLOR);
  const selection = findSelection(canvas, target);
  const isLit = (sceneId: string, key: string) => {
    if (selection?.kind === 'reference') return key === referenceKey(selection.reference);
    if (!selection || selection.scene.id !== sceneId) return false;
    return usedBy(selection.shot, selection.scene).includes(key);
  };
  const startOf = new Map(
    [{ key: SCRIPT_KEY, box: layout.script }, ...layout.references].map(({ key, box }) => [
      key,
      { x: box.x + box.width, y: box.y + box.height / 2 },
    ]),
  );
  const wires = layout.scenes.flatMap(({ id, box, ports }) =>
    ports.flatMap(({ key, y }) => {
      const from = startOf.get(key);
      const lit = isLit(id, key);
      return from
        ? [{ id: `${id} ${key}`, key, from, to: { x: box.x, y }, lit, color: colors.get(key) }]
        : [];
    }),
  );
  // 亮着的画在最上面。
  wires.sort((a, b) => Number(a.lit) - Number(b.lit));
  const used = new Set(wires.map(({ key }) => key));
  return (
    <ViewportPortal>
      <svg
        className={`canvas-wires ${selection ? 'focused' : ''}`}
        width={layout.width}
        height={layout.height}
        aria-hidden="true"
      >
        {wires.map(({ id, from, to, lit, color }) => {
          const bend = Math.max(34, (to.x - from.x) / 2);
          return (
            <path
              key={id}
              className={lit ? 'lit' : undefined}
              style={{ stroke: color }}
              d={`M${from.x},${from.y} C${from.x + bend},${from.y} ${to.x - bend},${to.y} ${to.x},${to.y}`}
            />
          );
        })}
        {[...startOf]
          .filter(([key]) => used.has(key))
          .map(([key, { x, y }]) => (
            <circle key={key} cx={x} cy={y} r={5} style={{ stroke: colors.get(key) }} />
          ))}
        {wires.map(({ id, to, lit, color }) => (
          <circle
            key={id}
            className={lit ? 'lit' : undefined}
            cx={to.x}
            cy={to.y}
            r={5}
            style={{ stroke: color }}
          />
        ))}
      </svg>
    </ViewportPortal>
  );
});

/** 拖动镜头时，放手会排到哪里。 */
export function DropMark({
  siblings,
  drag: { shotId, to },
}: {
  siblings: readonly PlacedShot[];
  drag: { shotId: string; to: number };
}) {
  const from = siblings.findIndex(({ id }) => id === shotId);
  const box = siblings[to]?.box;
  if (!box || from === to) return null;
  const left = to > from ? box.x + box.width + 6 : box.x - 9;
  return (
    <ViewportPortal>
      <div className="canvas-drop" style={{ left, top: box.y, height: box.height }} />
    </ViewportPortal>
  );
}
