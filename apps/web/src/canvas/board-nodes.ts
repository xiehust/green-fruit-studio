import type {
  CanvasReference,
  EpisodeCanvas,
  EpisodeProgress,
  Scene,
  ShotProgress,
  ShotSummary,
  TimelineState,
} from '@green-fruit/shared';
import type { Node } from '@xyflow/react';
import { useRef } from 'react';
import { attentionPath } from '../links.ts';
import { lookOfStage } from '../stage/scenes.ts';
import { lookOfShot } from '../stages.ts';
import type { Tone } from '../ui/Badge.tsx';
import { type CanvasLayout, referenceKey } from './layout.ts';
import { type FillPrice, type FillQuotes, priceOf } from './prices.ts';
import { countStates, findSelection, shotsUsing, type Target, usedBy } from './state.ts';

/** 选中了别的东西时，用不到的淡掉，用到的亮起来。 */
export type Emphasis = 'lit' | 'dim' | undefined;

export type ScriptNode = Node<
  {
    workId: string;
    script: EpisodeCanvas['script'];
    scenes: number;
    shots: number;
    totalMs: number;
  },
  'script'
>;
export type ReferenceNode = Node<
  {
    reference: CanvasReference;
    color: string;
    uses: number;
    selected: boolean;
    emphasis: Emphasis;
  },
  'reference'
>;
export type SceneNode = Node<
  {
    scene: Omit<Scene, 'shots'>;
    number: number;
    shots: number;
    totalMs: number;
    counts: Record<TimelineState, number>;
    episodeId: string;
    /** 舞台做到哪里了。还没有读到、没有镜头的为 null。 */
    stage: ReturnType<typeof lookOfStage> | null;
    /** 补齐这一场要多少钱。还没有算出来时为 null。 */
    fill: FillPrice | null;
  },
  'scene'
>;
export type ShotNode = Node<
  {
    shot: ShotSummary;
    /** 和它合成一段的别的镜头的编号。 */
    together: number[];
    progress: ShotProgress | undefined;
    selected: boolean;
    emphasis: Emphasis;
    /** 用 Tab 键走到镜头时停在哪一个。整个画布只有一个，其余用方向键走。 */
    tabbable: boolean;
    landscape: boolean;
    /** 整集预演正在放它。 */
    playing: boolean;
    /** 有任务等人处理时，去哪里处理。 */
    attend: string | null;
    /** 这一段正在用的白模，没有时为 null。标记只放在一段的第一个镜头上，免得一样的写好几遍。 */
    previz: { mismatch: string; isFirst: boolean } | null;
  },
  'shot'
>;
/** 展开的制作过程。内容由右边一栏放进来，这里只留位置。 */
export type ProcessNode = Node<{ shotId: string; pointerX: number }, 'process'>;
export type SegmentNode = Node<{ label: string | null }, 'segment'>;
export type BoardNode =
  ScriptNode | ReferenceNode | SceneNode | ShotNode | SegmentNode | ProcessNode;

/** 剧本、造型和地点各用一种颜色，连线和图标一样。造型依次轮着用。 */
const LOOK_MARKS = [4, 3, 5, 9, 7, 8, 13, 10, 14, 11];
export const SCRIPT_COLOR = 'var(--mark-1)';
export function colorsOf({ references }: EpisodeCanvas): Map<string, string> {
  const looks = references.filter(({ kind }) => kind === 'look');
  return new Map(
    references.map((reference) => {
      const mark = LOOK_MARKS[looks.indexOf(reference) % LOOK_MARKS.length];
      return [referenceKey(reference), `var(--mark-${reference.kind === 'look' ? mark : 6})`];
    }),
  );
}

const stageOf = ({ scenes }: EpisodeProgress, sceneId: string) => {
  const own = scenes.find((one) => one.sceneId === sceneId);
  return own && own.shotIds.length > 0 ? lookOfStage(own) : null;
};

