/**
 * 画布的排法：左边一列是剧本和定稿，右边一场一个框，镜头按先后排在里面，排不下就换行。
 * 位置全部由内容和画布的宽度算出，不保存（ADR 0012）。只计算，不依赖 React。
 */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface LayoutShot {
  id: string;
  segmentId: string;
  lookIds: string[];
}
export interface LayoutInput {
  scenes: { id: string; locationId: string; locationIds?: string[]; shots: LayoutShot[] }[];
  references: { kind: 'look' | 'location'; id: string }[];
  hasScript: boolean;
  landscape: boolean;
  /** 画布看得见的宽度，决定一行放几个镜头。 */
  paneWidth: number;
  /** 展开了制作过程的镜头，下面的行往下让。 */
  openedShotId?: string | null;
}

export interface PlacedShot {
  id: string;
  sceneId: string;
  box: Box;
}
export interface PlacedScene {
  id: string;
  box: Box;
  /** 左边的接口，每份用到的定稿一个。key 见 referenceKey。 */
  ports: { key: string; y: number }[];
}
/** 合成一段的镜头外面的虚线框。换行时有几个，label 写在第一个上。 */
export interface PlacedSegment {
  id: string;
  shotIds: string[];
  boxes: Box[];
}
export interface CanvasLayout {
  width: number;
  height: number;
  script: Box;
  references: { key: string; box: Box }[];
  scenes: PlacedScene[];
  /** 按整集的先后。 */
  shots: PlacedShot[];
  segments: PlacedSegment[];
  /** 展开的制作过程，在那个镜头所在的一行下面。pointerX 是指向镜头的小三角在里面的位置。 */
  process: { shotId: string; box: Box; pointerX: number } | null;
}

export const SCRIPT_KEY = 'script';
export const referenceKey = ({ kind, id }: { kind: string; id: string }) => `${kind}:${id}`;

const SIDE_WIDTH = 204;
const SCRIPT_HEIGHT = 124;
const REFERENCE_HEIGHT = 134;
const SIDE_GAP = 14;
/** 左边一列和场之间，留给连线。 */
const GUTTER = 62;
/** 标题栏，加上给“合成一段”的标签留的空。 */
const SCENE_HEADER = 58;
const SCENE_PADDING = 16;
const SCENE_GAP = 18;
const EMPTY_SCENE = 96;
const COLUMN_GAP = 16;
/** 要放得下“合成一段”的标签。 */
const ROW_GAP = 28;
const SEGMENT_MARGIN = 7;
/** 展开的制作过程，和它离上面镜头多远。 */
const PROCESS_HEIGHT = 244;
const PROCESS_GAP = 14;

/** 镜头卡片：画面按画幅，下面是一句动作和三个标记。 */
export const cardSize = (landscape: boolean) =>
  landscape ? { width: 212, picture: 120, height: 200 } : { width: 140, picture: 172, height: 252 };

/** 四周留的空。 */
export const PANE_MARGIN = 18;
/** 为了多放一个镜头，最多缩小到这么多，再小字就看不清了。 */
const SMALLEST_SCALE = 0.88;
/** 再少的话，场的标题栏放不下。 */
const FEWEST_COLUMNS = { portrait: 4, landscape: 3 };

function countColumns({ scenes, landscape, paneWidth }: LayoutInput): number {
  const { width } = cardSize(landscape);
  const inside = (paneWidth - 2 * PANE_MARGIN) / SMALLEST_SCALE;
  const room = inside - SIDE_WIDTH - GUTTER - 2 * SCENE_PADDING + COLUMN_GAP;
  const fitting = Math.floor(room / (width + COLUMN_GAP));
  const longest = Math.max(0, ...scenes.map(({ shots }) => shots.length));
  const fewest = FEWEST_COLUMNS[landscape ? 'landscape' : 'portrait'];
  return Math.max(fewest, Math.min(fitting, longest));
}

export function layoutCanvas(input: LayoutInput): CanvasLayout {
  const card = cardSize(input.landscape);
  const columns = countColumns(input);
  const sceneX = SIDE_WIDTH + GUTTER;
  const sceneWidth = 2 * SCENE_PADDING + columns * card.width + (columns - 1) * COLUMN_GAP;

  const script = { x: 0, y: 0, width: SIDE_WIDTH, height: SCRIPT_HEIGHT };
  const references = input.references.map((reference, index) => ({
    key: referenceKey(reference),
    box: {
      x: 0,
      y: SCRIPT_HEIGHT + SIDE_GAP + index * (REFERENCE_HEIGHT + SIDE_GAP),
      width: SIDE_WIDTH,
      height: REFERENCE_HEIGHT,
    },
  }));

  const scenes: PlacedScene[] = [];
  const shots: PlacedShot[] = [];
  let process: CanvasLayout['process'] = null;
  let y = 0;
  for (const scene of input.scenes) {
    const rows = Math.ceil(scene.shots.length / columns);
    const opened = scene.shots.findIndex(({ id }) => id === input.openedShotId);
    const openedRow = opened === -1 ? null : Math.floor(opened / columns);
    const extra = openedRow === null ? 0 : PROCESS_GAP + PROCESS_HEIGHT;
    const inside = rows > 0 ? rows * card.height + (rows - 1) * ROW_GAP + extra : EMPTY_SCENE;
    const box = {
      x: sceneX,
      y,
      width: sceneWidth,
      height: SCENE_HEADER + inside + SCENE_PADDING,
    };
    const left = sceneX + SCENE_PADDING;
    for (const [index, shot] of scene.shots.entries()) {
      const row = Math.floor(index / columns);
      const isBelow = openedRow !== null && row > openedRow;
      const place = {
        x: left + (index % columns) * (card.width + COLUMN_GAP),
        y: y + SCENE_HEADER + row * (card.height + ROW_GAP) + (isBelow ? extra : 0),
        width: card.width,
        height: card.height,
      };
      shots.push({ id: shot.id, sceneId: scene.id, box: place });
      if (index !== opened) continue;
      process = {
        shotId: shot.id,
        box: {
          x: left,
          y: place.y + card.height + PROCESS_GAP,
          width: sceneWidth - 2 * SCENE_PADDING,
          height: PROCESS_HEIGHT,
        },
        pointerX: place.x + card.width / 2 - left,
      };
    }
    scenes.push({ id: scene.id, box, ports: placePorts(input, scene, box) });
    y += box.height + SCENE_GAP;
  }

  const sideHeight = (references.at(-1)?.box.y ?? 0) + REFERENCE_HEIGHT;
  return {
    width: sceneX + sceneWidth,
    height: Math.max(y - SCENE_GAP, input.references.length > 0 ? sideHeight : SCRIPT_HEIGHT),
    script,
    references,
    scenes,
    shots,
    segments: placeSegments(input, shots),
    process,
  };
}

