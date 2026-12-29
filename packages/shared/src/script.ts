import { z } from 'zod';
import { textSchema } from './text.ts';

/**
 * 剧本的原文：分集、分段，和每一段里冒号、引号、括号的位置。哪些是标题、哪些是台词、谁说的，
 * 由模型来读，这里不猜（ADR 0015）。
 *
 * 原文一个字都不改。一段就是原文的一行，空行不算；台词只记它在哪一段、从第几个字到第几个字，
 * 不另存一份文字，所以不可能和原文不一样。
 */

/** docx 里常有图片，所以比文字本身大得多。 */
export const SCRIPT_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const SCRIPT_MAX_LENGTH = 300_000;
export const SCRIPT_EPISODES_MAX = 100;
/** 一集一次请求。约 1 分钟的一集是 500 字左右，太长的模型输出不完。 */
export const SCRIPT_EPISODE_MAX_LENGTH = 8000;
export const SCRIPT_NAME_MAX_LENGTH = 200;

export const SCRIPT_FORMATS = ['paste', 'txt', 'md', 'docx'] as const;
export type ScriptFormat = (typeof SCRIPT_FORMATS)[number];

const scriptNameSchema = textSchema().max(
  SCRIPT_NAME_MAX_LENGTH,
  `名称最多 ${SCRIPT_NAME_MAX_LENGTH} 个字符`,
);
/** 粘贴的剧本。text 不去掉首尾空白，原样保存。 */
export const pastedScriptSchema = z.strictObject({
  requestId: z.uuid(),
  name: scriptNameSchema.default(''),
  text: z.string(),
});
/** 上传文件时放在地址里的参数，文件本身是请求的内容。 */
export const scriptUploadQuerySchema = z.strictObject({
  requestId: z.uuid(),
  fileName: scriptNameSchema.min(1, '没有文件名'),
});

export interface ScriptEpisodeText {
  title: string;
  /** 从 1 开始编号，第 n 段是 paragraphs[n - 1]。 */
  paragraphs: string[];
}

const LINE_BREAKS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
/** 有字，不只是标点和符号。 */
export const hasWord = (text: string) => /[\p{L}\p{N}]/u.test(text);
const NUMBER = '[\\d０-９零〇一二三四五六七八九十百两兩]+';

/** 分段：一行一段，空行不要，别的原样留着，包括行首的空格。 */
export const splitParagraphs = (content: string): string[] =>
  content.split(LINE_BREAKS).filter((line) => line.trim() !== '');

const EPISODE_HEADING_MAX_LENGTH = 60;
/** 不写连着的两段 \s*：空格很多时要试遍所有分法，几十万个空格能让服务停几分钟。 */
const EPISODE_HEADING = new RegExp(
  `^[\\s#*【[《「]*(?:第\\s*(${NUMBER})\\s*集|(?:EP|Episode)\\s*(?:\\.\\s*)?(\\d+))(?=$|[\\s:：.．、·|（(【[《「“\\]】》」*—–-])[\\s:：.．、·|—–-]*(.*)$`,
  'iu',
);

