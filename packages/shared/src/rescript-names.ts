import { hasWord, type ParagraphShape, type Span, without } from './script.ts';

/**
 * 没有写冒号的称呼：“林晚——你来了。”“林晚“你来了。””。
 *
 * 程序不猜哪些是称呼。原来的台词前面正好是一个认识的名字，后面跟着这种符号，才知道这份剧本这样写；同一段
 * 改过之后，只有写法一样的才算。别的写法里多了名字，只用来提醒主人看。
 */
export interface SpeakerName extends Span {
  /** 从名字开始，到后面的符号为止。 */
  label: string;
}

interface FoundName extends SpeakerName {
  /** 后面的符号，和接着的是不是引号。不像称呼的写法为 null，例如后面是逗号，或者直接接着字。 */
  mark: string | null;
  /** 在一句话的开头。 */
  isFirst: boolean;
}
type NameAt = (text: string, index: number) => string | null;

const isWord = (character: string | undefined) =>
  character !== undefined && /[\p{L}\p{N}]/u.test(character);
const QUOTE = /[“「『"＂‘']/;
/** 名字后面有这些的，是在叫他，或者这句话说完了，不是在写谁说的。冒号另有办法认。 */
const NOT_MARK = /[，,、。！？!?…：:“「『"＂‘'（(]/;
const SENTENCE_END = /[。！？!?…；;”」』"＂’'）)】\]\n]/;

/** 每个字只看一次。 */
function findNames(text: string, nameAt: NameAt): FoundName[] {
  const found: FoundName[] = [];
  let index = 0;
  while (index < text.length) {
    const label = isWord(text[index - 1]) ? null : nameAt(text, index);
    if (label === null) {
      index += 1;
      continue;
    }
    const after = index + label.length;
    const isBoxed = /[【[]/.test(text[index - 1] ?? '') && /[】\]]/.test(text[after] ?? '');
    let end = after;
    while (end < text.length && !isWord(text[end])) {
      const character = text[end] ?? '';
      if (NOT_MARK.test(character) && !(isBoxed && /[：:]/.test(character))) break;
      end += 1;
    }
    const isQuoted = QUOTE.test(text[end] ?? '');
    const next = text[end];
    // 停在了逗号、句号或冒号上。
    const isStopped = next === undefined || !(isWord(next) || isQuoted || /[（(]/.test(next));
    const sign = text.slice(after, end).replace(/\s+/g, ' ');
    const kind = sign.trim() || sign;
    const start = isBoxed ? index - 1 : index;
    let before = start - 1;
    while (before >= 0 && /[\s*_]/.test(text[before] ?? '')) before -= 1;
    found.push({
      ...{ label, start, end },
      mark: isStopped || (kind === '' && !isQuoted) ? null : `${kind}${isQuoted ? '“' : ''}`,
      isFirst:
        before < 0 ||
        SENTENCE_END.test(text[before] ?? '') ||
        /\n/.test(text.slice(before + 1, start)),
    });
    index = Math.max(end, index + 1);
  }
  return found;
}

export class SpeakerNames {
  readonly #nameAt: NameAt;

  constructor(nameAt: NameAt) {
    this.#nameAt = nameAt;
  }

  /** 旧的一段里，台词前面用的是哪几种写法。lines 按先后排好。 */
  marksOf(text: string, shape: ParagraphShape, lines: readonly Span[]): ReadonlySet<string> {
    const names = findNames(text, this.#nameAt).filter(({ isFirst, mark }) => isFirst && mark);
    const marks = new Set<string>();
    let from = 0;
    for (const line of lines) {
      const name = names.findLast((one) => one.start >= from && one.end <= line.start);
      if (name?.mark && isBeside(text, shape, name.end, line.start)) marks.add(name.mark);
      from = line.end;
    }
    return marks;
  }

  /** 用这几种写法写的称呼。引号里的是别人话里提到的。 */
  withMarks(text: string, { quotes }: ParagraphShape, marks: ReadonlySet<string>): SpeakerName[] {
    if (marks.size === 0) return [];
    return findNames(text, this.#nameAt).filter(
      (one) =>
        one.isFirst &&
        one.mark !== null &&
        marks.has(one.mark) &&
        !quotes.some((quote) => quote.start <= one.start && one.start < quote.end),
    );
  }

  /** 像在写谁说话的地方有几处，不管这份剧本是不是这样写。空格隔开的不算。 */
  countLabels = (text: string): number =>
    findNames(text, this.#nameAt).filter(({ mark }) => mark !== null && mark !== ' ').length;

  /** 一句台词里，前面断开了的名字有几个。多了的，可能把下一个人的称呼带了进来。 */
  countBreaks = (text: string): number =>
    findNames(text, this.#nameAt).filter(({ mark, isFirst }) => isFirst || mark !== null).length;

  /** 最先提到的是谁。 */
  first(text: string): string | null {
    for (let index = 0; index < text.length; index += 1) {
      const name = this.#nameAt(text, index);
      if (name) return name;
    }
    return null;
  }
}

/** 中间只有符号和括号。 */
export function isBeside(text: string, { asides }: ParagraphShape, from: number, to: number) {
  const inside = asides.filter((one) => one.start >= from && one.end <= to);
  return !without([{ start: from, end: to }], inside).some(({ start, end }) =>
    hasWord(text.slice(start, end)),
  );
}