const PORT_START = 60;
const PORT_GAP = 24;

/** 和左边一列的先后相同，连线才少交叉。 */
function placePorts(
  { references, hasScript }: LayoutInput,
  { locationId, locationIds = [locationId], shots }: LayoutInput['scenes'][number],
  box: Box,
): PlacedScene['ports'] {
  const looks = new Set(shots.flatMap(({ lookIds }) => lookIds));
  const used = references.filter(({ kind, id }) =>
    kind === 'look' ? looks.has(id) : locationIds.includes(id),
  );
  const keys = [...(hasScript ? [SCRIPT_KEY] : []), ...used.map(referenceKey)];
  const room = box.height - PORT_START - 24;
  const gap = Math.min(PORT_GAP, room / Math.max(1, keys.length - 1));
  return keys.map((key, index) => ({ key, y: box.y + PORT_START + index * gap }));
}

function placeSegments({ scenes }: LayoutInput, placed: readonly PlacedShot[]): PlacedSegment[] {
  const boxOf = new Map(placed.map(({ id, box }) => [id, box]));
  const members = Map.groupBy(
    scenes.flatMap(({ shots }) => shots),
    ({ segmentId }) => segmentId,
  );
  return [...members].flatMap(([id, shots]) => {
    if (shots.length < 2) return [];
    const boxes = shots.flatMap((shot) => boxOf.get(shot.id) ?? []);
    const rows = [...Map.groupBy(boxes, (box) => box.y).values()];
    return [{ id, shotIds: shots.map((shot) => shot.id), boxes: rows.map(around) }];
  });
}

/** 同一行里几张卡片外面的框。 */
function around(boxes: Box[]): Box {
  const left = Math.min(...boxes.map(({ x }) => x)) - SEGMENT_MARGIN;
  const right = Math.max(...boxes.map(({ x, width }) => x + width)) + SEGMENT_MARGIN;
  const { y, height } = boxes[0] as Box;
  return {
    x: left,
    y: y - SEGMENT_MARGIN,
    width: right - left,
    height: height + 2 * SEGMENT_MARGIN,
  };
}

const centerOf = ({ x, y, width, height }: Box) => ({ x: x + width / 2, y: y + height / 2 });

/** 按方向键走到哪个镜头。左右按先后走，可以走到别的场；上下走到邻近一行里最近的一个。 */
export function shotToward(
  shots: readonly PlacedShot[],
  from: string,
  key: string,
): string | undefined {
  const index = shots.findIndex(({ id }) => id === from);
  const current = shots[index];
  if (!current) return undefined;
  if (key === 'ArrowLeft') return shots[index - 1]?.id;
  if (key === 'ArrowRight') return shots[index + 1]?.id;
  if (key === 'Home') return shots[0]?.id;
  if (key === 'End') return shots.at(-1)?.id;
  const isUp = key === 'ArrowUp';
  if (!isUp && key !== 'ArrowDown') return undefined;
  const beyond = shots.filter(({ box }) => (isUp ? box.y < current.box.y : box.y > current.box.y));
  const edge = isUp
    ? Math.max(...beyond.map(({ box }) => box.y))
    : Math.min(...beyond.map(({ box }) => box.y));
  const row = beyond.filter(({ box }) => box.y === edge);
  return nearest(row, centerOf(current.box))?.id;
}

function nearest(shots: readonly PlacedShot[], { x, y }: { x: number; y: number }) {
  const distance = ({ box }: PlacedShot) => {
    const center = centerOf(box);
    return Math.hypot(center.x - x, center.y - y);
  };
  return shots.reduce<PlacedShot | undefined>(
    (best, one) => (best && distance(best) <= distance(one) ? best : one),
    undefined,
  );
}

/**
 * 拖着的镜头现在落在这一场的第几个位置，从 0 开始。corner 是卡片左上角。先看离哪一行最近，再看行里
 * 离谁最近，所以拖到最后一行后面的空处，就是排在最后。
 */
export function dropIndex(
  siblings: readonly PlacedShot[],
  corner: { x: number; y: number },
): number {
  const distance = (box: Box) => [Math.abs(box.y - corner.y), Math.abs(box.x - corner.x)] as const;
  let best = 0;
  for (const [index, { box }] of siblings.entries()) {
    const [dy, dx] = distance(box);
    const [bestY, bestX] = distance((siblings[best] as PlacedShot).box);
    if (dy < bestY || (dy === bestY && dx < bestX)) best = index;
  }
  return best;
}
