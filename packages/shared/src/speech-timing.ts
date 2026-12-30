/** 每一句说之前停多久。没有另外写时，镜头里第一句和后面的都是这么多，避免一切镜就开口。 */
export const SPEECH_PAUSE_MS = 300;
export const SPEECH_PAUSE_MAX_MS = 10_000;
/** 镜头里最后一句说完之后留的空隙，避免话没说完就切走。 */
export const SPEECH_TAIL_MS = 200;

/** 正常语速每秒约 4.5 个字，标点也算时间。没有配音时用它估计。 */
const CHARACTERS_PER_SECOND = 4.5;
/** 英文按单词算，不按字母。 */
const WORDS_PER_SECOND = 2.5;
const WORD = /[\p{Script=Latin}]+(?:['’-][\p{Script=Latin}]+)*/gu;

export function estimateSpeechMs(text: string): number {
  const words = text.match(WORD)?.length ?? 0;
  const characters = [...text.replace(WORD, '').replace(/\s/g, '')].length;
  return Math.ceil((characters / CHARACTERS_PER_SECOND + words / WORDS_PER_SECOND) * 10) * 100;
}

/** 依次念完这几句至少要多长，包括前后和中间的停顿，停顿都照平常的算。没有台词时为 0。 */
export function estimateNeededMs(texts: readonly string[]): number {
  if (texts.length === 0) return 0;
  const speech = texts.reduce((sum, text) => sum + estimateSpeechMs(text), 0);
  return SPEECH_PAUSE_MS * texts.length + speech + SPEECH_TAIL_MS;
}