export function buildNodes({
  canvas,
  progress,
  layout,
  target,
  drag,
  playingShotId,
  quotes,
  isLocked,
}: {
  canvas: EpisodeCanvas;
  progress: EpisodeProgress;
  layout: CanvasLayout;
  target: Target;
  drag: { shotId: string; position: { x: number; y: number } } | null;
  playingShotId: string | null;
  quotes: FillQuotes;
  /** 作品归档了，不能挪。 */
  isLocked: boolean;
}): BoardNode[] {
  const { episode, references, script } = canvas;
  const { scenes } = episode;
  const landscape = canvas.aspectRatio === '16:9';
  const colors = colorsOf(canvas);
  const progressOf = new Map(progress.shots.map((shot) => [shot.shotId, shot]));
  const selection = findSelection(canvas, target);
  const allShots = scenes.flatMap(({ shots }) => shots);
  const mismatchOf = new Map(canvas.previzes.map((one) => [one.segmentId, one.mismatch]));
  const lit =
    selection?.kind === 'reference'
      ? new Set(shotsUsing(canvas, selection.reference).map(({ id }) => id))
      : null;
  const used = selection?.kind === 'shot' ? new Set(usedBy(selection.shot, selection.scene)) : null;
  const stop = selection?.kind === 'shot' ? selection.shot.id : allShots[0]?.id;
  const place = ({ x, y, width, height }: CanvasLayout['script']) => ({
    position: { x, y },
    width,
    height,
    draggable: false,
  });
  const emphasize = (set: Set<string> | null, key: string): Emphasis =>
    set ? (set.has(key) ? 'lit' : 'dim') : undefined;

  const nodes: BoardNode[] = [
    {
      ...place(layout.script),
      id: 'script',
      type: 'script',
      className: 'node-side',
      data: {
        workId: episode.work.id,
        script,
        scenes: scenes.length,
        shots: allShots.length,
        totalMs: totalOf(allShots),
      },
    },
  ];
  for (const { key, box } of layout.references) {
    const reference = references.find((one) => referenceKey(one) === key);
    if (!reference) continue;
    nodes.push({
      ...place(box),
      id: key,
      type: 'reference',
      className: 'node-side',
      data: {
        reference,
        color: colors.get(key) ?? SCRIPT_COLOR,
        uses: shotsUsing(canvas, reference).length,
        selected: selection?.kind === 'reference' && selection.reference === reference,
        emphasis: emphasize(used, key),
      },
    });
  }
  for (const [index, { shots, ...scene }] of scenes.entries()) {
    const placed = layout.scenes[index];
    if (!placed) continue;
    nodes.push({
      ...place(placed.box),
      id: `scene:${scene.id}`,
      type: 'scene',
      className: 'node-scene',
      zIndex: 0,
      data: {
        scene,
        number: index + 1,
        shots: shots.length,
        totalMs: totalOf(shots),
        counts: countStates(shots.flatMap(({ id }) => progressOf.get(id) ?? [])),
        episodeId: episode.id,
        stage: stageOf(progress, scene.id),
        fill: priceOf(quotes.own[scene.id] ?? quotes.scenes, scene.id),
      },
    });
    for (const segment of layout.segments) {
      if (!shots.some(({ id }) => id === segment.shotIds[0])) continue;
      const own = shots.filter(({ id }) => segment.shotIds.includes(id));
      for (const [row, box] of segment.boxes.entries()) {
        nodes.push({
          ...place(box),
          id: `segment:${segment.id}:${row}`,
          type: 'segment',
          className: 'node-segment',
          // 标签压在卡片上面。它不接收鼠标，不挡点击。
          zIndex: 3,
          data: {
            label: row === 0 ? `合成一段生成 · ${totalOf(own) / 1000} 秒` : null,
          },
        });
      }
    }
    for (const shot of shots) {
      const box = layout.shots.find(({ id }) => id === shot.id)?.box;
      if (!box) continue;
      const own = progressOf.get(shot.id);
      const isDragged = drag?.shotId === shot.id;
      const tone: Tone | undefined = own && lookOfShot(own).tone;
      const mismatch = mismatchOf.get(shot.segmentId);
      const isSelected = selection?.kind === 'shot' && selection.shot === shot;
      nodes.push({
        ...place(box),
        ...(isDragged ? { position: drag.position } : {}),
        id: `shot:${shot.id}`,
        type: 'shot',
        className: `node-shot ${tone ?? ''} ${isSelected ? 'selected' : ''}`,
        // 只有一个镜头时没有地方可挪。
        draggable: shots.length > 1 && !isLocked,
        extent: [
          [placed.box.x, placed.box.y],
          [placed.box.x + placed.box.width, placed.box.y + placed.box.height],
        ],
        zIndex: isDragged ? 4 : 2,
        data: {
          shot,
          together: shots.flatMap(({ id, segmentId, number }) =>
            segmentId === shot.segmentId && id !== shot.id ? number : [],
          ),
          progress: own,
          selected: isSelected,
          emphasis: emphasize(lit, shot.id),
          tabbable: shot.id === stop,
          landscape,
          playing: shot.id === playingShotId,
          attend: (own && attentionPath(episode.work.id, own, episode.id)) ?? null,
          previz:
            mismatch === undefined
              ? null
              : {
                  mismatch,
                  isFirst: shots.find(({ segmentId }) => segmentId === shot.segmentId) === shot,
                },
        },
      });
      // 紧跟在镜头后面，按 Tab 就能从镜头走进来。
      if (layout.process?.shotId !== shot.id) continue;
      const { box: around, pointerX } = layout.process;
      nodes.push({
        ...place(around),
        id: 'process',
        type: 'process',
        className: 'node-process',
        zIndex: 1,
        data: { shotId: shot.id, pointerX },
      });
    }
  }
  return nodes;
}

const totalOf = (shots: readonly { durationMs: number }[]) =>
  shots.reduce((sum, shot) => sum + shot.durationMs, 0);

/**
 * 没有变的节点沿用上一次的那个对象，React Flow 就不会重画它。生成途中每两秒刷新一次进度，
 * 六十个镜头里通常只有一两个变了。
 */
export function useStableNodes(nodes: BoardNode[]): BoardNode[] {
  const before = useRef(new Map<string, { text: string; node: BoardNode }>());
  const next = new Map<string, { text: string; node: BoardNode }>();
  for (const node of nodes) {
    const text = JSON.stringify(node);
    const old = before.current.get(node.id);
    next.set(node.id, old?.text === text ? old : { text, node });
  }
  before.current = next;
  return [...next.values()].map(({ node }) => node);
}
