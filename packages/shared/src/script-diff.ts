import { afterColon, hasWord, labelBefore, readSource, type Span } from './script.ts';

/**
 * 比较新旧两份原文：先按段落对上，再按字比。只看文字，不管写的是什么。
 *
 * 比较的步数都有上限，因为接口服务只有一个线程。超过时少认出几处“改了字”，算成删掉和新加，不会漏。
 */
export interface ParagraphPair {
  /** 旧的第几段，从 1 开始。 */
  old: number;
  /** 新的第几段。 */
  next: number;
  /** 一样，最多只差空白。 */
  same: boolean;
  /** 和前后的先后变了。 */
  moved: boolean;
}

export interface ParagraphDiff {
  /** 对上的，按新的先后。 */
  pairs: ParagraphPair[];
  /** 旧的里有、新的里没有的。 */
  deleted: number[];
  added: number[];
}

/** 一次比较最多算这么多格。一集最多 8000 字，平常只用得到几千格。 */
const CELLS_MAX = 4_000_000;
/** 一样的字占多少，才算是同一段改过的。 */
const SIMILAR = 0.5;
/** 挪了地方又改了字的，要更像才算。 */
const SIMILAR_MOVED = 0.7;
/** 比这短的往往不止一处，例如“林晚：嗯。”。 */
const MOVED_MIN_LENGTH = 8;

export const withoutSpaces = (text: string) => text.replace(/\s+/g, '');

/**
 * former：旧的某一段（从 1 开始）更早的写法。镜头还照着它时，新剧本里又有一模一样的，就是这一段换回来了。
 * gone：以前删掉、但是还有镜头照着的段落。新剧本里又有时留着，不和别的段落对上。
 */
export function diffParagraphs(
  old: readonly string[],
  next: readonly string[],
  { former = new Map(), gone = [] }: { former?: ReadonlyMap<number, string>; gone?: string[] } = {},
): ParagraphDiff {
  const a = old.map(withoutSpaces);
  const b = next.map(withoutSpaces);
  const earlier = old.map((_, index) => withoutSpaces(former.get(index + 1) ?? ''));
  const isEqual: IsEqual = (x, y) => a[x] === b[y] || (earlier[x] !== '' && earlier[x] === b[y]);
  /** 旧的第几段对上新的第几段，从 0 开始。 */
  const matched = new Map<number, number>();
  const used = new Set<number>();
  const link = (i: number, j: number) => {
    matched.set(i, j);
    used.add(j);
  };
  for (const [i, j] of alignSame(a, b, isEqual)) link(i, j);
  const anchors = [...matched].sort(([x], [y]) => x - y);

  const moved = new Set<number>();
  const move = (matches: Iterable<Match>) => {
    for (const [x, y] of matches) {
      link(x, y);
      moved.add(x);
    }
  };
  move(findMoved(a, b, { matched, used, isEqual }));

  const returned = new Set(gone.map(withoutSpaces));
  const reserved = new Set(b.flatMap((text, index) => (returned.has(text) ? index : [])));

  // 两处一样的段落中间，先后对应着找改过字的。
  let [i, j] = [0, 0];
  for (const [toI, toJ] of [...anchors, [a.length, b.length] as const]) {
    const found = alignSimilar(
      old,
      next,
      { i, toI, j, toJ },
      (x, y) => !matched.has(x) && !used.has(y) && !reserved.has(y),
    );
    for (const [x, y] of found) link(x, y);
    [i, j] = [toI + 1, toJ + 1];
  }
  move(findMovedAndEdited(old, next, { matched, used: used.union(reserved) }));

  const pairs = [...matched]
    .map(([x, y]) => ({ old: x + 1, next: y + 1, same: a[x] === b[y], moved: moved.has(x) }))
    .sort((one, other) => one.next - other.next);
  const rest = (all: readonly unknown[], isUsed: (index: number) => boolean) =>
    all.flatMap((_, index) => (isUsed(index) ? [] : index + 1));
  return {
    pairs,
    deleted: rest(old, (index) => matched.has(index)),
    added: rest(next, (index) => used.has(index)),
  };
}

