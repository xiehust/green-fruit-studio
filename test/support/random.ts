/** 用同一个种子每次得到一样的随机数，失败时照种子就能重现。 */
export function createRandom(seed: number) {
  let state = seed >>> 0;
  /** 0 到 1。算法是 mulberry32。 */
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
  /** 0 到 max - 1 的整数。 */
  const int = (max: number) => Math.floor(next() * max);
  return {
    next,
    int,
    chance: (probability: number) => next() < probability,
    pick: <T>(items: readonly T[]): T => {
      if (items.length === 0) throw new Error('没有可以选的');
      return items[int(items.length)] as T;
    },
    /** 随机选出一部分，先后不变。 */
    some: <T>(items: readonly T[], probability: number): T[] =>
      items.filter(() => next() < probability),
  };
}
export type Random = ReturnType<typeof createRandom>;

const NAMES = ['阿栀', '小栀', '陆沉', '林小雨', '小雨', '𠮷野', '老王', 'Mary', '旁白'];
const WORDS = [
  '雨',
  '站台',
  '你好',
  '吗',
  '车票',
  '“好”',
  '……',
  '👨‍👩‍👧',
  '他说',
  'OK',
  '七年前',
  '♡',
];
const MARKS = ['，', '。', '！', '？', '——', '；', '~', ''];
const NOTES = ['', '', '', '（低声）', '（心声）', '(V.O.)', '【笑】'];

/** 容易认错的正文，都来自真实的写法。必须有镜头，或者列出来。 */
export const TRICKY = [
  '2-3 个黑衣人冲进来，把林小雨按在地上',
  '3-5 名保镖围上来',
  '第二场 大雨里，陆沉跪在门外',
  '第一幕 陆沉跪在雨里',
  '演员：导演，她流血了！',
  '角色：谁叫我？',
  '时间：不多了，快走',
  '地点：就在码头，你一个人来',
  '特写：沈清的手指抚过门上的刻痕。',
  '阿栀：鱼怎么卖？陆沉：十二一斤，不还价。',
  '陆沉：走吧。老张：等等我！',
  '林小雨看着陆沉：你来了？',
  '（推门而入）阿栀：你给我说清楚！',
  '导演：卡！再来一条！',
  '小雨　　哥，你真要走啊？',
];

/**
 * 这一行是不是格式，不用镜头。只认下面 randomScript 和示例剧本里明确写成标题的那几种，
 * 不用被测的代码来判断，否则认错了也查不出来。
 */
export const isFormatLine = (line: string) =>
  /^\d-\d　\S+　[日夜]　[内外]$/.test(line) ||
  /^第 \d 集 /.test(line) ||
  /^人物：阿栀、陆沉$|^-+$/.test(line);

/** 随机的剧本：标题、台词、叙述、引号和怪字符混在一起。 */
export function randomScript(random: Random): string {
  const { pick, int, chance } = random;
  const words = (max: number) =>
    Array.from({ length: 1 + int(max) }, () => pick(WORDS) + pick(MARKS)).join('');
  const line = () => {
    switch (int(10)) {
      case 0:
        return `${1 + int(3)}-${1 + int(9)}　${pick(WORDS)}　${pick(['日', '夜'])}　${pick(['内', '外'])}`;
      case 1:
        return `第 ${1 + int(3)} 集 ${words(1)}`;
      case 2:
      case 3:
      case 4:
        return `${pick(NAMES)}${pick(NOTES)}：${words(chance(0.1) ? 200 : 8)}${pick(NOTES)}${chance(0.3) ? words(3) : ''}`;
      case 5:
        return `${words(3)}“${words(5)}”${pick(NAMES)}${words(2)}“${words(3)}”`;
      case 6:
        return pick(TRICKY);
      case 7:
        return pick(['', '   ', '---', '人物：阿栀、陆沉', '：', '“', '”“', '（', '\t', '😭😭']);
      default:
        return `${pick(['', '　　'])}${pick(NAMES)}${words(6)}`;
    }
  };
  const lines = Array.from({ length: 1 + int(25) }, line);
  return lines.join(pick(['\n', '\r\n', '\n\n', '\u2028']));
}
