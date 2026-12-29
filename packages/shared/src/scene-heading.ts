import type { SceneSetting } from './script.ts';

/** 场次标题里的写法。只用来核对完全标准的标题，以及看出一段标题里有没有别的内容。 */
export interface SceneHeading {
  location: string;
  time: string;
  setting: SceneSetting | null;
}

const NUMBER = '[\\d０-９零〇一二三四五六七八九十百两兩]+';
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
const NUMBERING = new RegExp(
  `^[\\s#*【[]*(?:第\\s*${NUMBER}\\s*集[\\s/·-]*)?(?:\\d{1,3}\\s*[-－—–]\\s*\\d{1,3}|第\\s*${NUMBER}\\s*[场場幕]|(?:场景|場景|场次|場次|场|場|SCENE)\\s*[:：]?\\s*(?:${NUMBER})(?:\\s*[-－.．]\\s*\\d+)?|(?:场景|場景|场次|場次)\\s*(?=[:：]))(?=$|[^\\p{L}\\p{N}])`,
  'iu',
);
const HEADING_MAX_LENGTH = 60;

const settingOf = (token: string): SceneSetting | null => {
  const match = token === '' ? null : SETTING.exec(token);
  if (!match) return null;
  const inside = match[1] ?? match[4];
  const outside = match[2] ?? match[3];
  return inside && outside ? 'both' : inside ? 'interior' : 'exterior';
};
const merge = (one: SceneSetting | null, other: SceneSetting | null): SceneSetting | null =>
  one && other && one !== other ? 'both' : (other ?? one);

/** 从标题里分出地点、时间和内外景，不管写得标不标准。numbered：开头有没有场次编号。 */
export function readHeadingParts(line: string): SceneHeading & { numbered: boolean } {
  const text = line.slice(0, HEADING_MAX_LENGTH);
  const numbering = NUMBERING.exec(text)?.[0] ?? '';
  const rest = text.slice(numbering.length);
  let time = '';
  let setting: SceneSetting | null = null;
  let [start, end] = [-1, -1];
  for (const { 0: token, index } of rest.matchAll(/[^\s·・/|｜,，、\-－—–（）()【】[\]:：*#]+/g)) {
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
      if (start === -1) start = index;
      end = index + token.length;
    }
  }
  const location = start === -1 ? '' : rest.slice(start, end);
  return { location, time, setting, numbered: numbering !== '' };
}

/** 完全标准的场次标题：编号、地点、时间和内外景都有，例如“1-1　旧站台　夜　外”。别的都返回 null。 */
export function readStandardHeading(line: string): SceneHeading | null {
  if (line.trim().length > HEADING_MAX_LENGTH || /[。！？!?；;，,“”"「」…]/.test(line)) return null;
  const { location, time, setting, numbered } = readHeadingParts(line);
  return numbered && location !== '' && time !== '' && setting ? { location, time, setting } : null;
}

/** 标题和人物表里说明这一行是什么的词。 */
const LABEL =
  /^(?:时间|時間|地点|地點|场景|場景|场次|場次|(?:出场|出場|登场|登場|主要|本场|本場)?(?:人物|角色|人员|人員|演员|演員)表?)$/;

/**
 * 标题或人物表里，除了编号、时间、内外景和“人物：”这样的词，还有没有别的字。places 是记在这一场里的
 * 地点和时间，names 是角色的称呼，它们在拆分稿里都看得到。有别的字就要让主人看一眼。
 */
export function hasOnlyKnownWords(
  line: string,
  { places = [], names = [] }: { places?: readonly string[]; names?: readonly string[] },
): boolean {
  if (line.trim().length > 200) return false;
  const words = line.replace(NUMBERING, ' ').match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.every(
    (word) =>
      /^\d{1,3}$/.test(word) ||
      TIME.test(word) ||
      SETTING.test(word) ||
      TIME_AND_SETTING.test(word) ||
      LABEL.test(word) ||
      names.includes(word) ||
      places.some((place) => place.includes(word)),
  );
}
