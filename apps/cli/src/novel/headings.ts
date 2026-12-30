/**
 * 认出哪几行是章节标题。只看写法和编号的先后，不看讲了什么，同一份文字每次认出来的都一样。
 *
 * 卷、章、节按从粗到细的层次挑一种当“章”，借鉴自 drama-skills 的 novel_index.py（MIT，见
 * docs/adr/0027-novels-are-adapted-by-the-agent.md），规则和代码是另写的。
 */
export interface Heading {
  /** 第几行，从 0 开始。 */
  line: number;
  /** 去掉两头符号的这一行。 */
  title: string;
  /** 第几章。楔子、番外这类没有。 */
  number: number | null;
  /** 章、回、Chapter……没有编号的是 special。 */
  unit: string;
  /** 像是正文里的一句话，编号正好接得上才算。 */
  isWeak: boolean;
}

/** 标题最多这么长。更长的不用正则去看。 */
const HEADING_MAX_LENGTH = 60;
/** 从粗到细。 */
const LAYERS = '部卷册季编篇集章回话折出幕节';
/** 繁体的当成同一种。 */
const SIMPLIFIED: Record<string, string> = { 冊: '册', 編: '编', 話: '话', 齣: '出', 節: '节' };
const UNITS = LAYERS + Object.keys(SIMPLIFIED).join('');
const NUMBER = '[\\d０-９零〇○一二三四五六七八九十百千两兩]{1,9}';
/** 第 1.5 章，多半是补写的一章。 */
const NUMBERED = new RegExp(`^第\\s?(\\d{1,5}[.．]\\d|${NUMBER})\\s?([${UNITS}])(.*)$`);
/** 卷一、卷之三。 */
const VOLUME_FIRST = new RegExp(`^卷[之第]?\\s?(${NUMBER})(?=$|[\\s:：.．、·])(.*)$`);
const ENGLISH =
  /^chapter\s+(\d{1,4}|[ivxlc]{1,8}|[a-z]+(?:[\s-][a-z]+)?)(?=$|[\s:：.．、·—–-])(.*)$/i;
const SPECIAL =
  /^(?:序章?|序言|序幕|自序|楔子|引子|引言|前言|尾声|尾聲|终章|終章|后记|後記|跋|大结局|大結局|幕间|幕間|间章|間章|(?:上架|完本|完结|新书)感言|番外.{0,24}|prologue|epilogue)(?:[\s:：·].{0,30})?$/i;
const HALF_VOLUME = /^[上中下](?:部|卷|册|冊|篇)(?:$|[\s:：·].{0,30}$)/;

/** 后面接着这些字时是另一个词：第三集团、第二节课、第一回合。 */
const OTHER_WORDS: Record<string, RegExp> = {
  部: /^[分队隊门門手]/,
  卷: /^[子入]/,
  季: /^[度节節军軍]/,
  编: /^[辑队号制]/,
  篇: /^[文幅]/,
  集: /^[团團市合体體]/,
  章: /^[节節]/,
  回: /^[合头頭]/,
  话: /^[音题題]/,
  折: /^扣/,
  出: /^[现現]/,
  幕: /^[布后後僚]/,
  节: /^[课課目车車日奏]/,
};
/** “第三章里，他写道”“第一章完”。 */
const RUNS_ON =
  /^(?:[的里裡中是就讲講写寫说說和与與，。、；]|之[后後前]|以[后後前]|[开開]始|[结結]束|[末完终終](?:$|[\s）)！!。]))/;
const FINISHED = /^[\s（(]*(?:本[章回集])?(?:完|终|終|结束|結束|end)[\s）)！!。]*$/i;

/** 去掉两头的“#”“【】”“《》”和空白。 */
const bare = (line: string) =>
  line.replace(/^[\s#*=【〖《「[（(—-]+/, '').replace(/[\s#*=】〗》」\]—-]+$/, '');
/** 章节号前面常有的：正文、《书名》、卷名。 */
const PREFIX = /^(?:正文|VIP章节|VIP|《[^《》]{1,20}》|[^\s第，。！？]{1,15})\s+(?=第)/i;

const DIGITS: Record<string, number> = { 〇: 0, '○': 0, 两: 2, 兩: 2 };
for (const [value, digit] of [...'零一二三四五六七八九'].entries()) DIGITS[digit] = value;
const WEIGHTS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

export function toNumber(text: string): number {
  const plain = text.normalize('NFKC');
  if (/^[\d.]+$/.test(plain)) return Number(plain);
  // “一二〇”是一位一位写的。
  if (!/[十百千]/.test(plain)) return [...plain].reduce((sum, one) => sum * 10 + digitOf(one), 0);
  let total = 0;
  let digit: number | null = null;
  for (const one of plain) {
    const weight = WEIGHTS[one];
    if (weight === undefined) digit = digitOf(one);
    else {
      total += (digit ?? 1) * weight;
      digit = null;
    }
  }
  return total + (digit ?? 0);
}
const digitOf = (one: string) => DIGITS[one] ?? Number(one);

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };
const ONES =
  'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');

