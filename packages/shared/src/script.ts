import { z } from 'zod';
import { textSchema } from './text.ts';

/**
 * 剧本的原文：分集、分段，和按格式能认出来的场次标题、人物表、台词。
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
const HAS_WORD = /[\p{L}\p{N}]/u;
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

/** “第 3 集 重逢”这样的标题。“第三集的票房”“第三集完”不是。 */
export function parseEpisodeHeading(line: string): { number: string; title: string } | null {
  const words = line.trim();
  // 先看长度，再用正则。
  if (words.length > EPISODE_HEADING_MAX_LENGTH) return null;
  const match = EPISODE_HEADING.exec(words);
  if (!match) return null;
  const title = (match[3] ?? '').replace(/^[\s【[《「“*]+|[\s】\]》」”*#]+$/g, '');
  if (/[。！？!?；;]/.test(title) || /^[（(]?(?:完|终|終|结束|結束|end)[）)]?$/i.test(title)) {
    return null;
  }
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
export type SpeechSpan = Span & { tone: string };

/** 内景、外景，或者两边都有。 */
export const SCENE_SETTINGS = ['interior', 'exterior', 'both'] as const;
export type SceneSetting = (typeof SCENE_SETTINGS)[number];
export const SCENE_SETTING_LABELS: Record<SceneSetting, string> = {
  interior: '内景',
  exterior: '外景',
  both: '内外景',
};

export interface SceneHeading {
  location: string;
  time: string;
  setting: SceneSetting | null;
}

export interface ParagraphInfo {
  /**
   * title（集名、剧名）、heading、cast、divider 是格式，不需要镜头；dialogue 是“角色：台词”；其余都是 text。
   */
  kind: 'title' | 'heading' | 'cast' | 'divider' | 'dialogue' | 'text';
  /** 按格式认出来的说话的人。认不出来时为 null。 */
  speaker: string | null;
  offscreen: boolean;
  /** 肯定是台词的部分，只有 dialogue 才有。 */
  speech: SpeechSpan[];
  /** 叙述里引号中的话，很可能是台词。 */
  quotes: Span[];
  heading: SceneHeading | null;
  /** 人物表里的名字。 */
  names: string[];
}

export interface ScriptSource {
  paragraphs: readonly string[];
  infos: readonly ParagraphInfo[];
}

export const readSource = (paragraphs: readonly string[]): ScriptSource => ({
  paragraphs,
  infos: paragraphs.map(readParagraph),
});

/** 需要有镜头，或者由主人标成“不要”的段落。 */
export const needsShot = ({ kind }: ParagraphInfo) => kind === 'dialogue' || kind === 'text';

function readParagraph(text: string): ParagraphInfo {
  const info: ParagraphInfo = {
    kind: 'text',
    speaker: null,
    offscreen: false,
    speech: [],
    quotes: [],
    heading: null,
    names: [],
  };
  if (/^[\s\-=*_~#·•—－＊]{3,}$/.test(text)) return { ...info, kind: 'divider' };
  const heading = readSceneHeading(text);
  if (heading) return { ...info, kind: 'heading', heading };
  if (parseEpisodeHeading(text) || /^[\s#*]*《[^《》]{1,40}》[\s*]*$/.test(text)) {
    return { ...info, kind: 'title' };
  }
  const names = readCastList(text);
  if (names) return { ...info, kind: 'cast', names };
  const dialogue = readDialogue(text);
  if (dialogue) return { ...info, kind: 'dialogue', ...dialogue };
  return { ...info, quotes: findQuotes(text) };
}

const TIMES =
  '(?:次日|当日|當日|翌日|第二天)?(?:日|夜|晨|昏|白天|白日|日间|日間|夜间|夜間|夜里|夜裡|夜晚|晚上|晚|早上|早晨|清晨|凌晨|黎明|拂晓|上午|中午|正午|午后|午後|下午|傍晚|黄昏|黃昏|深夜|午夜|半夜|雨夜|雪夜|雨天|雪天|日景|夜景|DAY|NIGHT|DAWN|DUSK|MORNING|EVENING)';
const INTERIOR = '(?:内景|內景|室内|室內|内|內|INT\\.?)';
const EXTERIOR = '(?:外景|室外|外|EXT\\.?)';
const TIME = new RegExp(`^${TIMES}$`, 'i');
const SETTING = new RegExp(`^(?:(${INTERIOR})?(${EXTERIOR})?|(${EXTERIOR})(${INTERIOR}))$`, 'i');
const TIME_AND_SETTING = new RegExp(
  `^(?:(${TIMES})(${INTERIOR}|${EXTERIOR})|(${INTERIOR}|${EXTERIOR})(${TIMES}))$`,
  'i',
);
/** 1-1、第 1 场、场景一、场景：、第 1 集 第 1 场。 */
const SCENE_NUMBER = new RegExp(
  `^(?:第\\s*${NUMBER}\\s*集[\\s/·-]*)?(?:\\d{1,3}\\s*[-－—–]\\s*\\d{1,3}|第\\s*${NUMBER}\\s*[场場幕]|(?:场景|場景|场次|場次|场|場|SCENE)\\s*[:：]?\\s*(?:${NUMBER})(?:\\s*[-－.．]\\s*\\d+)?|(?:场景|場景|场次|場次)\\s*(?=[:：]))(?=$|[\\s:：.．、,，·/|-])[\\s:：.．、,，·/|-]*`,
  'iu',
);
const LIST_NUMBER = /^\d+[.．、]\s*/;
const LABELLED = /^\s*(时间|時間|地点|地點)\s*[:：]\s*(\S.*?)\s*$/;

/** 场次标题，例如“1-1　旧站台　夜　外”。拿不准的不算，留给模型和主人看，不能悄悄当成标题。 */
function readSceneHeading(line: string): SceneHeading | null {
  if (line.trim().length > 60 || /[。！？!?；;“”"「」…]/.test(line)) return null;
  const labelled = LABELLED.exec(line);
  if (labelled) {
    const [, label = '', value = ''] = labelled;
    return label.startsWith('时') || label.startsWith('時')
      ? { location: '', time: value, setting: null }
      : { location: value, time: '', setting: null };
  }
  const bare = line.trim().replace(/^[\s#*【[]+|[\s*】\]#]+$/g, '');
  const wrapped = /^[\s#*]*[【[]/.test(line);
  const numbered = SCENE_NUMBER.exec(bare)?.[0] ?? '';
  const listed = numbered ? '' : (LIST_NUMBER.exec(bare)?.[0] ?? '');
  const rest = bare.slice(numbered.length + listed.length);

  let [time, setting]: [string, SceneSetting | null] = ['', null];
  let location = null as Span | null;
  let tokens = 0;
  const settingOf = (text: string): SceneSetting | null => {
    const match = SETTING.exec(text);
    if (!match || text === '') return null;
    const inside = match[1] ?? match[4];
    const outside = match[2] ?? match[3];
    return inside && outside ? 'both' : inside ? 'interior' : 'exterior';
  };
  for (const { 0: token, index } of rest.matchAll(/[^\s·・/|｜,，、\-－—–]+/g)) {
    tokens += 1;
    const pair = TIME_AND_SETTING.exec(token);
    const own = settingOf(token);
    if (pair) {
      time ||= pair[1] ?? pair[4] ?? '';
      setting = merge(setting, settingOf(pair[2] ?? pair[3] ?? ''));
    } else if (own) {
      setting = merge(setting, own);
    } else if (TIME.test(token)) {
      time ||= token;
    } else {
      location = { start: location?.start ?? index, end: index + token.length };
    }
  }
  const place = location ? rest.slice(location.start, location.end) : '';
  const sure = numbered !== '' || (place !== '' && tokens <= 6 && setting !== null);
  const likely = place !== '' && tokens <= 6 && time !== '' && (wrapped || listed !== '');
  return sure || likely ? { location: place, time, setting } : null;
}

const merge = (one: SceneSetting | null, other: SceneSetting | null): SceneSetting | null =>
  one && other && one !== other ? 'both' : (other ?? one);

const CAST_LIST =
  /^\s*(?:出场|出場|登场|登場|主要|本场|本場)?(?:人物|角色|人员|人員|演员|演員)表?\s*[:：]\s*(.*)$/;

function readCastList(line: string): string[] | null {
  const match = CAST_LIST.exec(line);
  if (!match) return null;
  // 括号里最多 200 个字：不限的话，一行几千个没有合上的括号要找很久。
  const list = (match[1] ?? '').replace(/[（(][^）)]{0,200}[）)]/g, ' ');
  return list.split(/[\s、，,;；/。]+/).filter((name) => HAS_WORD.test(name));
}

/** 冒号前面是这些词时，不是在说话。 */
const NOT_SPEAKERS = new Set(
  (
    '人物 角色 时间 時間 地点 地點 场景 場景 场次 場次 字幕 音效 音乐 音樂 配乐 配樂 BGM SFX ' +
    '特效 镜头 鏡頭 画面 畫面 备注 備註 注 注意 标题 標題 道具 服装 服裝 转场 轉場 提示 景别 景別 ' +
    '机位 機位 运镜 運鏡 编剧 編劇 导演 導演 作者 剧名 劇名 片名 简介 簡介 梗概 说明 說明 场记 時長 时长'
  ).split(' '),
);
/** “他”“大家”这样的代词，不是名字。 */
export const isPronoun = (name: string) => PRONOUNS.has(name);
const PRONOUNS = new Set(
  '我 你 您 他 她 它 我们 我們 你们 你們 他们 他們 她们 她們 大家'.split(' '),
);
const OFFSCREEN =
  /心声|心聲|内心|內心|心里|心裡|画外|畫外|旁白|独白|獨白|解说|解說|(?:^|[^a-z])(?:o\.?s|v\.?o)(?:$|[^a-z])/i;
/** 旁白之类，不是画面里的人。 */
export const isNarrator = (name: string) => NARRATORS.test(name);
const NARRATORS =
  /^(?:旁白|画外音|畫外音|解说|解說|O\.?S\.?|V\.?O\.?|内心独白|內心獨白|心声|心聲)$/i;
/** “阿栀低声说：”里除了名字以外的部分。 */
const SAYS =
  /(?:[轻輕低小大高冷柔]声|笑着|哭着|忽然|突然)?(?:地)?(?:说道|說道|问道|問道|答道|喊道|叫道|笑道|说|說|问|問|答|喊|叫|道|想)$/;
/** 名字前后的星号是 Markdown 的加粗。 */
const SPEAKER =
  /^\s*(?:[△▲●◆>*_-]+\s*)?([^\s：:，。！？!?、；;“”"「」『』（）()【】[\]《》…—,.*_]{1,16}|[A-Za-z][A-Za-z .'-]{0,30}?)[\s*_]*(?:[（(【[]([^）)】\]]{1,40})[）)】\]][\s*_]*)?[：:][*_]*/;
const ANNOTATION =
  /[\s]*(?:OS|VO|O\.S\.?|V\.O\.?|旁白|心声|心聲|画外音|畫外音|独白|獨白|内心|內心)$/i;
const PARENTHETICAL = /[（(【[]([^（）()【】[\]]{1,40})[）)】\]]/g;

/** “角色（语气）：台词”。冒号后面夹着叙述的，不算整段都是台词。 */
function readDialogue(
  text: string,
): Pick<ParagraphInfo, 'speaker' | 'offscreen' | 'speech'> | null {
  const match = SPEAKER.exec(text);
  if (!match) return null;
  let [prefix, label = '', note = ''] = match;
  if (text.startsWith('//', prefix.length) || /^[\d０-９]+$/.test(label)) return null;
  if (NOT_SPEAKERS.has(label.toUpperCase())) return null;
  if (!NARRATORS.test(label)) {
    const annotation = ANNOTATION.exec(label)?.[0] ?? '';
    label = label.slice(0, label.length - annotation.length).trim();
    note ||= annotation.trim();
  }
  const verb = [...label].length > 1 ? (SAYS.exec(label)?.[0] ?? '') : '';
  const name = label.slice(0, label.length - verb.length);

  const speech = readSpeech(text, prefix.length, note.trim());
  if (!speech) return null;
  return {
    speaker: name === '' || PRONOUNS.has(name) ? null : name,
    offscreen: OFFSCREEN.test(note) || NARRATORS.test(label),
    speech,
  };
}

/**
 * 从 from 开始都是台词。开头、结尾和一句说完之后的括号是动作或语气，不念出来，记成语气；
 * 句子中间的括号是台词的一部分。
 */
function readSpeech(text: string, from: number, note: string): SpeechSpan[] | null {
  const speech: SpeechSpan[] = [];
  let start = from;
  let tone = note;
  const add = (end: number): boolean => {
    const span = trimSpan(text, { start, end });
    if (!span || !HAS_WORD.test(text.slice(span.start, span.end))) return true;
    const inner = unquote(text, span);
    if (!inner) return false;
    speech.push({ ...inner, tone });
    tone = '';
    return true;
  };
  for (const match of text.slice(from).matchAll(PARENTHETICAL)) {
    const at = from + match.index;
    const end = at + match[0].length;
    const before = text.slice(start, at).trimEnd();
    const isAside =
      before === '' || /[。！？!?…，,；;~～”"」』]$/.test(before) || text.slice(end).trim() === '';
    if (!isAside) continue;
    if (!add(at)) return null;
    const last = speech.at(-1);
    const isTrailing = text.slice(end).trim() === '';
    if (isTrailing && last) last.tone ||= match[1]?.trim() ?? '';
    else tone = [tone, match[1]?.trim()].filter(Boolean).join('，');
    start = end;
  }
  if (!add(text.length)) return null;
  return speech.length > 0 ? speech : null;
}

const QUOTE_PAIRS: Record<string, string> = {
  '“': '”',
  '「': '」',
  '『': '』',
  '"': '"',
  '＂': '＂',
};

/** 整段都在一对引号里时去掉引号。引号后面还有叙述时返回 null。 */
function unquote(text: string, span: Span): Span | null {
  const close = QUOTE_PAIRS[text[span.start] ?? ''];
  if (!close) return span;
  const end = text.indexOf(close, span.start + 1);
  if (end === -1 || end >= span.end) return span;
  // “七年前”是什么意思？——引号只是这句话的一部分。
  if (end !== span.end - 1) return /[。！？!?…~～—，,]$/.test(text.slice(0, end)) ? null : span;
  return trimSpan(text, { start: span.start + 1, end });
}

/** 叙述里的引号，只留下像是在说话的：说完带标点，前面是冒号或逗号，或者整段就是它。 */
function findQuotes(text: string): Span[] {
  const quotes: Span[] = [];
  /** 后面已经没有的后引号，不再找，否则一行几千个没有合上的引号要找很久。 */
  const missing = new Set<string>();
  let index = 0;
  while (index < text.length) {
    const close = QUOTE_PAIRS[text[index] ?? ''];
    const end = close && !missing.has(close) ? text.indexOf(close, index + 1) : -1;
    if (end === -1) {
      if (close) missing.add(close);
      index += 1;
      continue;
    }
    const span = trimSpan(text, { start: index + 1, end });
    const words = span ? text.slice(span.start, span.end) : '';
    const before = text.slice(0, index).trimEnd();
    const isWhole = before === '' && text.slice(end + 1).trim() === '';
    if (
      span &&
      HAS_WORD.test(words) &&
      (isWhole || /[：:，,]$/.test(before) || /[。！？!?…~～—，,]$/.test(words))
    ) {
      quotes.push(span);
    }
    index = end + 1;
  }
  return quotes;
}

/** 去掉首尾空白。什么都不剩时返回 null。 */
export function trimSpan(text: string, { start, end }: Span): Span | null {
  const words = text.slice(start, end);
  const trimmed = words.trim();
  if (trimmed === '') return null;
  const from = start + words.indexOf(trimmed);
  return { start: from, end: from + trimmed.length };
}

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

/** 文字里提到了哪些名字。 */
export function mentionedNames(text: string, names: Iterable<string>): Set<string> {
  const nameAt = nameFinder(names);
  const found = new Set<string>();
  let index = 0;
  while (index < text.length) {
    const name = nameAt(text, index);
    if (name) found.add(name);
    index += name?.length ?? 1;
  }
  return found;
}
