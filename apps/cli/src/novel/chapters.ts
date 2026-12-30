import { type Heading, layerOf, parseBareNumber, parseHeading, parseMarkdown } from './headings.ts';

/** 一章。行号和编辑器里的一样，从 1 开始，包括头尾两行。 */
export interface Chapter {
  /** 第几个，从 1 开始连续编号，和书里写的第几章不一定一样。0 是第一章之前的内容。 */
  n: number;
  title: string;
  volume: string;
  from: number;
  to: number;
  /** 不算空白。 */
  characters: number;
}
export interface Volume {
  title: string;
  first: number;
  last: number;
}
/** 怎样认出来的。cut：没有认出标题，按长短切开。 */
export type ChapterKind = 'headings' | 'numbers' | 'markdown' | 'cut';

export interface ChapterIndex {
  lines: readonly string[];
  /** 全书多少字，不算空白。 */
  characters: number;
  kind: ChapterKind;
  chapters: Chapter[];
  volumes: Volume[];
  /** 编号哪里不对、去掉了什么。只有行号和编号，没有书里的字。 */
  notes: string[];
}

/** 两个标题之间不到这么多字，中间就没有正文。 */
const EMPTY_BODY = 40;
/** 太长的“章”，下面又有更细的标题时，用更细的。 */
const CHAPTER_TOO_LONG = 20_000;
/** 没有标题时大约每段这么长。 */
const PIECE_LENGTH = 3000;
const PIECE_MAX_LENGTH = 5000;
const NOTES_MAX = 12;

export function indexChapters(text: string): ChapterIndex {
  const lines = text.split(/\r\n|[\n\r]/);
  const book = new Book(lines);
  const found =
    book.byHeadings() ?? book.byNumbers(true) ?? book.byMarkdown() ?? book.byNumbers(false);
  const base = { lines, characters: book.length(0, lines.length) };
  return found ? { ...base, ...found } : { ...base, ...book.cut() };
}

type Found = Omit<ChapterIndex, 'lines' | 'characters'>;

class Book {
  readonly #lines: readonly string[];
  /** 前 n 行一共多少字。 */
  readonly #sums: Float64Array;

  constructor(lines: readonly string[]) {
    this.#lines = lines;
    this.#sums = new Float64Array(lines.length + 1);
    for (const [index, line] of lines.entries()) {
      this.#sums[index + 1] = (this.#sums[index] ?? 0) + line.replace(/\s/g, '').length;
    }
  }

