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

/** 容易认错的写法，都来自真实的剧本。不管认成什么，每个字都要有去处。 */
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
  '阿栀：我就笑了。我说：“那算了。”',
  '陆沉：两个条件。第一：不许提他。第二：给我加个蛋。',
  '系统：叮！新任务。任务：让王少道歉。奖励：现金一百万。',
  '阿栀：他写的是“好。陆沉：完。”就这几个字。',
  '林小雨对着镜头：家人们，今天我要说一件事。',
  '（旁白）三年前，她走了。三年后，她回来了。',
  '（旁白：三年前，她走了。）',
  '阿栀：走吧。（把包砸过去）别再来了！',
  '陆沉：“走吧。”他转身离开。',
  '“走吧”，陆沉说：“车在外面。”',
  '“别碰我”林小雨后退一步，冷笑：“脏。”',
  '林小雨喊“救命”，陆沉回头：“谁？”',
  '陆沉指着“归鸟”的招牌：“就是这儿。”',
];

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