/** “第 3 集 重逢”这样的标题，后面要有空格或标点。“第三集的票房”“第三集完”不是。 */
export function parseEpisodeHeading(line: string): { number: string; title: string } | null {
  const words = line.trim();
  // 先看长度，再用正则。
  if (words.length > EPISODE_HEADING_MAX_LENGTH) return null;
  const match = EPISODE_HEADING.exec(words);
  if (!match) return null;
  const title = (match[3] ?? '').replace(/^[\s【[《「“*]+|[\s】\]》」”*#]+$/g, '');
  if (/^[（(]?(?:完|终|終|结束|結束|end)[）)]?[！!。]?$/i.test(title)) return null;
  const number = (match[1] ?? match[2] ?? '').normalize('NFKC');
  // “第 1 集 第 2 场 旧站台”是场次，后面的不是这一集的名字。
  const isScene = new RegExp(`^第?\\s*${NUMBER}\\s*[场場幕]`).test(title);
  return { number, title: isScene ? '' : title };
}

/**
 * 按“第 N 集”的标题分集。标题前面的内容放进第一集；连着几个标题、中间没有内容的（目录），
 * 不单独成一集，跟着后面的走。所以每一段都在某一集里，先后不变。
 */
export function splitEpisodes(content: string): ScriptEpisodeText[] {
  const episodes: (ScriptEpisodeText & { number: string | null; hasBody: boolean })[] = [];
  for (const line of splitParagraphs(content)) {
    const heading = parseEpisodeHeading(line);
    const current = episodes.at(-1);
    if (heading && current?.number !== heading.number) {
      const { number, title } = heading;
      if (current && (current.number === null || !current.hasBody)) {
        // 开头还没有遇到标题，或者只有标题：并进这一集。
        Object.assign(current, { number, title, hasBody: false });
        current.paragraphs.push(line);
      } else {
        episodes.push({ number, title, paragraphs: [line], hasBody: false });
      }
      continue;
    }
    if (current) {
      current.paragraphs.push(line);
      current.hasBody ||= !heading;
    } else {
      episodes.push({ number: null, title: '', paragraphs: [line], hasBody: true });
    }
  }
  const last = episodes.at(-1);
  const before = episodes.at(-2);
  if (last && before && !last.hasBody) {
    before.paragraphs.push(...last.paragraphs);
    episodes.pop();
  }
  return episodes.map(({ title, paragraphs }) => ({ title, paragraphs }));
}

// ---- 一段里的内容 ----

/** 一段里从 start 到 end（不含）的文字。 */
export interface Span {
  start: number;
  end: number;
}

/** 内景、外景，或者两边都有。 */
export const SCENE_SETTINGS = ['interior', 'exterior', 'both'] as const;
export type SceneSetting = (typeof SCENE_SETTINGS)[number];
export const SCENE_SETTING_LABELS: Record<SceneSetting, string> = {
  interior: '内景',
  exterior: '外景',
  both: '内外景',
};

/** 一段的结构。只看符号在哪里，不看写的是什么词。 */
export interface ParagraphShape {
  /** 引号外面的每个冒号之后，从哪里开始。网址里的，和这一段开头的时间“8:30”里的不算。 */
  colons: number[];
  /** 每一对引号里面的部分。没有合上的，算到这一段的结尾。 */
  quotes: Span[];
  /** 括号，包括括号本身。多半是动作和语气，不念出来。里面有冒号的不算，例如“（旁白：三年前……）”。 */
  asides: Span[];
}

export interface ScriptSource {
  paragraphs: readonly string[];
  shapes: readonly ParagraphShape[];
}

export const readSource = (paragraphs: readonly string[]): ScriptSource => ({
  paragraphs,
  shapes: paragraphs.map(readShape),
});

const QUOTE_PAIRS: Record<string, string> = {
  '“': '”',
  '「': '」',
  '『': '』',
  '"': '"',
  '＂': '＂',
};
const COLON = /[：:](?!\/\/)/g;
const LEADING_TIME = /^\s*\d{1,2}[：:]\d{2}(?!\d)/;
const ASIDE = /（[^（）]{1,40}）|\([^()]{1,40}\)|【[^【】]{1,40}】|\[[^[\]]{1,40}\]/g;

function readShape(text: string): ParagraphShape {
  const quotes: Span[] = [];
  let index = 0;
  while (index < text.length) {
    const close = QUOTE_PAIRS[text[index] ?? ''];
    if (close) {
      const at = text.indexOf(close, index + 1);
      const end = at === -1 ? text.length : at;
      quotes.push({ start: index + 1, end });
      index = end;
    }
    index += 1;
  }
  const from = LEADING_TIME.exec(text)?.[0].length ?? 0;
  const outside = without([{ start: from, end: text.length }], quotes);
  const colons = outside.flatMap(({ start, end }) =>
    [...text.slice(start, end).matchAll(COLON)].map((match) => start + match.index + 1),
  );
  const asides = [...text.matchAll(ASIDE)]
    .filter(([words]) => !/[：:]/.test(words))
    .map((match) => ({ start: match.index, end: match.index + match[0].length }));
  return { colons, quotes, asides };
}

/** 第一个冒号之后。没有冒号时为 null。 */
export const afterColon = ({ colons }: ParagraphShape): number | null => colons[0] ?? null;

/**
 * 冒号后面紧跟着的引号，里面是一整句话（“走吧。”），外面的就是叙述。最后没有标点的（“归鸟”）只是
 * 一个词，整个冒号后面都在说话。
 */
export function quoteAfter(
  text: string,
  { quotes, asides }: ParagraphShape,
  colon: number,
): Span | null {
  let at = colon;
  while (at < text.length) {
    const aside = asides.find(({ start }) => start === at);
    if (aside) at = aside.end;
    else if (/[\s*_]/.test(text[at] ?? '')) at += 1;
    else break;
  }
  const quote = quotes.find(({ start }) => start - 1 === at);
  return quote && isSentence(text, quote) ? quote : null;
}
/** 引号里是一整句话：最后有标点，或者引号没有合上。 */
const isSentence = (text: string, { start, end }: Span) =>
  end === text.length || /[。！？!?…~～—，,；;][\s’'』」]*$/.test(text.slice(start, end));

/** “小满　　哥，你真要走啊？”：用一段空白代替冒号。 */
const SPACED = /^\s*[\p{L}\p{N}]{1,8}(?:\u3000|\t| {2})\s*(?=\S)/u;

/** 从哪里开始可能在说话：每个冒号之后；没有冒号时，隔开称呼的那段空白之后。 */
function speechStarts(text: string, { colons }: ParagraphShape): number[] {
  if (colons.length > 0) return colons;
  const spaced = SPACED.exec(text)?.[0].length;
  return spaced ? [spaced] : [];
}

/** 可能在说话的范围：引号里面，和后面不是引号的那个冒号之后。都没有时返回空的。 */
function speechRegions(text: string, shape: ParagraphShape): Span[] {
  const starts = speechStarts(text, shape);
  const [first = 0] = starts;
  // “陆沉指着“归鸟”的招牌：”冒号前面引号里的一个词是动作的一部分；一整句的（“走吧。”他说：）不是。
  const quotes = shape.quotes.filter((quote) => quote.end >= first || isSentence(text, quote));
  const free = starts.find((start) => quoteAfter(text, shape, start) === null);
  if (free !== undefined) {
    const before = quotes.filter((quote) => quote.end < free);
    return [...before, { start: free, end: text.length }];
  }
  return quotes;
}

/** 一句台词都没有放的一段里，可能是台词的部分。 */
export const possibleSpeech = (text: string, shape: ParagraphShape): Span[] =>
  withWords(text, speechRegions(text, shape));

/** 一句台词，以及它前面的写法是不是说话的人的称呼。 */
export interface SpokenSpan extends Span {
  isNamed: (label: string) => boolean;
}

/**
 * 一段里已经有台词时，还有哪些字没有人念。换人说话时前面的“老周：”是称呼，括号是动作，都不算。
 * lines 按先后排好。
 */
export function unspokenSpans(
  text: string,
  shape: ParagraphShape,
  lines: readonly SpokenSpan[],
): Span[] {
  if (lines.length === 0) return [];
  // 台词伸到了引号外面，说明外面的也在说话；没有冒号也没有引号时，整段都要对账。
  const isOutside = lines.some((line) =>
    without([line], shape.quotes).some((span) => hasWord(textOf(text, span))),
  );
  const possible = speechRegions(text, shape);
  const [from = 0] = speechStarts(text, shape);
  const regions =
    isOutside || possible.length === 0 ? [{ start: from, end: text.length }] : possible;
  const left = regions.flatMap((region) => {
    const gaps: Span[] = [];
    let { start } = region;
    for (const line of lines) {
      if (line.end <= start || line.start >= region.end) continue;
      if (start < line.start) {
        const lead = labelBefore(text, start, line.start);
        const end = lead && line.isNamed(lead.label) ? lead.start : line.start;
        gaps.push({ start, end });
      }
      start = Math.max(start, line.end);
    }
    return start < region.end ? [...gaps, { start, end: region.end }] : gaps;
  });
  return withWords(text, without(left, shape.asides)).map((span) => {
    // “我说：“”后面那半个引号属于下一句。
    const words = textOf(text, span);
    const before = /^[”」』"＂\s]*/.exec(words)?.[0].length ?? 0;
    const after = /[“「『"＂\s]*$/.exec(words)?.[0].length ?? 0;
    return { start: span.start + before, end: span.end - after };
  });
}

const LEAD_END =
  /[：:](?:[\s*_“「『"＂]|（[^（）]{0,40}）|\([^()]{0,40}\)|【[^【】]{0,40}】|\[[^[\]]{0,40}\])*$/;

/** from 到 to 之间以“称呼：”结尾时，冒号前面的写法，它从哪里开始，冒号在哪里。写法不带括号和符号。 */
export function labelBefore(
  text: string,
  from: number,
  to: number,
): { label: string; start: number; colon: number } | null {
  const words = text.slice(from, to);
  const colon = LEAD_END.exec(words)?.index;
  if (colon === undefined) return null;
  const before = words.slice(0, colon);
  const start = (/[。！？!?…；;”」』"＂][^。！？!?…；;”」』"＂]*$/.exec(before)?.index ?? -1) + 1;
  const label = before
    .slice(start)
    .replace(ASIDE, '')
    .replace(/^[^\p{L}\p{N}]*(?:\d{1,3}[.．、)][\s*_]*)?|[^\p{L}\p{N}]+$/gu, '');
  return { label, start: from + start, colon: from + colon };
}

/** 从第一个冒号之后到结尾，没有冒号就是整段。整个都在一对引号里时，不带引号。 */
export function wholeSpeech(text: string, shape: ParagraphShape): Span | null {
  const span = trimSpan(text, { start: afterColon(shape) ?? 0, end: text.length });
  const inner = shape.quotes.find(({ start }) => start - 1 === span?.start);
  return span && inner && inner.end + 1 >= span.end ? trimSpan(text, inner) : span;
}

const textOf = (text: string, { start, end }: Span) => text.slice(start, end);
const withWords = (text: string, spans: readonly Span[]): Span[] =>
  spans.flatMap((span) => (hasWord(textOf(text, span)) ? (trimSpan(text, span) ?? []) : []));

/** 一句台词里要不要念的部分：括号，和整句话的引号外面的字。都没有时返回 null。 */
export function asidesIn(
  text: string,
  { quotes, asides }: ParagraphShape,
  line: Span,
): { spoken: Span[]; hasAside: boolean } | null {
  const inside = asides.filter(({ start, end }) => start >= line.start && end <= line.end);
  const opening = quotes.find(({ start }) => start - 1 === line.start);
  const isQuoted = opening && isSentence(text, opening) && opening.end + 1 < line.end;
  const spoken = withWords(text, without([isQuoted ? opening : line], inside));
  const rest = without([line], spoken).map((span) => textOf(text, span));
  if (spoken.length === 0 || !hasWord(rest.join(''))) return null;
  return { spoken, hasAside: inside.length > 0 };
}

/** 从 spans 里去掉 holes 占住的部分。两边都按先后排好。 */
export function without(spans: readonly Span[], holes: readonly Span[]): Span[] {
  return spans.flatMap(({ start, end }) => {
    const left: Span[] = [];
    let at = start;
    for (const hole of holes) {
      if (hole.end <= at || hole.start >= end) continue;
      if (hole.start > at) left.push({ start: at, end: hole.start });
      at = Math.max(at, hole.end);
    }
    return at < end ? [...left, { start: at, end }] : left;
  });
}

/** 去掉首尾空白。什么都不剩时返回 null。 */
export function trimSpan(text: string, { start, end }: Span): Span | null {
  const words = text.slice(start, end);
  const trimmed = words.trim();
  if (trimmed === '') return null;
  const from = start + words.indexOf(trimmed);
  return { start: from, end: from + trimmed.length };
}

/** “他”“大家”这样的代词，不是名字。当成名字的话，每一句里的“他”都会被认成同一个人。 */
export const isPronoun = (name: string) => PRONOUNS.has(name);
const PRONOUNS = new Set(
  '我 你 您 他 她 它 我们 我們 你们 你們 他们 他們 她们 她們 大家'.split(' '),
);

/**
 * 找出文字的某个位置上是哪个名字。长的优先，所以“小雨点”不会被认成“小雨”。按长度查表，不逐个
 * 比较，否则名字和镜头都很多时要算几十秒。
 */
export function nameFinder(
  names: Iterable<string>,
): (text: string, index: number) => string | null {
  const all = new Set(names);
  all.delete('');
  const lengths = [...new Set([...all].map((name) => name.length))].sort((a, b) => b - a);
  const starts = new Set([...all].map((name) => name.charAt(0)));
  return (text, index) => {
    if (!starts.has(text.charAt(index))) return null;
    for (const length of lengths) {
      const name = text.slice(index, index + length);
      if (all.has(name)) return name;
    }
    return null;
  };
}

/** 找出文字里提到了哪些名字。要看很多段文字时只建一次，建表比看一段慢得多。 */
export function mentionFinder(names: Iterable<string>): (text: string) => Set<string> {
  const nameAt = nameFinder(names);
  return (text) => {
    const found = new Set<string>();
    let index = 0;
    while (index < text.length) {
      const name = nameAt(text, index);
      if (name) found.add(name);
      index += name?.length ?? 1;
    }
    return found;
  };
}
export const mentionedNames = (text: string, names: Iterable<string>): Set<string> =>
  mentionFinder(names)(text);
