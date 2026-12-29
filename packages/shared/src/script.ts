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
  // “第1集 重生归来！”是标题：感叹号和问号可以有，但只能在最后。句号说明是一句叙述。
  const isSentence = /[。；;]|[！？!?](?![！？!?]*$)/.test(title);
  if (isSentence || /^[（(]?(?:完|终|終|结束|結束|end)[）)]?[！!。]?$/i.test(title)) return null;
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
/** 一句台词，以及按格式认出来的说话的人。 */
export interface SpeechSpan extends Span {
  tone: string;
  /** 不知道是谁时为 null。 */
  speaker: string | null;
  /** 冒号前面的原样，例如“林晚看着顾北辰”。没有时为空。 */
  label: string;
  offscreen: boolean;
  /** 有没有把握是这个人：他在人物表里，或者不止一次这样说话。没有把握时以模型的回答为准。 */
  sure: boolean;
}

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
   * title（集名、剧名）、heading、cast、divider 是格式，不需要镜头；dialogue 是“角色：台词”；
   * 其余都是 text。拿不准的一律当作 text，由模型决定，并且列出来让主人看。
   */
  kind: 'title' | 'heading' | 'cast' | 'divider' | 'dialogue' | 'text';
  /** 肯定是台词的部分。 */
  speech: SpeechSpan[];
  /** 很可能是台词的部分：叙述里的引号，和冒号后面的话。没有人念时问一次。 */
  maybe: SpeechSpan[];
  /** 一行里好像有几个人在说话，但拿不准从哪里分开。 */
  mixed: boolean;
  heading: SceneHeading | null;
  /** 人物表里的名字。 */
  names: string[];
}

export interface ScriptSource {
  paragraphs: readonly string[];
  infos: readonly ParagraphInfo[];
}

/** 逐段认出格式。说话的人要看过整集才分得清，所以先找出名字，再认一遍。 */
export function readSource(paragraphs: readonly string[]): ScriptSource {
  const names = collectNames(paragraphs);
  return { paragraphs, infos: paragraphs.map((text) => readParagraph(text, names)) };
}

/** 需要有镜头，或者由主人标成“不要”的段落。 */
export const needsShot = ({ kind }: ParagraphInfo) => kind === 'dialogue' || kind === 'text';

const PLAIN: ParagraphInfo = {
  kind: 'text',
  speech: [],
  maybe: [],
  mixed: false,
  heading: null,
  names: [],
};

