import type { RescriptProblem } from './rescript.ts';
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
 * 台词原来都写在引号里时，一对引号一对引号地对，不按字对：同一段里有几个人的话时，按字对会把别人的
 * 名字和引号也带进来。分不清的写进 problem，由人决定。
 */

export interface PlacedLine {
  span: Span;
  problem: RescriptProblem | null;
}
/** 像在说话、还没有人念的一处。 */
export interface LooseSpeech extends Span {
  /** 冒号后面没有引号，说不准说到哪里为止。 */
  isLoose: boolean;
}

interface Paragraph {
  text: string;
  shape: ParagraphShape;
}
const textOf = (text: string, { start, end }: Span) => text.slice(start, end);
const isInside = (inner: Span, outer: Span) => outer.start <= inner.start && inner.end <= outer.end;

/** 台词是不是都写在引号里，两边都是。 */
export const isAllQuoted = (old: Paragraph, next: Paragraph, lines: readonly Span[]) =>
  lines.length > 0 &&
  lines.every((line) => old.shape.quotes.some((quote) => isInside(line, quote))) &&
  next.shape.quotes.some((quote) => hasWord(textOf(next.text, quote)));

/** 每句台词在新的一段里的位置，没有了的为 null。lines 按先后排好。 */
export function placeLines(
  old: Paragraph,
  next: Paragraph,
  lines: readonly Span[],
): (PlacedLine | null)[] {
  const spans = isAllQuoted(old, next, lines)
    ? placeByQuotes(old, next, lines)
    : spanMapper(old.text, next.text)(lines);
  const places = spans.map((span, index) => {
    const line = lines[index];
    return span && line ? refine(old, line, next, span) : null;
  });
  return places.map((place, index) => {
    if (!place) return null;
    const { span } = place;
    const overlaps = places.some(
      (one, at) => one && at !== index && one.span.start < span.end && span.start < one.span.end,
    );
    return overlaps ? { span, problem: 'mixed' as const } : place;
  });
}

/** 一对引号，和它前面写的是谁。没有写的跟着前一对。 */
interface Quote extends Span {
  words: string;
  label: string | null;
}
function readQuotes({ text, shape }: Paragraph): Quote[] {
  let label: string | null = null;
  let from = 0;
  return shape.quotes.flatMap((quote) => {
    label = labelBefore(text, from, quote.start)?.label ?? label;
    from = quote.end;
    const words = withoutSpaces(textOf(text, quote));
    return hasWord(words) ? [{ ...quote, words, label }] : [];
  });
}

/** 换了先后、又改了字的，要更像才算同一句。 */
const SIMILAR = 0.5;
const SIMILAR_MOVED = 0.7;

function placeByQuotes(old: Paragraph, next: Paragraph, lines: readonly Span[]): (Span | null)[] {
  const all = readQuotes(old);
  const owned = all.filter((quote) => lines.some((line) => isInside(line, quote)));
  const signs = new Set(all.flatMap((quote) => (owned.includes(quote) ? [] : quote.words)));
  // 原来就没有人念的，例如招牌上的字，不和台词对上。
  const fresh = readQuotes(next).filter(
    ({ words }) => !signs.has(words) || owned.some((quote) => quote.words === words),
  );
  const pairs = matchQuotes(owned, fresh);
  return lines.map((line) => {
    const quote = owned.find((one) => isInside(line, one));
    const to = quote && pairs.get(quote);
    if (!quote || !to) return null;
    if (withoutSpaces(textOf(old.text, line)) === quote.words)
      return { start: to.start, end: to.end };
    // 一对引号里有几句，或者有一部分不念。
    const inner = lines.filter((one) => isInside(one, quote));
    const mapped = spanMapper(
      textOf(old.text, quote),
      textOf(next.text, to),
    )(inner.map(({ start, end }) => ({ start: start - quote.start, end: end - quote.start })))[
      inner.indexOf(line)
    ];
    return mapped ? { start: mapped.start + to.start, end: mapped.end + to.start } : null;
  });
}

