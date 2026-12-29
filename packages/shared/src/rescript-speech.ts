import type { RescriptProblem } from './rescript.ts';
import { isBeside, type SpeakerName } from './rescript-names.ts';
import {
  asidesIn,
  hasWord,
  labelBefore,
  type ParagraphShape,
  possibleSpeech,
  type Span,
  type SpokenSpan,
  trimSpan,
  unspokenSpans,
  wholeSpeech,
  without,
} from './script.ts';
import { align, similarity, spanMapper, withoutSpaces } from './script-diff.ts';

/**
 * 一段改过之后，原来的每句台词到了哪里，还有哪些字像在说话、没有人念。
 *
 * 一段里不止一处在说话时，只看符号：每一句从哪里开始、到哪里结束，要么由成对的引号定，要么从“称呼：”
 * 到下一个“称呼：”之前。原来就用破折号之类代替冒号的，也一样看。这样一句一句地对，不按字对，否则会把别人的名字也带进来。有一句定不下来，整段都
 * 不替主人改。只有一处在说话时才按字对。
 */

export interface PlacedLine {
  span: Span;
  problem: RescriptProblem | null;
}
export interface Paragraph {
  text: string;
  shape: ParagraphShape;
  /** 没有写冒号的称呼。 */
  names: readonly SpeakerName[];
}
const textOf = (text: string, { start, end }: Span) => text.slice(start, end);
const isInside = (inner: Span, outer: Span) => outer.start <= inner.start && inner.end <= outer.end;

/** 由符号定下来的一处话。 */
interface Speech extends Span {
  /** 去掉空白和括号之后的字。 */
  words: string;
  /** 前面写的是谁。没有写的跟着前一处。 */
  label: string | null;
  isQuoted: boolean;
}
/** 每一处话从哪里到哪里。有一处定不下来时 all 为 null。 */
interface Reading {
  count: number;
  all: Speech[] | null;
}

