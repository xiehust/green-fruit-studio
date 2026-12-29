import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

/**
 * 数一段英文在 CLIP 里是多少个词元。Stability 这一类图片模型用它读提示词，一次只看得清前 75 个：真接口试过，
 * 衣服排到第 77 个之后的 4 套全都没有画，见 docs/research/bedrock-image.md。
 *
 * 算法和词表来自 OpenAI 的 CLIP，见 docs/third-party/clip。权重的括号和数字算不算，供应商没有说，这里照样算，
 * 宁可多留一点。
 */
export const PROMPT_TOKENS_MAX = 75;

const WORDS = /'s|'t|'re|'ve|'m|'ll|'d|\p{L}+|\p{N}|[^\s\p{L}\p{N}]+/giu;

/** 每个字节对应一个看得见的字符，和 CLIP 的写法一样。 */
const BYTES = (() => {
  const visible = (byte: number) =>
    (byte >= 33 && byte <= 126) || (byte >= 161 && byte <= 172) || (byte >= 174 && byte <= 255);
  let extra = 0;
  return Array.from({ length: 256 }, (_, byte) =>
    String.fromCodePoint(visible(byte) ? byte : 256 + extra++),
  );
})();

let ranks: Map<string, number> | null = null;
/** 用到时才读，只读一次。 */
function readRanks(): Map<string, number> {
  const file = new URL('../assets/clip/merges.txt.gz', import.meta.url);
  const lines = gunzipSync(readFileSync(file)).toString('utf8').trimEnd().split('\n');
  return new Map(lines.map((line, index) => [line, index]));
}

/** 真的英文词没有这么长。乱写的一长串按这么长一段一段地拆，不然会算很久。 */
const WORD_MAX = 50;

/** 把一个词拆成词表里的几块。 */
function split(word: string): string[] {
  ranks ??= readRanks();
  const letters = [...Buffer.from(word, 'utf8')].map((byte) => BYTES[byte] as string);
  let parts = [...letters.slice(0, -1), `${letters.at(-1)}</w>`];
  while (parts.length > 1) {
    let best = Number.POSITIVE_INFINITY;
    for (let index = 0; index + 1 < parts.length; index += 1) {
      best = Math.min(best, ranks.get(`${parts[index]} ${parts[index + 1]}`) ?? best);
    }
    if (best === Number.POSITIVE_INFINITY) break;
    const next: string[] = [];
    for (let index = 0; index < parts.length; index += 1) {
      const [one, other] = [parts[index] as string, parts[index + 1]];
      if (other !== undefined && ranks.get(`${one} ${other}`) === best) {
        next.push(one + other);
        index += 1;
      } else next.push(one);
    }
    parts = next;
  }
  return parts;
}

const CHUNKS = new RegExp(`.{1,${WORD_MAX}}`, 'gsu');
export const clipTokens = (text: string): string[] =>
  (text.toLowerCase().match(WORDS) ?? [])
    .flatMap((word) => word.match(CHUNKS) ?? [])
    .flatMap(split);
export const countTokens = (text: string) => clipTokens(text).length;

/** 用逗号隔开的几个短语里，没有整个排进前 75 个的。before 是排在它们前面的。 */
export function beyondLimit(before: string, phrases: readonly string[]): number[] {
  let used = countTokens(before);
  return phrases.flatMap((phrase, index) => {
    used += countTokens(phrase);
    const isBeyond = used > PROMPT_TOKENS_MAX;
    // 后面的逗号。
    used += 1;
    return isBeyond ? [index] : [];
  });
}
