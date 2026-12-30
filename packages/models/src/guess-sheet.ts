import { hasSheet, type SheetChoice } from '@green-fruit/shared';

/**
 * 按主人写的中文先选一张底图。只是起点，主人能换；agent 出图时没有人看着，所以认不准的一律选成人，不选孩子：
 * 孩子的底图身材差得多，选错了整张都不能用。
 */
const YOUNG_KIN = '女儿|儿子|闺女|弟弟|妹妹|侄子|侄女|外甥女|外甥|孙子|孙女|徒弟';
const KIN = `${YOUNG_KIN}|哥哥|姐姐|父亲|母亲|爸爸|妈妈|爷爷|奶奶|外公|外婆|丈夫|妻子`;
const YOUNG = '小孩子|小孩|女孩子|男孩子|女孩|男孩|孩子|婴儿|宝宝|小朋友|学生';
const PET = '小猫|小狗|猫|狗';
/** 写的是和别人的关系，后面跟着的就是别人。 */
const WITH =
  '有|带着?|抱着?|牵着?|领着?|背着|养|抚养|养育|收养|照顾|照看|看护|看着|陪着?|保护|守护|失去|生了|生下|寻找|思念|教|和|跟|与|同';
const NOT_END = '[^，,。；;、！!？?\\n]';
/** 别人在哪里提到，换成这个记号。它前后的年龄说不准是谁的。 */
const OTHER = '〇';
const AGE = '(?:[\\d]{1,3}|[零一二两三四五六七八九十百几]{1,5})[多来]?\\s*[周虚]?岁';

const WITH_OTHER = `(?<!只|才|约|概|没)(?:${WITH})[了过]?`;
const PLAIN = '自己|可爱|年幼|生病|乖巧|懂事|[一二两三四几多个名位群些小大的]';

const OTHERS: readonly RegExp[] = [
  // “有个三岁的女儿”“照顾生病的弟弟”“和妹妹”。“三个人里最小的弟弟”没有写关系，说的是自己。
  new RegExp(`${WITH_OTHER}${NOT_END}{0,14}?(?:${KIN}|${PET})的?`, 'g'),
  // “教八岁的孩子”。“带着草帽的小男孩”说的是自己，所以中间只能是个数、年龄这些。
  new RegExp(`${WITH_OTHER}(?:${AGE}|${PLAIN}){0,6}(?:${YOUNG})的?`, 'g'),
  // “三岁女儿的父亲”“五岁的弟弟”，“弟弟五岁”。
  new RegExp(`${AGE}大?的?${NOT_END}{0,4}?(?:${YOUNG_KIN})的?`, 'g'),
  new RegExp(`(?:${YOUNG_KIN})${NOT_END}{0,4}?${AGE}`, 'g'),
  // “两个孩子的妈妈”“小女孩的老师”。
  new RegExp(
    `${NOT_END}{0,4}(?:${YOUNG})们?的?(?=妈|母|父|爸|爹|娘|老师|保姆|奶奶|爷爷|外婆|外公)`,
    'g',
  ),
  // “她的父亲”是男人，“他的妹妹”是女人。
  /(?:女\S{0,2}|她)的(?=父|爸|爷|叔|哥|弟|儿子|丈夫)/g,
  /(?:男\S{0,2}|他)的(?=母|妈|奶|婆|姨|姐|妹|女|妻)/g,
  // “像个孩子一样”“孩子气”“幼儿园老师”。
  new RegExp(`(?<!看起来|看上去|外表)像${NOT_END}{0,3}(?:${YOUNG})`, 'g'),
  /孩子气|幼儿园|幼师|少年宫|少年感|少女感/g,
];
const withoutOthers = (text: string) =>
  OTHERS.reduce((left, pattern) => left.replace(pattern, OTHER), text);
/** 写了是谁的什么人，或者“她”“他”。 */
const WHO = new RegExp(`[她他]|妈|母亲|姥姥|阿姨|姑姑|${KIN}`);
/** “……，儿子上小学三年级”，后面半句都在说儿子。只写了“……，儿子，……”分不清，不动。 */
const LATER_KIN = new RegExp(
  `(?<=[，,。；;、！!？?\\n]\\s*[她他${OTHER}]?的?[大小]?)(?:${YOUNG_KIN})(?![\\s/|·])${NOT_END}+`,
  'g',
);
/**
 * 只留下说这个人自己的。描述里先写了本人是谁，后面提到的儿子、弟弟才是别人：“弟弟穿着校服，八岁”说的就是本人。
 * 标题那一行总是写在前面，不算。
 */
function aboutSelf(title: string, body: string): string {
  const own = withoutOthers(body);
  const who = own.search(WHO);
  const isLater = (at: number) => who >= 0 && who < at;
  const rest = own.replace(LATER_KIN, (found, at: number) => (isLater(at) ? OTHER : found));
  return `${withoutOthers(title)}\n${rest}`;
}

const DIGITS = '零一二三四五六七八九';
/** 几岁：“18”“十八”“二十几”“三四”。连着写几个数的取第一个，“几”算 5。 */
function readAge(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  if (text.includes('百')) return 100;
  const digit = (part: string) => {
    const first = part.replace('两', '二')[0];
    return first === undefined ? null : first === '几' ? 5 : DIGITS.indexOf(first);
  };
  const [tens = '', ones] = text.split('十');
  return ones === undefined ? (digit(tens) ?? 0) : (digit(tens) ?? 1) * 10 + (digit(ones) ?? 0);
}