/** 引号里是一整句话：最后有标点。没有的多半只是一个词，例如招牌上的“归鸟”。 */
const isSentence = (words: string) => /[。！？!?…~～—，,；;][\s’'』」]*$/.test(words);

function readSpeech(
  { text, shape, names }: Paragraph,
  isName: (label: string) => boolean,
): Reading {
  const { colons, quotes, asides } = shape;
  const all: Speech[] = [];
  let isSure = true;
  let count = 0;
  let from = 0;
  let label: string | null = null;
  /** 没有写引号的一处，还不知道到哪里结束。 */
  let open: number | null = null;
  const add = (start: number, end: number, isQuoted: boolean) => {
    count += 1;
    const span = trimAsides(text, asides, { start, end });
    if (span) all.push({ ...span, label, isQuoted, words: spokenWords(text, asides, span) });
  };
  const used = new Set<Span>();
  const marks = [
    ...colons
      .filter((at) => !names.some((name) => name.start < at && at <= name.end))
      .map((at) => ({ at, quote: null, name: null })),
    ...names.map((name) => ({ at: name.end, quote: null, name })),
    ...quotes.map((quote) => ({ at: quote.start, quote, name: null })),
  ].sort((a, b) => a.at - b.at || (a.quote ? 1 : -1));
  for (const { at, quote, name } of marks) {
    if (quote) {
      if (used.has(quote)) continue;
      const words = textOf(text, quote);
      if (!isSentence(words) || !hasWord(words)) continue;
      // 没有写引号的话后面又有一句引号，分不清是不是同一个人接着说。
      if (open !== null) isSure = false;
      else add(quote.start, quote.end, true);
      from = Math.max(from, quote.end);
      continue;
    }
    const lead = name ?? labelBefore(text, from, at);
    if (open !== null) {
      // 前一处到下一个称呼为止。不是认识的称呼时，说不准称呼从哪个字开始。
      if (!lead || !isName(lead.label)) isSure = false;
      add(open, lead?.start ?? at, false);
      open = null;
    }
    label = lead?.label ?? label;
    const start = skipAsides(text, asides, at);
    const direct = quotes.find((one) => one.start - 1 === start);
    if (!direct) {
      open = start;
      from = start;
      continue;
    }
    used.add(direct);
    add(direct.start, direct.end, true);
    from = direct.end;
    // “好”是什么意思？这样的，引号后面可能还在说。
    if (!isSentence(textOf(text, direct))) {
      const next = marks.find((one) => one.at > direct.end);
      const end = next?.at ?? text.length;
      const until = (next?.name ?? labelBefore(text, direct.end, end))?.start ?? end;
      if (hasWord(text.slice(direct.end, until))) isSure = false;
    }
  }
  if (open !== null) add(open, text.length, false);
  if (quotes.some((quote) => quote.end === text.length)) isSure = false;
  return { count, all: isSure ? all : null };
}
/** 每一句去掉标点之后的字。 */
const sentencesIn = (text: string, spans: readonly Span[]) =>
  spans.flatMap((span) =>
    textOf(text, span)
      .split(/[。！？!?…；;\n]/)
      .map((one) => one.replace(/[^\p{L}\p{N}]+/gu, ''))
      .filter((one) => one !== ''),
  );
function skipAsides(text: string, asides: readonly Span[], from: number): number {
  let at = from;
  while (at < text.length) {
    const aside = asides.find((one) => one.start === at);
    if (aside) at = aside.end;
    else if (/[\s*_]/.test(text[at] ?? '')) at += 1;
    else break;
  }
  return at;
}
/** 去掉首尾的空白和括号。 */
function trimAsides(text: string, asides: readonly Span[], span: Span): Span | null {
  const parts = without([span], asides).filter((part) => hasWord(textOf(text, part)));
  const [first, last] = [parts[0], parts.at(-1)];
  return first && last ? trimSpan(text, { start: first.start, end: last.end }) : null;
}
const spokenWords = (text: string, asides: readonly Span[], span: Span) =>
  withoutSpaces(
    without([span], asides)
      .map((part) => textOf(text, part))
      .join(''),
  );

export type Placed =
  /** 最多一处在说话，按字对。 */
  | { kind: 'single'; places: (PlacedLine | null)[] }
  /** 几处都定得下来，一句一句对好了。old、next 是两边的每一处话。 */
  | { kind: 'sure'; places: (PlacedLine | null)[]; old: Span[]; next: Span[] }
  /** 有一处定不下来，整段都要主人自己改。 */
  | { kind: 'unsure' };

/** 每句台词在新的一段里的位置，没有了的为 null。lines 按先后排好。 */
export function placeLines(
  old: Paragraph,
  next: Paragraph,
  lines: readonly Span[],
  isName: (label: string) => boolean,
): Placed {
  const [was, now] = [readSpeech(old, isName), readSpeech(next, isName)];
  const isPlain = lines.length === 0 && was.count > 0;
  // 原来是叙述的一句，现在跟在没有写引号的话后面，说不准那句话说到哪里为止。
  const narration = sentencesIn(
    old.text,
    without([{ start: 0, end: old.text.length }], was.all ?? []),
  );
  const isBlurred = now.all?.some(
    (one) =>
      !one.isQuoted && sentencesIn(next.text, [one]).some((each) => narration.includes(each)),
  );
  if (was.all && isBlurred && !isPlain) return { kind: 'unsure' };
  const isQuoted = [was, now].every(({ all }) => all?.length && all.every((one) => one.isQuoted));
  if ((was.count < 2 && now.count < 2 && !isQuoted) || isPlain) {
    const spans = spanMapper(old.text, next.text)(lines);
    const places = spans.map((span, index) => {
      const line = lines[index];
      return span && line ? refine(old, line, next, span) : null;
    });
    return {
      kind: 'single',
      places: places.map((place, index) => {
        const overlaps = places.some(
          (one, at) =>
            one &&
            place &&
            at !== index &&
            one.span.start < place.span.end &&
            place.span.start < one.span.end,
        );
        return place && overlaps ? { ...place, problem: 'mixed' as const } : place;
      }),
    };
  }
  if (!was.all || !now.all) return { kind: 'unsure' };
  const spans = placeBySpeech(old, next, lines, was.all, now.all);
  if (!spans) return { kind: 'unsure' };
  const places = spans.map((span, index) => {
    const line = lines[index];
    return span && line ? refine(old, line, next, span) : null;
  });
  return { kind: 'sure', places, old: was.all, next: now.all };
}

/** 换了先后、又改了字的，要更像才算同一句。 */
const SIMILAR = 0.5;
const SIMILAR_MOVED = 0.7;

/** 台词对不上哪一处话时返回 null。 */
function placeBySpeech(
  old: Paragraph,
  next: Paragraph,
  lines: readonly Span[],
  was: readonly Speech[],
  now: readonly Speech[],
): (Span | null)[] | null {
  const homes = lines.map((line) => was.find((one) => isInside(line, one)));
  if (homes.includes(undefined)) return null;
  const owned = was.filter((one) => homes.includes(one));
  const linesOf = (one: Speech) => lines.filter((_, index) => homes[index] === one);
  // 没有写引号的，要一个字不差地都在台词里，否则说不准后面有没有混着叙述。
  const isWhole = (one: Speech) =>
    linesOf(one)
      .map((line) => spokenWords(old.text, old.shape.asides, line))
      .join('') === one.words;
  if (owned.some((one) => !one.isQuoted && !isWhole(one))) return null;
  const signs = new Set(was.flatMap((one) => (owned.includes(one) ? [] : one.words)));
  // 原来就没有人念的，例如招牌上的字，不和台词对上。
  const fresh = now.filter(
    ({ words }) => !signs.has(words) || owned.some((one) => one.words === words),
  );
  const pairs = matchSpeech(owned, fresh);
  return lines.map((line, index) => {
    const home = homes[index];
    const to = home && pairs.get(home);
    if (!home || !to) return null;
    const own = linesOf(home);
    if (own.length === 1 && isWhole(home)) return { start: to.start, end: to.end };
    // 一处话分成了几句，或者有一部分不念。
    const mapped = spanMapper(
      textOf(old.text, home),
      textOf(next.text, to),
    )(own.map(({ start, end }) => ({ start: start - home.start, end: end - home.start })))[
      own.indexOf(line)
    ];
    return mapped ? { start: mapped.start + to.start, end: mapped.end + to.start } : null;
  });
}

function matchSpeech(old: readonly Speech[], next: readonly Speech[]): Map<Speech, Speech> {
  const pairs = new Map<Speech, Speech>();
  const used = new Set<Speech>();
  const link = (a: Speech | undefined, b: Speech | undefined) => {
    if (!a || !b) return;
    pairs.set(a, b);
    used.add(b);
  };
  const isSame = (a: Speech, b: Speech) => a.words === b.words && a.label === b.label;
  const left = () => old.filter((one) => !pairs.has(one));
  const free = () => next.filter((one) => !used.has(one));

  const kept = align(old.length, next.length, (x, y) => {
    const [a, b] = [old[x], next[y]];
    return a && b && isSame(a, b) ? 1 + a.words.length / 10 : 0;
  });
  for (const [x, y] of kept) link(old[x], next[y]);
  const anchors = [...pairs];
  for (const speech of left()) {
    link(
      speech,
      free().find((one) => isSame(speech, one)),
    );
  }
  // 改了字的：前后没有变的之间，按先后对上。
  const likeness = (a: Speech, b: Speech) => {
    const score = similarity(a.words, b.words);
    if (score >= SIMILAR) return score + (a.label === b.label ? 0.5 : 0);
    return a.label !== null && a.label === b.label ? 0.4 : 0;
  };
  const end = [old.length, next.length] as const;
  let [i, j] = [0, 0];
  for (const [toI, toJ] of [
    ...anchors.map(([a, b]) => [old.indexOf(a), next.indexOf(b)] as const),
    end,
  ]) {
    const a = old.slice(i, toI).filter((one) => !pairs.has(one));
    const b = next.slice(j, toJ).filter((one) => !used.has(one));
    for (const [x, y] of align(a.length, b.length, (x, y) => {
      const [one, other] = [a[x], b[y]];
      return one && other ? likeness(one, other) : 0;
    })) {
      link(a[x], b[y]);
    }
    [i, j] = [toI + 1, toJ + 1];
  }
  for (const speech of left()) {
    link(
      speech,
      free().find((one) => similarity(speech.words, one.words) >= SIMILAR_MOVED),
    );
  }
  return pairs;
}

/** 新的位置里多带进来的引号、括号和引号外面的字，去掉；分不清的写明。 */
function refine(old: Paragraph, line: Span, next: Paragraph, mapped: Span): PlacedLine | null {
  const isWhole = wholeSpeech(next.text, next.shape);
  // 从称呼中间开始的，是称呼和第一个字一起变了，按字对时连在了一起。
  const label = next.names.find((one) => one.start <= mapped.start && mapped.start < one.end);
  const start = label && label.end < mapped.end ? label.end : mapped.start;
  const trimmed = trimSpan(next.text, { start, end: mapped.end });
  if (!trimmed) return null;
  let span =
    isWhole && trimmed.start === isWhole.start - 1 && trimmed.end === isWhole.end + 1
      ? isWhole
      : trimmed;
  let problem: RescriptProblem | null = null;
  const hadAside = asidesIn(old.text, old.shape, line) !== null;
  const inner = hadAside ? null : asidesIn(next.text, next.shape, span);
  if (inner) {
    const [only, ...others] = inner.spoken;
    if (only && others.length === 0) span = only;
    else problem = 'aside';
  }
  const [was, now] = [textOf(old.text, line), textOf(next.text, span)];
  if (!hasWord(now) && hasWord(was)) return null;
  // 前面的称呼没有了，字也不像，是整句换成了叙述，不是台词改了字。
  const isLabeled = ({ text, shape, names }: Paragraph, at: number) =>
    labelBefore(text, 0, at) !== null ||
    names.some((name) => name.end <= at && isBeside(text, shape, name.end, at));
  const isLost = isLabeled(old, line.start) && !isLabeled(next, span.start);
  if (isLost && similarity(was, now) < SIMILAR) return null;
  if (isLost) problem ??= 'mixed';
  const colonsIn = ({ shape, names }: Paragraph, one: Span) =>
    [...shape.colons, ...names.map((name) => name.end)].filter(
      (at) => at > one.start && at <= one.end,
    ).length;
  if (colonsIn(next, span) > colonsIn(old, line)) {
    // 换了人、又整句重写的，会把前面的称呼也带进来。
    const name = next.names.find((one) => one.start === span.start);
    const colon = name?.end ?? next.shape.colons.find((at) => at > span.start) ?? 0;
    const lead = name ?? labelBefore(next.text, 0, colon);
    const words = trimSpan(next.text, { start: colon, end: span.end });
    if (lead && lead.start === span.start && words && !crossesQuote(next.shape, words)) {
      span = words;
    }
    if (colonsIn(next, span) > colonsIn(old, line)) problem ??= 'colon';
  }
  if (crossesQuote(next.shape, span) && !crossesQuote(old.shape, line)) problem ??= 'mixed';
  // 句子最后的标点跟着它。
  const mark = /^[。！？!?…]+/.exec(next.text.slice(span.end, span.end + 10))?.[0].length ?? 0;
  return { span: { start: span.start, end: span.end + mark }, problem };
}

/** 一头在引号里面，一头在外面。 */
const crossesQuote = ({ quotes }: ParagraphShape, span: Span) =>
  quotes.some(({ start, end }) => {
    const isStartInside = span.start >= start && span.start < end;
    const isEndInside = span.end > start && span.end <= end;
    return isStartInside !== isEndInside && span.start !== start - 1;
  });

/** 像在说话、还没有人念的字。speech 是由符号定下来的每一处话，不为空时只看它们，其余的是叙述。 */
export function looseSpeech(
  { text, shape, names }: Paragraph,
  spoken: readonly SpokenSpan[],
  speech: readonly Span[] | null,
): Span[] {
  if (speech) return trimAll(text, without(speech, [...spoken, ...shape.asides].sort(byStart)));
  // 称呼后面才开始说话，前面的是叙述，和冒号一样。
  const colons = [...shape.colons, ...names.map((name) => name.end)].sort((a, b) => a - b);
  const marked = { ...shape, colons };
  const loose =
    spoken.length > 0 ? unspokenSpans(text, marked, spoken) : possibleSpeech(text, marked);
  return trimAll(text, without(loose, names));
}
const byStart = (a: Span, b: Span) => a.start - b.start;
const trimAll = (text: string, spans: readonly Span[]) =>
  spans.flatMap((span) => (hasWord(textOf(text, span)) ? (trimSpan(text, span) ?? []) : []));