  /** 从第 from 行到第 to 行之前有多少字，从 0 开始。 */
  length(from: number, to: number): number {
    return from >= to ? 0 : (this.#sums[to] ?? 0) - (this.#sums[from] ?? 0);
  }

  byHeadings(): Found | null {
    const all = this.#lines.flatMap(parseHeading);
    const unit = this.#chooseUnit(all.filter((one) => !one.isWeak));
    if (unit === null) return null;
    const isVolume = (one: Heading) =>
      !one.isWeak && one.unit !== 'special' && layerOf(one.unit) < layerOf(unit);
    const isChapter = ({ unit: own }: Heading) =>
      own === 'special' || layerOf(own) === layerOf(unit);
    const kept = dropWeak(all.filter((one) => isVolume(one) || isChapter(one)));
    const { headings, contents } = this.#dropContents(kept, isVolume);
    return this.#build('headings', headings, isVolume, contents);
  }

  /** 从粗到细，用第一种编号接得上的。那样每章太长、更细的又多得多时，用更细的。 */
  #chooseUnit(headings: Heading[]): string | null {
    const units = Map.groupBy(
      headings.filter(({ unit }) => unit !== 'special'),
      ({ unit }) => unit,
    );
    const all = [...units].map(([unit, some]) => ({ unit, count: some.length, some }));
    const follows = ({ some }: { some: Heading[] }) =>
      some.some(({ number }, index) => some[index + 1]?.number === (number ?? 0) + 1);
    const preferred = '章回话折出幕集节篇卷部册季编';
    const order = (unit: string) => preferred.indexOf(unit === 'Chapter' ? '章' : unit);
    const runs = all.filter(follows).sort((a, b) => order(a.unit) - order(b.unit));
    const [first] = runs.length > 0 ? runs : all.sort((a, b) => b.count - a.count);
    if (!first) return null;
    const average = this.length(0, this.#lines.length) / first.count;
    const finer = runs.find(
      (one) => layerOf(one.unit) > layerOf(first.unit) && one.count >= first.count * 3,
    );
    return average > CHAPTER_TOO_LONG && finer ? finer.unit : first.unit;
  }

  /**
   * 目录：连着三个以上的标题，中间没有正文，后面又都出现一次。开头的、每一卷前面的都去掉。目录后面紧接着第一章时，那一
   * 个标题在连着的里面已经出现过一次，留着。
   */
  #dropContents(headings: Heading[], isVolume: (one: Heading) => boolean) {
    const keys = headings.map(({ title }) => keyOf(title));
    const lastAt = new Map(keys.map((key, index) => [key, index]));
    const dropped = new Set<number>();
    let contents = 0;
    for (let start = 0; start < headings.length; ) {
      let end = start;
      while (this.#isEmptyBetween(headings[end], headings[end + 1])) end += 1;
      const run = Array.from({ length: end - start + 1 }, (_, index) => start + index);
      const seen = new Set<string>();
      const listed = run.filter((index) => {
        const key = keys[index] ?? '';
        return seen.size < seen.add(key).size;
      });
      const chapters = listed.filter((index) => !isVolume(headings[index] as Heading));
      const repeated = listed.filter((index) => (lastAt.get(keys[index] ?? '') ?? 0) > index);
      if (chapters.length >= 3 && repeated.length >= listed.length * 0.4) {
        for (const index of listed) dropped.add(index);
        contents += chapters.length;
      }
      start = end + 1;
    }
    return { headings: headings.filter((_, index) => !dropped.has(index)), contents };
  }
  #isEmptyBetween(a: Heading | undefined, b: Heading | undefined): boolean {
    return a !== undefined && b !== undefined && this.length(a.line + 1, b.line) <= EMPTY_BODY;
  }

  /** 只有编号的标题，例如鲁迅小说里单独一行的“一”。先看单独一行的，再看后面有名字的。 */
  byNumbers(isLone: boolean): Found | null {
    const found = this.#lines.flatMap((line, index) => parseBareNumber(line, index, isLone) ?? []);
    const all = isLone ? found : this.#dropLists(found);
    const kept: Heading[] = [];
    for (const one of all) {
      const expected = (kept.at(-1)?.number ?? 0) + 1;
      if (one.number === expected || one.number === 1) kept.push(one);
    }
    // 只出现一次“1”的不是编号，是别的。
    const headings = kept.filter(
      ({ number }, index) => number !== 1 || kept[index + 1]?.number === 2,
    );
    if (headings.length < (isLone ? 2 : 3)) return null;
    const [first] = headings;
    const average = this.length(first?.line ?? 0, this.#lines.length) / headings.length;
    // 每一两页就有一个的是页码；列出几条的不是章。
    const isPages = headings.length > 10 && /^\d+$/.test(first?.title ?? '') && average < 1200;
    if (average < (isLone ? 80 : 300) || isPages) return null;
    // 从“一”重新数起时，它上面那一行多半是这一篇的名字。
    const named = headings.flatMap((one): Heading[] => {
      const name = one.number === 1 ? this.#nameAbove(one.line) : null;
      return name ? [name, one] : [one];
    });
    return this.#build('numbers', named, ({ unit }) => unit === 'name', 0);
  }
  /**
   * 正文里列出的几条：“1、米”“2、面”“3、油”，中间没有正文。开头的目录也是这样。后面紧接着第一章时，那一个从 1 重新
   * 数起，留着。
   */
  #dropLists(headings: Heading[]): Heading[] {
    return headings.filter((one, index) => {
      // 编号一样的是标题写了两遍，不是列出来的。
      const other = (at: number) =>
        headings[at]?.number === one.number ? undefined : headings[at];
      const [before, after] = [other(index - 1), other(index + 1)];
      const isListed = this.#isEmptyBetween(before, one) || this.#isEmptyBetween(one, after);
      return !isListed || (index > 0 && one.number === 1 && !this.#isEmptyBetween(one, after));
    });
  }
  #nameAbove(line: number): Heading | null {
    let at = line - 1;
    while (at >= 0 && this.length(at, at + 1) === 0) at -= 1;
    const title = this.#lines[at]?.trim() ?? '';
    if (title === '' || title.length > 20 || /[。！？!?，,；;：:”」…]$/.test(title)) return null;
    return { line: at, title, number: null, unit: 'name', isWeak: false };
  }

