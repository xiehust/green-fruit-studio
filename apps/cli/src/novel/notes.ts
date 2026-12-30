import type { Chapter, ChapterIndex } from './chapters.ts';

/**
 * 核对笔记：有没有漏读，摘的原话和原文对不对得上。笔记是主人和 agent 都能改的 Markdown，只认两种写法：标题里的
 * “1203–1310 行”，和“原话”那一行里每句前面的“1234 行”。
 */
export interface NotesCheck {
  /** 笔记里没有写到的。 */
  missing: { n: number; title: string; from: number; to: number; characters: number }[];
  quotes: number;
  wrongQuotes: { line: number; quote: string; problem: string }[];
  /** 写着“原话”、有引号，前面却没有认得出的行号，所以没有核对的。 */
  unchecked: string[];
}

const RANGE = /(\d{1,7})\s?[-–—~～至到]\s?(\d{1,7})\s?行/g;
const QUOTE = /(\d{1,7})\s?行[^“「『"\d]{0,8}[“「『"]([^”」』"]{2,300})[”」』"]/g;
const ANY_QUOTE = /[“「『"][^”」』"]{2,300}[”」』"]/g;
/** 新的一章，或者 skill 里教的另外几项。“- 沈砚：“……””是谁说的，还在原话里。 */
const OTHER_ITEM =
  /^\s*(?:#|[-*]\s*\*{0,2}(?:经过|改变|看点|拍法|前后呼应|角色|人物|地点|备注)\*{0,2}\s*[：:])/;
const LINE_MAX_LENGTH = 5000;
/** 原话写的行号，差这么多行以内都算对：一句话可能跨几行。 */
const NEAR = 10;

export function checkNotes(
  book: ChapterIndex,
  notes: readonly string[],
  { from, to }: { from: number; to: number },
): NotesCheck {
  const lines = notes.flatMap((one) => one.split(/\r\n|[\n\r]/));
  const covered = new Uint8Array(book.lines.length + 2);
  for (const line of lines) {
    if (!line.startsWith('#')) continue;
    for (const [, first, last] of line.slice(0, LINE_MAX_LENGTH).matchAll(RANGE)) {
      covered.fill(1, Number(first), Number(last) + 1);
    }
  }
  const missing = book.chapters.flatMap((chapter: Chapter) => {
    const [first, last] = [Math.max(from, chapter.from), Math.min(to, chapter.to)];
    let [start, end, characters] = [0, 0, 0];
    for (let at = first; at <= last; at += 1) {
      const length = book.lines[at - 1]?.replace(/\s/g, '').length ?? 0;
      if (covered[at] || length === 0) continue;
      start ||= at;
      end = at;
      characters += length;
    }
    // 标题那一行有没有算进去都行。
    if (characters <= 40) return [];
    return [{ n: chapter.n, title: chapter.title, from: start, to: end, characters }];
  });

  const search = new Search(book.lines);
  let quotes = 0;
  const wrongQuotes: NotesCheck['wrongQuotes'] = [];
  const unchecked: string[] = [];
  /** “原话：”下面分几行列出来的也算，到下一项为止。 */
  let isQuoting = false;
  for (const line of lines.map((one) => one.slice(0, LINE_MAX_LENGTH))) {
    // 别处的引号只是标出一个词。
    if (line.includes('原话')) isQuoting = true;
    else if (OTHER_ITEM.test(line)) isQuoting = false;
    if (!isQuoting) continue;
    const found = [...line.matchAll(QUOTE)];
    for (const [, at, quote = ''] of found) {
      quotes += 1;
      const problem = search.problemOf(Number(at), quote);
      if (problem) wrongQuotes.push({ line: Number(at), quote, problem });
    }
    if ((line.match(ANY_QUOTE)?.length ?? 0) > found.length)
      unchecked.push(line.trim().slice(0, 100));
  }
  return { missing, quotes, wrongQuotes, unchecked };
}

const lettersOf = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '');

/** 只比字，不比标点和换行，所以原文里一句话断成几行也找得到。 */
class Search {
  readonly #letters: string;
  /** 每一行从第几个字开始。 */
  readonly #starts: number[] = [];

  constructor(lines: readonly string[]) {
    const parts = lines.map(lettersOf);
    let length = 0;
    for (const part of parts) {
      this.#starts.push(length);
      length += part.length;
    }
    this.#letters = parts.join('');
  }

  problemOf(line: number, quote: string): string | null {
    // 中间省掉的写成“……”，两边分开找，先后要对。
    const parts = quote
      .split(/…+|\.{3,}/)
      .map(lettersOf)
      .filter((part) => part !== '');
    const near = this.#starts[Math.max(0, line - 1 - NEAR)] ?? this.#letters.length;
    if (this.#find(parts, near, this.#starts[line + NEAR] ?? this.#letters.length)) return null;
    const at = this.#letters.indexOf(parts[0] ?? '');
    if (at !== -1 && this.#find(parts, at, this.#letters.length)) {
      return `在第 ${this.#lineOf(at)} 行，不是第 ${line} 行`;
    }
    return '原文里没有一模一样的';
  }
  #find(parts: readonly string[], from: number, to: number): boolean {
    let at = from;
    for (const part of parts) {
      const found = this.#letters.slice(at, to).indexOf(part);
      if (found === -1) return false;
      at += found + part.length;
    }
    return true;
  }
  #lineOf(position: number): number {
    let [low, high] = [0, this.#starts.length];
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if ((this.#starts[middle] ?? 0) <= position) low = middle;
      else high = middle;
    }
    return low + 1;
  }
}