/** 场次标题、人物表这类格式。不是时返回 null。 */
function readFormat(text: string): ParagraphInfo | null {
  if (/^[\s\-=*_~#·•—－＊]{3,}$/.test(text)) return { ...PLAIN, kind: 'divider' };
  const heading = readSceneHeading(text);
  if (heading) return { ...PLAIN, kind: 'heading', heading };
  if (parseEpisodeHeading(text) || /^[\s#*]*《[^《》]{1,40}》[\s*]*$/.test(text)) {
    return { ...PLAIN, kind: 'title' };
  }
  const names = readCastList(text);
  return names && { ...PLAIN, kind: 'cast', names };
}

const readParagraph = (text: string, names: KnownNames): ParagraphInfo =>
  readFormat(text) ?? { ...PLAIN, ...readSpoken(text, names) };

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
/** “2-3 个黑衣人”是数量，不是第 2 集第 3 场。 */
const COUNTED =
  /^\d+\s*[-－—–]\s*\d+\s*(?:个|個|名|人|位|天|年|岁|歲|点|點|分钟|分鐘|秒|米|次|只|隻|辆|輛|把|张|張|杯|群|对|對)(?=\S)/;
/** 全由表示时间和天气的字组成，例如“三年前”“雨夜”。“晚上八点整的钟声敲响”不是。 */
const IS_TIME =
  /^[\d\s:：~～\-日夜晨昏晚早午点點年月前后後时時分半上中下清凌深傍黄黃黎明一二三四五六七八九十两兩整当當次第天的周星期春夏秋冬季雨雪晴阴陰至到]+$/;
/** 有这些字的多半是一句话，不是地点的名称，也不是人名。 */
const ACTION =
  /[着著了地得到向对對看望盯瞪笑哭怒吼叫喊说說问問答道想咬拍坐走转轉回摇搖挥揮推拉抬指叹嘆握扑撲跑冲沖跪抱擦皱皺愣惊驚激颤顫抖不没沒突忽赶趕急耐烦煩哼骂罵吓嚇]|(?<![车車油网網])站(?![台臺口长長牌点點])/;

/** 场次标题，例如“1-1　旧站台　夜　外”。拿不准的不算，留给模型和主人看，不能悄悄当成标题。 */
function readSceneHeading(line: string): SceneHeading | null {
  if (line.trim().length > 60 || /[。！？!?；;“”"「」…]/.test(line)) return null;
  const labelled = LABELLED.exec(line);
  if (labelled) {
    const [, label = '', value = ''] = labelled;
    // “时间：不多了，快走”是在说话。
    if (/[，,]/.test(value) || value.length > 12) return null;
    if (/^[时時]/.test(label)) {
      return IS_TIME.test(value) ? { location: '', time: value, setting: null } : null;
    }
    return ACTION.test(value) ? null : { location: value, time: '', setting: null };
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
  for (const { 0: token, index } of rest.matchAll(/[^\s·・/|｜,，、\-－—–（）()]+/g)) {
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
  // 地点里带着括号时，例如“旧站台（七年前）”，右边的括号也要。
  const words = location ? rest.slice(location.start, location.end) : '';
  const isOpen = /[（(][^）)]*$/.test(words);
  const place = location && isOpen ? rest.slice(location.start, location.end + 1) : words;
  const hasFacts = time !== '' || setting !== null;
  if (!hasFacts && COUNTED.test(bare)) return null;
  // 编号后面跟着一句话时，是叙述，例如“第二场 大雨里，陆沉跪在门外”。
  const isName = hasFacts
    ? place.length <= 6 ||
      (numbered !== '' && time !== '' && setting !== null
        ? !/[着著了，,]/.test(place)
        : !ACTION.test(place) && !/[，,]/.test(place))
    : place.length <= 12 && !ACTION.test(place) && !/[，,]/.test(rest);
  if (!isName || tokens > 6) return null;
  const sure = numbered !== '' || (place !== '' && setting !== null);
  const likely = place !== '' && time !== '' && (wrapped || listed !== '');
  return sure || likely ? { location: place, time, setting } : null;
}

const merge = (one: SceneSetting | null, other: SceneSetting | null): SceneSetting | null =>
  one && other && one !== other ? 'both' : (other ?? one);

const CAST_LIST =
  /^\s*(?:出场|出場|登场|登場|主要|本场|本場)?(?:人物|角色|人员|人員|演员|演員)表?\s*[:：]\s*(.*)$/;

/** “人物：阿栀、陆沉”。“演员：导演，她流血了！”是在说话，不是人物表。 */
function readCastList(line: string): string[] | null {
  const match = CAST_LIST.exec(line);
  if (!match || /[。！？!?…“”"]/.test(match[1] ?? '')) return null;
  // 括号里最多 200 个字：不限的话，一行几千个没有合上的括号要找很久。
  const list = (match[1] ?? '').replace(/[（(][^）)]{0,200}[）)]/g, ' ');
  const names = list.split(/[\s、，,;；/]+/).filter((name) => HAS_WORD.test(name));
  return names.every((name) => name.length <= 12) ? names : null;
}

/** 冒号前面以这些词结尾时，后面是画面或说明，不是台词。 */
const NOT_SPEAKERS =
  /(?:人物|时间|時間|地点|地點|场景|場景|场次|場次|字幕|音效|音乐|音樂|配乐|配樂|BGM|SFX|特效|画面|畫面|标题|標題|服装|服裝|转场|轉場|景别|景別|机位|機位|运镜|運鏡|剧名|劇名|片名|简介|簡介|梗概|说明|說明|时长|時長|大?特写|大?特寫|近景|中景|中近景|全景|大?远景|大?遠景|空镜|空鏡|空景|俯拍|仰拍|航拍|推镜|推鏡|拉镜|拉鏡|摇镜|搖鏡|跟拍|慢镜头?|慢鏡頭?|(?:镜头|鏡頭|分镜|分鏡)\s*[\d０-９一二三四五六七八九十]*|闪回|閃回|回忆|回憶|插入|定格|黑屏|短信|微信|屏幕|熒幕|来电显示|來電顯示|来电|來電|日历|日曆|牌匾|标语|標語|标牌|纸条|紙條|信上写着?|HTTPS?)$/i;
/** 这些词可能是说明，也可能就是说话的人，例如片场戏里的“导演”。拿不准，所以会问。 */
const MAYBE_SPEAKERS =
  /^(?:人|弹幕|彈幕|角色|演员|演員|导演|導演|编剧|編劇|作者|提示|备注|備註|注|注意|道具|场记|場記)$/;
/** “他”“大家”这样的代词，不是名字。 */
export const isPronoun = (name: string) => PRONOUNS.has(name);
const PRONOUNS = new Set(
  '我 你 您 他 她 它 我们 我們 你们 你們 他们 他們 她们 她們 大家'.split(' '),
);
const OFFSCREEN =
  /心声|心聲|内心|內心|心里|心裡|心想|画外|畫外|旁白|独白|獨白|解说|解說|(?:^|[^a-z])(?:o\.?s|v\.?o|o\.?c)(?:$|[^a-z])/i;
/** 旁白之类，不是画面里的人。 */
export const isNarrator = (name: string) => NARRATORS.test(name);
const NARRATORS =
  /^(?:旁白|画外音|畫外音|解说|解說|O\.?S\.?|V\.?O\.?|内心独白|內心獨白|心声|心聲)$/i;
/** “阿栀低声说：”里除了名字以外的部分。 */
const SAYS =
  /(?:[轻輕低小大高冷柔]声|笑着|哭着|忽然|突然)?(?:地)?(?:说道|說道|问道|問道|答道|喊道|叫道|笑道|怒道|说|說|问|問|答|喊|叫|道|想)$/;
const ANNOTATION =
  /\s*(?:OS|VO|O\.S\.?|V\.O\.?|旁白|心声|心聲|画外音|畫外音|(?:内心|內心)(?:独白|獨白)?|独白|獨白)$/i;
const PARENTHETICAL = /[（(【[]([^（）()【】[\]]{1,40})[）)】\]]/g;

/** 开头的符号、编号和括号，例如“△”“1. ”“（推门而入）”“【特写】”。 */
const LEAD =
  /^\s*(?:[△▲●◆>*_-]+\s*)?(?:\d{1,3}[.．、)]\s*)?((?:[（(【[][^（）()【】[\]：:]{1,40}[）)】\]]\s*)*)[*_]*/;
/** 冒号前面的部分，后面可以跟一个括号。 */
const HEAD =
  /^([^：:。！？!?；;“”"「」『』（）()【】[\]《》…]{1,24})(?:[（(【[]([^）)】\]]{1,40})[）)】\]][\s*_]*)?[：:][*_]*/;
/** 一句说完之后，又出现“称呼：”。 */
const INNER =
  /(?<=[。！？!?…”"」』）)~～\s])([^\s：:，。！？!?、；;“”"「」『』（）()【】[\]《》…—,.*_]{1,8})(?:[（(]([^）)]{1,40})[）)])?[：:]/g;

/** 整集里出现过的称呼。 */
interface KnownNames {
  /** 在人物表里，或者不止一次用它说话。 */
  sure: ReadonlySet<string>;
  /** 加上从“林晚看着顾北辰”“林晚笑道”的共同开头猜出来的，长的在前。 */
  all: readonly string[];
}

/** 像一个称呼：不长，里面没有动作。 */
const isCleanName = (name: string) =>
  /^[A-Za-z][A-Za-z .'-]{0,30}$/.test(name) ||
  (/^[^\s，,、/／]{1,8}$/.test(name) &&
    HAS_WORD.test(name) &&
    !/^[\d０-９]+$/.test(name) &&
    ([...name].length <= 2 || ([...name].length <= 6 && !ACTION.test(name))));

const startPairs = (text: string, name: string) => {
  const rest = text.slice(name.length);
  return text.startsWith(name) && (rest === '' || /^[\s，,]/.test(rest) || ACTION.test(rest));
};

function collectNames(paragraphs: readonly string[]): KnownNames {
  const sure = new Set<string>();
  const counts = new Map<string, number>();
  const count = (head: string) => {
    if (head && !NOT_SPEAKERS.test(head) && !PRONOUNS.has(head)) {
      counts.set(head, (counts.get(head) ?? 0) + 1);
    }
  };
  for (const text of paragraphs) {
    const format = readFormat(text);
    for (const name of format?.names ?? []) sure.add(name);
    if (format) continue;
    const spaced = readSpacedHead(text);
    const head = readHead(text) ?? spaced;
    if (head) count(head.name);
    for (const { 1: label = '', index } of text.matchAll(INNER)) {
      if (index >= (head?.end ?? 0)) count(label);
    }
  }
  const heads = [...counts.keys()].slice(0, 300);
  const guessed = new Set(heads.filter(isCleanName));
  for (const [index, one] of heads.entries()) {
    for (const other of heads.slice(index + 1)) {
      let length = 0;
      while (length < one.length && one[length] === other[length]) length += 1;
      const common = one.slice(0, length);
      if ([...common].length < 2 || !isCleanName(common)) continue;
      if (startPairs(one, common) && startPairs(other, common)) guessed.add(common);
    }
  }
  // “林晚冷”其实是“林晚”加上动作。
  const names = [...new Set([...sure, ...guessed])];
  const isExtended = (name: string) =>
    !sure.has(name) && names.some((one) => one !== name && startPairs(name, one));
  const all = names.filter((name) => !isExtended(name)).sort((a, b) => b.length - a.length);
  for (const name of all) if ((counts.get(name) ?? 0) > 1) sure.add(name);
  return { sure, all };
}

interface Head {
  /** 去掉括号和 OS 之后，冒号前面的部分。 */
  name: string;
  notes: string[];
  /** 台词从哪里开始。 */
  end: number;
}

const splitAnnotation = (head: string): [string, string] => {
  if (NARRATORS.test(head)) return [head, ''];
  const annotation = ANNOTATION.exec(head)?.[0] ?? '';
  return [head.slice(0, head.length - annotation.length).trim(), annotation.trim()];
};

/** 一行开头的“称呼（语气）：”。冒号只用来写时间或网址的不算。 */
function readHead(text: string): Head | null {
  const lead = LEAD.exec(text);
  const from = lead?.[0].length ?? 0;
  const match = HEAD.exec(text.slice(from));
  if (!match) return null;
  const end = from + match[0].length;
  const head = (match[1] ?? '').replace(/[\s*_]+$/, '');
  if (text.startsWith('//', end) || (/\d$/.test(head) && /^\d/.test(text.slice(end)))) return null;
  const [name, annotation] = splitAnnotation(head);
  const before = [...(lead?.[1] ?? '').matchAll(PARENTHETICAL)].map((one) => one[1]?.trim() ?? '');
  const notes = [...before, match[2]?.trim() ?? '', annotation].filter(
    (note) => note !== '' && !NOT_SPEAKERS.test(note),
  );
  return { name, notes, end };
}

/** “小满　　哥，你真要走啊？”：用全角空格或制表符代替冒号。 */
function readSpacedHead(text: string): Head | null {
  const match =
    /^([^\s：:，。！？!?、；;“”"「」『』（）()【】[\]《》…—,.*_]{1,6})(?:\u3000|\t| {2,})\s*(?=\S)/.exec(
      text,
    );
  const name = match?.[1] ?? '';
  return match && isCleanName(name) ? { name, notes: [], end: match[0].length } : null;
}

/** 认出这一段里的台词，以及各是谁说的。 */
function readSpoken(
  text: string,
  names: KnownNames,
): Partial<Pick<ParagraphInfo, 'kind' | 'speech' | 'maybe' | 'mixed'>> {
  const quotes = (speaker: string | null, label: string): SpeechSpan[] =>
    findQuotes(text).map((span) => ({
      ...span,
      tone: '',
      speaker,
      label,
      offscreen: false,
      sure: speaker !== null && names.sure.has(speaker),
    }));
  const head = readHead(text);
  const cuts = findCuts(text, head?.end ?? 0, names);
  if (!head) return readWithoutHead(text, names, cuts, quotes(null, ''));
  if (NOT_SPEAKERS.test(head.name)) return readWithoutHead(text, names, cuts, quotes(null, ''));

  const who = resolveSpeaker(head, names);
  const starts = [{ ...who, notes: head.notes, from: head.end }, ...cuts.map(toStart)];
  const spans: SpeechSpan[] = [];
  for (const [index, start] of starts.entries()) {
    const to = cuts[index]?.at ?? text.length;
    const own = readSpeech(text, { from: start.from, to }, start);
    // 引号后面还有叙述，例如“陆沉：“走吧。”他转身离开。”
    if (!own) return { maybe: quotes(cuts.length > 0 ? null : who.speaker, head.name) };
    spans.push(...own);
  }
  if (spans.length === 0) return {};
  const mixed = cuts.some((cut) => !cut.known);
  // “林小雨：25岁，女主，设计师”是人物介绍。
  const isIntroduction =
    /^\s*\d{1,3}\s*[岁歲]/.test(text.slice(head.end)) || /\d\s*[岁歲]/.test(head.notes.join());
  const certain = who.certain && !mixed && !isIntroduction;
  if (!certain && !mixed && !who.isName) {
    // “手机屏幕亮着：3 missed calls”，不知道是不是在说话。
    const quoted = quotes(null, '');
    return { maybe: quoted.length > 0 ? quoted : spans };
  }
  return certain
    ? { kind: 'dialogue', speech: spans }
    : { kind: 'dialogue', maybe: spans.map((span) => ({ ...span, sure: false })), mixed };
}

/** 不是以“称呼：”开头的：中间夹着台词，用空格代替冒号，或者只有引号。 */
function readWithoutHead(
  text: string,
  names: KnownNames,
  cuts: Cut[],
  quotes: SpeechSpan[],
): Partial<Pick<ParagraphInfo, 'kind' | 'speech' | 'maybe' | 'mixed'>> {
  if (cuts.some((cut) => cut.known)) {
    const spans = cuts.flatMap((cut, index) => {
      const to = cuts[index + 1]?.at ?? text.length;
      return readSpeech(text, { from: cut.end, to }, toStart(cut)) ?? [];
    });
    return cuts.every((cut) => cut.known) ? { speech: spans } : { maybe: spans, mixed: true };
  }
  const spaced = readSpacedHead(text);
  if (spaced) {
    const who = resolveSpeaker(spaced, names);
    const spans = readSpeech(text, { from: spaced.end, to: text.length }, { ...who, notes: [] });
    if (spans) {
      return who.sure ? { kind: 'dialogue', speech: spans } : { maybe: spans };
    }
  }
  // “（旁白）三年前……”
  const lead = LEAD.exec(text);
  const note = [...(lead?.[1] ?? '').matchAll(PARENTHETICAL)].map((one) => one[1]?.trim() ?? '');
  const narrator = note.find((one) => NARRATORS.test(one));
  if (narrator && lead) {
    const start = { speaker: narrator, label: narrator, sure: false, notes: [] };
    return { maybe: readSpeech(text, { from: lead[0].length, to: text.length }, start) ?? [] };
  }
  return { maybe: quotes };
}

interface Cut {
  at: number;
  end: number;
  label: string;
  note: string;
  /** 这个称呼在别处也出现过，肯定是换了一个人说话。 */
  known: boolean;
}
const toStart = ({ label, note, known, end }: Cut) => ({
  speaker: label,
  label,
  sure: known,
  notes: note ? [note] : [],
  from: end,
});

/** 一行里从哪里开始换人说话。“时间：八点。地点：码头。”不算。 */
function findCuts(text: string, from: number, names: KnownNames): Cut[] {
  return [...text.matchAll(INNER)].flatMap((match) => {
    const { 1: label = '', 2: note = '', index } = match;
    if (index < from || NOT_SPEAKERS.test(label) || PRONOUNS.has(label)) return [];
    const known = names.sure.has(label);
    if (!known && !(isCleanName(label) && [...label].length <= 4)) return [];
    return [{ at: index, end: index + match[0].length, label, note, known }];
  });
}

/** 冒号前面的部分说的是谁。“林晚看着顾北辰”是林晚，其余算语气。 */
function resolveSpeaker({ name: head }: Head, names: KnownNames) {
  const label = head;
  const result = (speaker: string | null, rest = '') => ({
    speaker,
    label,
    rest,
    sure: speaker !== null && names.sure.has(speaker),
    /** 冒号前面像一个称呼，或者认得出是谁。 */
    isName: true,
    /** 肯定是在说话。 */
    certain: true,
  });
  // “林小雨、陆沉：住手！”是几个人一起说的。
  const isGroup = /[、/／]|[^和与與及]{2,}[和与與及][^和与與及]{2,}/.test(head);
  if (names.sure.has(head) || NARRATORS.test(head)) return result(head);
  if (MAYBE_SPEAKERS.test(head) || isGroup) return { ...result(null), certain: false };
  const known = names.all.find((name) => name !== head && startPairs(head, name));
  if (known) {
    const rest = head.slice(known.length).replace(/^[\s，,]+/, '');
    // “小助理探头进来，手机屏幕亮着：”冒号前面是一句叙述，不一定是他在说话。
    const certain = !/[，,]/.test(head) || SAYS.test(head);
    // 语气里写别人的名字，会被当成那个人也出场。
    const mentionsOther = names.all.some((name) => name !== known && rest.includes(name));
    const tone = mentionsOther ? '' : rest.replace(SAYS, '') || rest;
    return { ...result(known, tone), certain, isName: certain };
  }
  const said = [...head].length > 1 ? head.replace(SAYS, '') : head;
  // “林小雨冷冷道”去掉“道”之后，还剩修饰的字。
  const bare =
    said !== head && [...said].length > 2
      ? said.replace(/(?<=..)[冷怒轻輕苦低微忙连連悄淡急]+$/, '')
      : said;
  if (bare === '' || PRONOUNS.has(bare)) return result(null);
  if (isCleanName(bare)) return result(bare);
  return { ...result(null), isName: false, certain: false };
}

/**
 * from 到 to 之间都是台词。开头、结尾和一句说完之后的括号是动作或语气，不念出来，记成语气；
 * 句子中间的括号是台词的一部分。引号后面还有叙述时返回 null。
 */
function readSpeech(
  text: string,
  { from, to }: { from: number; to: number },
  who: { speaker: string | null; label: string; sure: boolean; notes: string[]; rest?: string },
): SpeechSpan[] | null {
  const speech: SpeechSpan[] = [];
  const note = who.notes.join('，');
  const { speaker, label, sure, rest = '' } = who;
  const offscreen =
    OFFSCREEN.test(note.normalize('NFKC')) || (speaker !== null && NARRATORS.test(speaker));
  let start = from;
  let tone = [rest, note].filter(Boolean).join('，');
  const add = (end: number): boolean => {
    const span = trimSpan(text, { start, end });
    if (!span || !HAS_WORD.test(text.slice(span.start, span.end))) return true;
    const inner = unquote(text, span);
    if (!inner) return false;
    speech.push({ ...inner, tone, speaker, label, offscreen, sure });
    tone = '';
    return true;
  };
  for (const match of text.slice(from, to).matchAll(PARENTHETICAL)) {
    const at = from + match.index;
    const end = at + match[0].length;
    const before = text.slice(start, at).trimEnd();
    const isTrailing = text.slice(end, to).trim() === '';
    const isAside = before === '' || /[。！？!?…，,；;~～”"」』]$/.test(before) || isTrailing;
    if (!isAside) continue;
    if (!add(at)) return null;
    const last = speech.at(-1);
    if (isTrailing && last) last.tone ||= match[1]?.trim() ?? '';
    else tone = [tone, match[1]?.trim()].filter(Boolean).join('，');
    start = end;
  }
  return add(to) ? speech : null;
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

/** 冒号前面的部分是不是以这个人的称呼开头，例如“林晚看着顾北辰”是林晚。 */
export const speaksAs = (label: string, names: readonly string[]) =>
  names.some((name) => name !== '' && label.startsWith(name));

/** 叙述的部分：去掉台词、可能的台词，以及它们前面的称呼。 */
export function narrationOf({ paragraphs, infos }: ScriptSource, number: number, from = 0): string {
  const text = paragraphs[number - 1] ?? '';
  const info = infos[number - 1];
  if (!info || info.kind === 'dialogue') return '';
  let result = '';
  let start = from;
  for (const span of [...info.speech, ...info.maybe].sort((a, b) => a.start - b.start)) {
    if (span.end <= start) continue;
    // 引号和“称呼：”不留下。
    const isQuoted = QUOTE_PAIRS[text[span.start - 1] ?? ''] !== undefined;
    const lead = isQuoted ? 1 : span.label === '' ? 0 : span.start - labelStart(text, span);
    result += text.slice(start, Math.max(start, span.start - lead));
    start = isQuoted ? span.end + 1 : span.end;
  }
  return (result + text.slice(start)).trim();
}
const labelStart = (text: string, span: SpeechSpan) => {
  const at = text.lastIndexOf(span.label, span.start);
  return at === -1 ? span.start : at;
};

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