function matchQuotes(old: readonly Quote[], next: readonly Quote[]): Map<Quote, Quote> {
  const pairs = new Map<Quote, Quote>();
  const used = new Set<Quote>();
  const link = (a: Quote | undefined, b: Quote | undefined) => {
    if (!a || !b) return;
    pairs.set(a, b);
    used.add(b);
  };
  const isSame = (a: Quote, b: Quote) => a.words === b.words && a.label === b.label;
  const left = () => old.filter((quote) => !pairs.has(quote));
  const free = () => next.filter((quote) => !used.has(quote));

  const kept = align(old.length, next.length, (x, y) => {
    const [a, b] = [old[x], next[y]];
    return a && b && isSame(a, b) ? 1 + a.words.length / 10 : 0;
  });
  for (const [x, y] of kept) link(old[x], next[y]);
  const anchors = [...pairs];
  for (const quote of left()) {
    link(
      quote,
      free().find((one) => isSame(quote, one)),
    );
  }
  // 改了字的：前后没有变的之间，按先后对上。
  const likeness = (a: Quote, b: Quote) => {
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
    const a = old.slice(i, toI).filter((quote) => !pairs.has(quote));
    const b = next.slice(j, toJ).filter((quote) => !used.has(quote));
    for (const [x, y] of align(a.length, b.length, (x, y) => {
      const [one, other] = [a[x], b[y]];
      return one && other ? likeness(one, other) : 0;
    })) {
      link(a[x], b[y]);
    }
    [i, j] = [toI + 1, toJ + 1];
  }
  for (const quote of left()) {
    link(
      quote,
      free().find((one) => similarity(quote.words, one.words) >= SIMILAR_MOVED),
    );
  }
  return pairs;
}

/** 新的位置里多带进来的引号、括号和引号外面的字，去掉；分不清的写明。 */
function refine(old: Paragraph, line: Span, next: Paragraph, mapped: Span): PlacedLine | null {
  const isWhole = wholeSpeech(next.text, next.shape);
  const trimmed = trimSpan(next.text, mapped);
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
  const isLabeled = (text: string, at: number) => labelBefore(text, 0, at) !== null;
  const isLost = isLabeled(old.text, line.start) && !isLabeled(next.text, span.start);
  if (isLost && similarity(was, now) < SIMILAR) return null;
  if (isLost) problem ??= 'mixed';
  const colonsIn = (shape: ParagraphShape, one: Span) =>
    shape.colons.filter((at) => at > one.start && at <= one.end).length;
  if (colonsIn(next.shape, span) > colonsIn(old.shape, line)) {
    // 换了人、又整句重写的，会把前面的称呼也带进来。
    const colon = next.shape.colons.find((at) => at > span.start) ?? 0;
    const lead = labelBefore(next.text, 0, colon);
    const words = trimSpan(next.text, { start: colon, end: span.end });
    if (lead && lead.start === span.start && words && !crossesQuote(next.shape, words)) {
      span = words;
    }
    if (colonsIn(next.shape, span) > colonsIn(old.shape, line)) problem ??= 'colon';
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

/** 像在说话、还没有人念的字。isQuoted 时只看引号里面，和后面没有引号的冒号；引号外面的是叙述。 */
export function looseSpeech(
  { text, shape }: Paragraph,
  spoken: readonly SpokenSpan[],
  isQuoted: boolean,
): LooseSpeech[] {
  if (!isQuoted) {
    const found =
      spoken.length > 0 ? unspokenSpans(text, shape, spoken) : possibleSpeech(text, shape);
    return trimAll(text, found).map((span) => ({ ...span, isLoose: false }));
  }
  const quoted = without(shape.quotes, [...spoken, ...shape.asides].sort(byStart));
  const loose = shape.colons.flatMap((colon) => {
    const quote = shape.quotes.find((one) => one.start > colon);
    const words = text.slice(colon, quote ? quote.start - 1 : text.length);
    const isDirect =
      quote &&
      !hasWord(
        without([{ start: colon, end: quote.start - 1 }], shape.asides)
          .map((span) => textOf(text, span))
          .join(''),
      );
    if (isDirect || !hasWord(words)) return [];
    const end = quote
      ? (labelBefore(text, colon, quote.start)?.start ?? quote.start - 1)
      : text.length;
    return without([{ start: colon, end }], shape.asides);
  });
  return [
    ...trimAll(text, quoted).map((span) => ({ ...span, isLoose: false })),
    ...trimAll(text, loose).map((span) => ({ ...span, isLoose: true })),
  ].sort(byStart);
}
const byStart = (a: Span, b: Span) => a.start - b.start;
const trimAll = (text: string, spans: readonly Span[]) =>
  spans.flatMap((span) => (hasWord(textOf(text, span)) ? (trimSpan(text, span) ?? []) : []));