export type Match = readonly [number, number];
/** 旧的第几段和新的第几段一样，从 0 开始。 */
type IsEqual = (x: number, y: number) => boolean;

/** 一模一样的段落，先后不变。字多的优先，免得被到处都有的短句带偏。 */
function alignSame(a: readonly string[], b: readonly string[], isEqual: IsEqual): Match[] {
  let start = 0;
  while (start < a.length && start < b.length && isEqual(start, start)) start += 1;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    isEqual(a.length - 1 - end, b.length - 1 - end)
  ) {
    end += 1;
  }
  const rows = a.length - start - end;
  const columns = b.length - start - end;
  const middle: Match[] =
    rows * columns > CELLS_MAX
      ? []
      : align(rows, columns, (x, y) => {
          if (!isEqual(start + x, start + y)) return 0;
          const text = b[start + y] ?? '';
          return hasWord(text) ? 1 + Math.min(text.length, 40) / 10 : 0.5;
        });
  return [
    ...Array.from({ length: start }, (_, index): Match => [index, index]),
    ...middle.map(([x, y]): Match => [start + x, start + y]),
    ...Array.from(
      { length: end },
      (_, index): Match => [a.length - end + index, b.length - end + index],
    ),
  ];
}

function alignSimilar(
  old: readonly string[],
  next: readonly string[],
  { i, toI, j, toJ }: { i: number; toI: number; j: number; toJ: number },
  isFree: IsEqual,
): Match[] {
  const rows = toI - i;
  const columns = toJ - j;
  if (rows <= 0 || columns <= 0 || rows * columns > CELLS_MAX / 100) return [];
  const [a, b] = [old.slice(i, toI).map(prepare), next.slice(j, toJ).map(prepare)];
  return align(rows, columns, (x, y) => {
    const [one, other] = [a[x], b[y]];
    if (!one || !other || !isFree(i + x, j + y)) return 0;
    const score = likeness(one, other);
    return score >= SIMILAR ? score : 0;
  }).map(([x, y]): Match => [i + x, j + y]);
}

/** 先后不变地两两对上，让总分最高。0 分的不能对上。 */
export function align(
  rows: number,
  columns: number,
  scoreOf: (x: number, y: number) => number,
): Match[] {
  if (rows <= 0 || columns <= 0) return [];
  const width = columns + 1;
  const best = new Float32Array((rows + 1) * width);
  for (let x = rows - 1; x >= 0; x -= 1) {
    for (let y = columns - 1; y >= 0; y -= 1) {
      const score = scoreOf(x, y);
      const skip = Math.max(at(best, (x + 1) * width + y), at(best, x * width + y + 1));
      const take = score > 0 ? score + at(best, (x + 1) * width + y + 1) : 0;
      best[x * width + y] = Math.max(skip, take);
    }
  }
  const found: Match[] = [];
  let [x, y] = [0, 0];
  while (x < rows && y < columns) {
    const here = at(best, x * width + y);
    if (here === at(best, (x + 1) * width + y)) x += 1;
    else if (here === at(best, x * width + y + 1)) y += 1;
    else {
      found.push([x, y]);
      x += 1;
      y += 1;
    }
  }
  return found;
}
const at = (table: Float32Array, index: number) => table[index] ?? 0;

interface Taken {
  matched: ReadonlyMap<number, number>;
  used: ReadonlySet<number>;
}
const isLong = (text: string) => text.length >= MOVED_MIN_LENGTH && hasWord(text);