/** 说的是现在几岁：后面没有别的，或者接着说是什么人。“三岁丧母”“五岁时”“从八岁起”都不是。 */
const IS_NOW =
  /^(?:$|[\s）)】」”"/|·]|左右|上下|大|了|整|半|多|的(?!时候|那|生日)|[男女小少孩儿童青中老]|学生|模样|样子)/;
/** 比较大小的，不是几岁：“比她大三岁”“小两岁”。 */
const IS_GAP = /[大小差长]\s*$/;
/** 这个人自己现在几岁。写了几个的取最大的，例如“看起来像十岁，其实二十五岁”。认不准时为 null。 */
function findAge(own: string): number | null {
  const ages: number[] = [];
  let isAfterOther = false;
  for (const clause of own.split(/[，,。；;、！!？?\n]/)) {
    // “有个女儿，今年三岁”说的多半是女儿。
    const isUnsure = clause.includes(OTHER) || (isAfterOther && !/[她他]|自己|本人/.test(clause));
    for (const found of clause.matchAll(
      /(\d{1,3}|[零一二两三四五六七八九十百几]{1,5})[多来]?\s*(?:[周虚]?岁(?![数月])|出头)/g,
    )) {
      const [whole, age = ''] = found;
      const before = clause.slice(0, found.index);
      const after = clause.slice(found.index + whole.length);
      const years = readAge(age);
      // 只怕把别人的、以前的当成这个人是孩子，大人的不用这么小心。
      if (years < GROWN_AGE && (isUnsure || IS_GAP.test(before) || !IS_NOW.test(after))) continue;
      ages.push(years);
    }
    isAfterOther = clause.includes(OTHER);
  }
  return ages.length > 0 ? Math.max(...ages) : null;
}
/** 不到这个岁数的用孩子的底图，再大的身高和成人差不多。 */
const GROWN_AGE = 13;
const CHILD =
  /孩子|小孩|男孩|女孩|儿童|孩童|男童|女童|幼童|幼儿|年幼|婴儿|婴孩|小朋友|小学生|小学[一二三四五六]?年级/;
const GROWN = /初中|高中|中学|大学|成年|青年|中年|老年/;
const MAN =
  /男(?!友|朋友)|他(?!人|们)|先生|大叔|叔叔|伯伯|大伯|大爷|少年|小伙|老头|老汉|壮汉|汉子|帅哥|小哥|少爷|公子|王子|和尚/;
/** 只写了是谁的什么人时，先写到的是本人。女的后面要断开或者接着年龄：“奶奶带大的”说的不是本人。 */
const MAN_KIN = /爷爷|外公|父亲|爸爸|哥哥|弟弟|儿子|丈夫/;
const WOMAN_KIN = new RegExp(
  `她|(?:妈|母亲|奶奶|外婆|姥姥|姐|妹妹|阿姨|姑姑|妻子)(?=$|[\\s，,。；;、！!？?（(/|·]|(?:今年)?${AGE})`,
);
function isMan(own: string): boolean {
  if (/女/.test(own)) return false;
  if (MAN.test(own)) return true;
  const man = own.search(MAN_KIN);
  const woman = own.search(WOMAN_KIN);
  return man >= 0 && (woman < 0 || man < woman);
}

/** “长”“短”和“发”之间可以隔着的字，例如“长直发”“短的卷发”。别的不算，“长裙，黑发”不是长发。 */
const BETWEEN = '[直卷黑棕金银白红蓝绿紫粉灰褐栗茶青深浅亮碎微大波浪色的头]{0,5}';
const SHORT_HAIR = new RegExp(
  `短${BETWEEN}发|头?发[很较偏]?短|剪短|寸头|光头|平头|波波头|西瓜头|锅盖头|齐耳|板寸`,
);
const LONG_HAIR = new RegExp(
  `长${BETWEEN}发|头?发[很较偏]?长|头发${NOT_END}{0,3}[扎束盘挽]|黑长直|马尾|辫|发髻|[及过齐披]肩|[及齐过]腰`,
);
/** 反过来说的，先换成正着说的。 */
const plainHair = (text: string) =>
  text
    .replace(/不是长发|发不[太算很]{0,2}长/g, '短发')
    .replace(/不是短发|发不[太算很]{0,2}短/g, '长发');

/** title 是“角色 · 造型”，appearance 是角色的外貌，description 是这一身。 */
export function guessSheet(written: {
  title: string;
  appearance: string | null;
  description: string;
}): SheetChoice {
  const title = written.title.normalize('NFKC');
  const body = `${written.appearance ?? ''}\n${written.description}`.normalize('NFKC').trim();
  const text = `${title}\n${body}`;
  const own = aboutSelf(title, body);
  const age = findAge(own);
  const isChild = age === null ? CHILD.test(own) && !GROWN.test(own) : age < GROWN_AGE;
  const figure = isChild ? 'child' : isMan(own) ? 'man' : 'woman';
  const outfit =
    /(?<!围)裙|旗袍/.test(text) && figure !== 'man'
      ? 'skirt'
      : /大衣|风衣|长外套|长袍|长衫|斗篷|披风|白大褂|雨衣|袍/.test(text)
        ? 'coat'
        : 'top';
  const look = plainHair(text);
  const hair = SHORT_HAIR.test(look)
    ? 'short'
    : LONG_HAIR.test(look) || figure === 'woman'
      ? 'long'
      : 'short';
  const choice = { figure, outfit, hair } as const;
  return hasSheet(choice) ? choice : { ...choice, outfit: 'coat' };
}