/** 12、XII、Twelve、Twenty-One。不认识的返回 null。 */
function englishNumber(text: string): number | null {
  if (/^\d+$/.test(text)) return Number(text);
  const word = text.toLowerCase();
  if (/^[ivxlc]+$/.test(word)) {
    const values = [...word].map((one) => ROMAN[one] ?? 0);
    return values.reduce(
      (sum, value, index) => sum + (value < (values[index + 1] ?? 0) ? -value : value),
      0,
    );
  }
  const [first = '', second] = word.split(/[\s-]/);
  const one = ONES.indexOf(first) + 1;
  if (one > 0) return second === undefined ? one : null;
  const ten = TENS.indexOf(first);
  if (ten === -1) return null;
  const rest = second === undefined ? 0 : ONES.indexOf(second) + 1;
  return second !== undefined && (rest === 0 || rest > 9) ? null : (ten + 2) * 10 + rest;
}

/** 一行里的标题。“第一卷 风起 第一章 少年”里有两个。 */
export function parseHeading(text: string, line: number): Heading[] {
  if (text.length > HEADING_MAX_LENGTH * 2) return [];
  const title = bare(text);
  if (title === '' || title.length > HEADING_MAX_LENGTH) return [];
  if (SPECIAL.test(title)) return [{ line, title, number: null, unit: 'special', isWeak: false }];
  if (HALF_VOLUME.test(title)) {
    return [
      { line, title, number: '上中下'.indexOf(title.charAt(0)) + 1, unit: '卷', isWeak: false },
    ];
  }
  const english = ENGLISH.exec(title);
  if (english) {
    const number = englishNumber(english[1] ?? '');
    return number === null ? [] : [{ line, title, number, unit: 'Chapter', isWeak: false }];
  }
  const volume = VOLUME_FIRST.exec(title);
  if (volume) {
    const own = { line, title, number: toNumber(volume[1] ?? ''), unit: '卷', isWeak: false };
    return withInner(own, volume[2] ?? '');
  }
  const start = PREFIX.exec(title)?.[0].length ?? 0;
  const match = NUMBERED.exec(title.slice(start));
  if (!match) return [];
  const [, number = '', written = '', rest = ''] = match;
  const unit = SIMPLIFIED[written] ?? written;
  if (OTHER_WORDS[unit]?.test(rest) || FINISHED.test(rest)) return [];
  // 名字和“第几章”之间隔开了的，再长也是标题。
  const isLong = title.length > 40 && !/^[\s:：、]/.test(rest);
  const isWeak = RUNS_ON.test(rest) || /[。；;，,]$/.test(rest) || isLong;
  return withInner({ line, title, number: toNumber(number), unit, isWeak }, rest);
}

/** 标题后面还有一个更细的，例如卷名后面跟着章名。 */
function withInner(heading: Heading, rest: string): Heading[] {
  const at = rest.search(/[\s:：·]第/);
  const match = at === -1 ? null : NUMBERED.exec(rest.slice(at + 1));
  const [inner = '', number = '', written = '', after = ''] = match ?? [];
  const unit = SIMPLIFIED[written] ?? written;
  if (!match || layerOf(unit) <= layerOf(heading.unit) || OTHER_WORDS[unit]?.test(after)) {
    return [heading];
  }
  const title = heading.title.slice(0, heading.title.length - inner.length).trim();
  return [
    { ...heading, title },
    { line: heading.line, title: inner, number: toNumber(number), unit, isWeak: false },
  ];
}

/** 数越小越粗。英文的和章一样。 */
export const layerOf = (unit: string) => LAYERS.indexOf(unit === 'Chapter' ? '章' : unit);

/** 单独一行的“一”“12”“（三）”。 */
const LONE_NUMBER = new RegExp(`^[（(【]?\\s?(${NUMBER})\\s?[)）】.．、]?$`);
/** “12、借刀”“三 重逢”。 */
const NUMBERED_TITLE = new RegExp(`^(${NUMBER})\\s?[、.．:：\\s]\\s?(\\S[^。！？!?；;]{0,30})$`);

/** 没有“第几章”时，只有编号的行。isLone：这一行只有编号。 */
export function parseBareNumber(text: string, line: number, isLone: boolean): Heading | null {
  if (text.length > HEADING_MAX_LENGTH) return null;
  const title = text.replace(/^[\s#*]+|[\s#*]+$/g, '');
  const match = (isLone ? LONE_NUMBER : NUMBERED_TITLE).exec(title);
  if (!match) return null;
  return { line, title, number: toNumber(match[1] ?? ''), unit: '', isWeak: false };
}

/** Markdown 的标题，unit 是有几个“#”。 */
export function parseMarkdown(text: string, line: number): Heading | null {
  const match = text.length <= HEADING_MAX_LENGTH * 2 ? /^(#{1,6})\s(.*)$/.exec(text) : null;
  const title = match?.[2]?.trim();
  return title ? { line, title, number: null, unit: match?.[1] ?? '', isWeak: false } : null;
}