/** 剩下的里面，一字不差、挪到别处去的。 */
function findMoved(
  a: readonly string[],
  b: readonly string[],
  { matched, used, isEqual }: Taken & { isEqual: IsEqual },
): Map<number, number> {
  const moved = new Map<number, number>();
  const left = a.flatMap((_, index) => (matched.has(index) ? [] : index));
  const free = new Set(b.flatMap((_, index) => (used.has(index) ? [] : index)));
  if (left.length * free.size > CELLS_MAX) return moved;
  const link = (x: number, y: number) => {
    moved.set(x, y);
    free.delete(y);
  };
  // 很短、又不止一处的，单独对上了不算。
  const times = Map.groupBy(b, (text) => text);
  const isTelling = (text: string) =>
    isLong(text) || (hasWord(text) && times.get(text)?.length === 1);
  for (const x of left) {
    const y = [...free].find((one) => isEqual(x, one));
    if (y !== undefined && isTelling(b[y] ?? '')) link(x, y);
  }
  // 它们跟着旁边挪动的一起走。
  for (const step of [1, -1]) {
    for (const x of step === 1 ? left : [...left].reverse()) {
      const beside = moved.get(x - step);
      if (moved.has(x) || beside === undefined) continue;
      if (free.has(beside + step) && isEqual(x, beside + step)) link(x, beside + step);
    }
  }
  return moved;
}

/** 挪了地方，又改了几个字的。 */
function findMovedAndEdited(
  old: readonly string[],
  next: readonly string[],
  { matched, used }: Taken,
): Match[] {
  const left = old.flatMap((text, index) => (matched.has(index) || !isLong(text) ? [] : index));
  const free = new Set(
    next.flatMap((text, index) => (used.has(index) || !isLong(text) ? [] : index)),
  );
  if (left.length * free.size > CELLS_MAX / 100) return [];
  const others = new Map([...free].map((y) => [y, prepare(next[y] ?? '')]));
  return left.flatMap((x): Match[] => {
    const one = prepare(old[x] ?? '');
    let best = SIMILAR_MOVED;
    let place: number | undefined;
    for (const [y, other] of others) {
      const score = likeness(one, other, { labels: false });
      if (score > best) [best, place] = [score, y];
    }
    if (place === undefined) return [];
    others.delete(place);
    return [[x, place]];
  });
}

/** 冒号前面的写法。没有冒号，或者前面太长、像一句话时为空。 */
function labelOf(text: string): string {
  const [shape] = readSource([text]).shapes;
  const label = labelBefore(text, 0, (shape && afterColon(shape)) ?? 0)?.label ?? '';
  return label.length <= 12 ? label : '';
}

/** 要和很多段比较的一段，先算好用得到的。 */
interface Prepared {
  characters: string[];
  /** 每个字出现几次。 */
  counts: Map<string, number>;
  label: string;
}
function prepare(text: string): Prepared {
  const characters = [...withoutSpaces(text)];
  const counts = new Map<string, number>();
  for (const one of characters) counts.set(one, (counts.get(one) ?? 0) + 1);
  return { characters, counts, label: labelOf(text) };
}

/** 两段有多像，0 到 1。只看文字，不看是谁说的。 */
export const similarity = (a: string, b: string) =>
  likeness(prepare(a), prepare(b), { labels: false });

/** 冒号前面是同一个人的，多半是同一句台词重写过。 */
function likeness(a: Prepared, b: Prepared, { labels = true } = {}): number {
  const [x, y] = [a.characters, b.characters];
  if (x.length === 0 || y.length === 0) return 0;
  const least = labels && a.label !== '' && a.label === b.label ? SIMILAR : 0;
  const total = x.length + y.length;
  // 长短差太多的，不用细比。
  if ((2 * Math.min(x.length, y.length)) / total < SIMILAR) return least;
  if (x.length * y.length > CELLS_MAX) return least;
  // 相同的字，不管先后，都凑不够的也不用。
  let shared = 0;
  for (const [one, times] of a.counts) shared += Math.min(times, b.counts.get(one) ?? 0);
  if ((2 * shared) / total < SIMILAR) return least;
  return Math.max(least, (2 * commonLength(x, y)) / total);
}

function commonLength(x: readonly string[], y: readonly string[]): number {
  let previous = new Uint16Array(y.length + 1);
  let current = new Uint16Array(y.length + 1);
  for (const one of x) {
    for (let index = 1; index <= y.length; index += 1) {
      current[index] =
        one === y[index - 1]
          ? (previous[index - 1] ?? 0) + 1
          : Math.max(previous[index] ?? 0, current[index - 1] ?? 0);
    }
    [previous, current] = [current, previous];
  }
  return previous[y.length] ?? 0;
}

