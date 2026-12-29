/** 几个画面怎么排最大：试每一种列数，选画面最宽的。画面下面的字和按钮也要占地方。 */
export function fitTiles({
  width,
  height,
  count,
  ratio,
  gap,
  below,
}: {
  width: number;
  height: number;
  count: number;
  /** 画面的宽除以高。 */
  ratio: number;
  gap: number;
  /** 每个画面下面的字和按钮有多高。 */
  below: number;
}): { columns: number; width: number } {
  let best = { columns: 1, width: 0 };
  for (let columns = 1; columns <= Math.max(1, count); columns += 1) {
    const rows = Math.ceil(count / columns);
    const byWidth = (width - gap * (columns - 1)) / columns;
    const byHeight = ((height - gap * (rows - 1)) / rows - below) * ratio;
    const size = Math.floor(Math.min(byWidth, byHeight));
    // 一样大时少分几列，下面的字宽一些。
    if (size > best.width) best = { columns, width: size };
  }
  return best;
}

/** 怎么看候选：并排、只看一个、两个叠在一起。 */
export const VIEWS = ['side', 'single', 'overlay'] as const;
export type View = (typeof VIEWS)[number];
/** 同时放几个。再多画面太小，也放不流畅；其余的在上面一排里换进来。 */
export const CAPACITY: Record<View, number> = { side: 3, single: 1, overlay: 2 };

export type Stage = Record<View, readonly string[]>;

interface Choice {
  id: string;
  expired: boolean;
}

/** 刚打开时放哪几个：先放选用的，再放新的、没有过期的。choices 是先生成的在前。 */
export function firstStage(choices: readonly Choice[], selectedId: string | null): Stage {
  const newest = [...choices].reverse();
  const ranked = [
    ...newest.filter(({ id }) => id === selectedId),
    ...newest.filter(({ id, expired }) => id !== selectedId && !expired),
    ...newest.filter(({ id, expired }) => id !== selectedId && expired),
  ].map(({ id }) => id);
  return {
    side: ranked.slice(0, CAPACITY.side),
    single: ranked.slice(0, CAPACITY.single),
    overlay: ranked.slice(0, CAPACITY.overlay),
  };
}

/** 又生成好了几个：有空位就放上去，没有就只在上面一排里，不换掉正在看的。 */
export function withNew(
  stage: Stage,
  ids: readonly string[],
  /** 之前就有的，包括主人拿下去的。不写就只看台上的。 */
  before: readonly string[] = VIEWS.flatMap((view) => stage[view]),
): Stage {
  const isNew = (id: string) => !before.includes(id);
  const add = (view: View) => {
    const kept = stage[view].filter((id) => ids.includes(id));
    return [...kept, ...ids.filter(isNew).slice(0, CAPACITY[view] - kept.length)];
  };
  return { side: add('side'), single: add('single'), overlay: add('overlay') };
}

/** 在上面一排里点了一个：没放上去的放上去，满了就换掉最早放的；并排时再点一下是拿下来。 */
export function toggled(stage: Stage, view: View, id: string): Stage {
  const now = stage[view];
  if (now.includes(id)) {
    if (view !== 'side' || now.length === 1) return stage;
    return { ...stage, side: now.filter((one) => one !== id) };
  }
  return { ...stage, [view]: [...now, id].slice(-CAPACITY[view]) };
}