  /** 用出现过两次以上的最粗的一级，更粗的当成卷。 */
  byMarkdown(): Found | null {
    const all = this.#lines.flatMap((line, index) => parseMarkdown(line, index) ?? []);
    const counts = Map.groupBy(all, ({ unit }) => unit.length);
    const level = [1, 2, 3, 4, 5, 6].find((one) => (counts.get(one)?.length ?? 0) >= 2);
    if (level === undefined) return null;
    const headings = all.filter(({ unit }) => unit.length <= level);
    return this.#build('markdown', headings, ({ unit }) => unit.length < level, 0);
  }

  #build(
    kind: ChapterKind,
    headings: Heading[],
    isVolume: (one: Heading) => boolean,
    contents: number,
  ): Found | null {
    const starts: { heading: Heading; volume: string; from: number }[] = [];
    let volume = '';
    /** 卷名后面还没有遇到章时，卷名从哪一行开始。 */
    let pending: number | null = null;
    for (const heading of headings) {
      if (isVolume(heading)) {
        volume = heading.title;
        pending ??= heading.line;
        continue;
      }
      const last = starts.at(-1);
      // 标题连着写了两遍，是同一章。
      if (
        last &&
        pending === null &&
        last.heading.number === heading.number &&
        heading.unit !== 'special' &&
        this.length(last.heading.line + 1, heading.line) === 0
      ) {
        if (heading.title.length > last.heading.title.length) last.heading = heading;
        continue;
      }
      starts.push({ heading, volume, from: pending ?? heading.line });
      pending = null;
    }
    const [first] = starts;
    if (!first) return null;
    const chapters = starts.map(({ heading, volume: own, from }, index): Chapter => {
      const to = starts[index + 1]?.from ?? this.#lines.length;
      return { ...this.#chapter(index + 1, heading.title, from, to), volume: own };
    });
    const before = this.length(0, first.from);
    if (before > 0) chapters.unshift(this.#chapter(0, '开头', 0, first.from));
    const notes = [
      ...(contents > 0 ? [`开头或卷首的目录有 ${contents} 条，没有算成章`] : []),
      ...checkNumbers(starts.map(({ heading, volume: own }) => ({ ...heading, volume: own }))),
      ...checkLengths(chapters),
    ];
    return { kind, chapters, volumes: volumesOf(chapters), notes };
  }

  #chapter(n: number, title: string, from: number, to: number): Chapter {
    const characters = this.length(from, to);
    return { n, title, volume: '', from: from + 1, to, characters };
  }

  /** 没有标题：在空行或者段落之间切开，只是方便分批读。 */
  cut(): Found {
    const chapters: Chapter[] = [];
    let start = 0;
    const end = (at: number) => {
      if (this.length(start, at) === 0) return;
      chapters.push(this.#chapter(chapters.length + 1, '', start, at));
      start = at;
    };
    for (const [index, line] of this.#lines.entries()) {
      const length = this.length(start, index);
      const isGap = line.trim() === '' || /^[\s*＊—-]+$/.test(line);
      if (length >= PIECE_MAX_LENGTH || (length >= PIECE_LENGTH && isGap)) end(index);
    }
    // 最后剩下的一点并进前一段。
    const rest = this.length(start, this.#lines.length);
    const last = chapters.at(-1);
    if (last && rest < PIECE_LENGTH / 3) {
      last.to = this.#lines.length;
      last.characters += rest;
    } else {
      end(this.#lines.length);
    }
    return { kind: 'cut', chapters, volumes: [], notes: [] };
  }
}

/** 目录里的标题常带页码和点，空格也不一样。 */
const keyOf = (title: string) =>
  title.replace(/[\s.．·…]*\d*\s*$/, '').replace(/[\s:：·.．、]/g, '') || title;

/** 像正文里的一句话的，只有编号正好是下一章、而真的下一章又找不到时，才当成标题。 */
function dropWeak(headings: Heading[]): Heading[] {
  /** 每一个后面，最近的不像一句话的标题是第几章。 */
  const following: (number | null)[] = [];
  let next: number | null = null;
  for (const one of headings.toReversed()) {
    following.push(next);
    if (!one.isWeak && one.number) next = one.number;
  }
  following.reverse();
  let last = 0;
  return headings.filter((one, index) => {
    if (one.isWeak && (one.number !== last + 1 || following[index] === one.number)) return false;
    last = one.number ?? last;
    return true;
  });
}

/** 编号哪里接不上。换了卷的不算；没有换卷又从 1 数起的也列出来，可能是把别的认成了章。 */
function checkNumbers(chapters: (Heading & { volume: string })[]): string[] {
  const problems: string[] = [];
  let last: { number: number; volume: string } | null = null;
  for (const { number, volume, line } of chapters) {
    // 第 1.5 章夹在中间，不影响前后。
    if (number === null || !Number.isInteger(number)) continue;
    const isNewVolume = last !== null && last.volume !== volume;
    const restarts = number <= 1 || isNewVolume;
    if (last && last.number > 1 && number === 1 && !isNewVolume) {
      problems.push(`第 ${line + 1} 行：编号又从 1 开始，前面没有卷名`);
    }
    if (last && !restarts && number !== last.number + 1) {
      const where = `第 ${line + 1} 行`;
      if (number === last.number) problems.push(`${where}：第 ${number} 章又出现一次`);
      else if (number > last.number) {
        problems.push(`${where}：从第 ${last.number} 章跳到了第 ${number} 章`);
      } else problems.push(`${where}：第 ${last.number} 章之后是第 ${number} 章，倒回去了`);
    }
    last = { number, volume };
  }
  const more = problems.length - NOTES_MAX;
  return more > 0 ? [...problems.slice(0, NOTES_MAX), `编号接不上的还有 ${more} 处`] : problems;
}

/** 特别长的里面多半有没认出来的标题；只有几个字的多半不是一章。 */
function checkLengths(chapters: Chapter[]): string[] {
  const all = chapters.filter(({ n }) => n > 0);
  const sorted = all.map(({ characters }) => characters).sort((a, b) => a - b);
  const middle = sorted[Math.floor(sorted.length / 2)] ?? 0;
  const describe = (some: Chapter[], what: string) => {
    if (some.length === 0) return [];
    const listed = some.slice(0, 5).map(({ n, characters }) => `${n}（${characters} 字）`);
    const more = some.length > 5 ? `等 ${some.length} 项` : '';
    return [`目录里的 ${listed.join('、')}${more}${what}`];
  };
  return [
    ...describe(
      chapters.filter(({ characters }) => characters > Math.max(15_000, middle * 5)),
      '特别长，里面可能有没认出来的标题',
    ),
    ...describe(
      all.filter(({ characters }) => characters <= EMPTY_BODY && middle > EMPTY_BODY * 5),
      '只有几个字，可能不是一章',
    ),
  ];
}

function volumesOf(chapters: Chapter[]): Volume[] {
  const volumes: Volume[] = [];
  for (const { n, volume } of chapters) {
    const last = volumes.at(-1);
    if (last?.title === volume) last.last = n;
    else if (volume) volumes.push({ title: volume, first: n, last: n });
  }
  return volumes;
}

/** 抽哪几章来看：开头三章，再均匀地取，最后一章。短得没有内容的往后挪一章。 */
export function pickSample(chapters: readonly Chapter[], count = 10): number[] {
  const all = chapters.filter(({ n }) => n > 0);
  if (all.length <= count) return all.map(({ n }) => n);
  const wanted = [
    ...[0, 1, 2],
    ...Array.from({ length: count - 4 }, (_, index) =>
      Math.round(2 + ((index + 1) * (all.length - 3)) / (count - 3)),
    ),
    all.length - 1,
  ];
  const picked = wanted.map((index) => {
    const next = all.slice(index, index + 5).find(({ characters }) => characters >= 500);
    return (next ?? all[index])?.n ?? 0;
  });
  return [...new Set(picked)].sort((a, b) => a - b);
}