// ---- 一段里的字 ----

/** 一段文字的一部分：没变的、删掉的、新加的。删掉的在新加的前面。 */
export interface TextPiece {
  kind: 'same' | 'removed' | 'added';
  text: string;
}

/** 中间只隔着一个字没变的，合成一处改动，否则满是零碎的字，看不明白。 */
const SAME_MIN_LENGTH = 2;

/** 逐字比较两段文字。字按完整的字符算，不会把一个表情符号切开。 */
export function diffText(old: string, next: string): TextPiece[] {
  const [x, y] = [[...old], [...next]];
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start += 1;
  let end = 0;
  while (
    end < x.length - start &&
    end < y.length - start &&
    x[x.length - 1 - end] === y[y.length - 1 - end]
  ) {
    end += 1;
  }
  const [a, b] = [x.slice(start, x.length - end), y.slice(start, y.length - end)];
  const matches =
    a.length * b.length > CELLS_MAX
      ? []
      : align(a.length, b.length, (i, j) => (a[i] === b[j] ? 1 : 0));
  const pieces: TextPiece[] = [];
  const push = (kind: TextPiece['kind'], text: string) => {
    if (text === '') return;
    const last = pieces.at(-1);
    if (last?.kind === kind) last.text += text;
    else pieces.push({ kind, text });
  };
  push('same', x.slice(0, start).join(''));
  let [i, j] = [0, 0];
  for (const run of runsOf(matches)) {
    push('removed', a.slice(i, run.i).join(''));
    push('added', b.slice(j, run.j).join(''));
    push('same', a.slice(run.i, run.i + run.length).join(''));
    [i, j] = [run.i + run.length, run.j + run.length];
  }
  push('removed', a.slice(i).join(''));
  push('added', b.slice(j).join(''));
  push('same', x.slice(x.length - end).join(''));
  return pieces;
}

/** 连着对上的字，太短的不要。 */
function runsOf(matches: readonly Match[]) {
  const runs: { i: number; j: number; length: number }[] = [];
  for (const [i, j] of matches) {
    const last = runs.at(-1);
    if (last && last.i + last.length === i && last.j + last.length === j) last.length += 1;
    else runs.push({ i, j, length: 1 });
  }
  return runs.filter(({ length }) => length >= SAME_MIN_LENGTH);
}

/**
 * 旧文字里的几个部分，到了新文字里在哪里。正好加在一个部分的边上的字，算在它里面，除非边上紧挨着
 * 另一个部分。全部删掉了的为 null。spans 按先后排好，互不重叠。
 */
export const mapSpans = (old: string, next: string, spans: readonly Span[]) =>
  spanMapper(old, next)(spans);

/** 同一段文字要对上好几次时用，只逐字比较一次。 */
export function spanMapper(old: string, next: string): (spans: readonly Span[]) => (Span | null)[] {
  /** 没变的每一截，在新旧两边从哪里开始。 */
  const same: { old: number; next: number; length: number }[] = [];
  let [from, to] = [0, 0];
  for (const { kind, text } of diffText(old, next)) {
    if (kind === 'same') same.push({ old: from, next: to, length: text.length });
    if (kind !== 'added') from += text.length;
    if (kind !== 'removed') to += text.length;
  }
  /** 旧的这个位置，在新的里是哪一段范围：前后没变的字之间。 */
  const gapAt = (position: number): Span => {
    const before = same.findLast((one) => one.old < position);
    const after = same.find((one) => one.old + one.length > position);
    const start = before ? before.next + Math.min(before.length, position - before.old) : 0;
    const end = after ? after.next + Math.max(0, position - after.old) : next.length;
    return { start, end };
  };
  return (spans) =>
    spans.map((span, index) => {
      const before = spans[index - 1];
      const start = before?.end === span.start ? gapAt(span.start).end : gapAt(span.start).start;
      const { end } = gapAt(span.end);
      return start < end ? { start, end } : null;
    });
}
