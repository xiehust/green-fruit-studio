/** 一个配音模型的静态资料。 */
export interface SpeechModel {
  model: string;
  label: string;
  simulated: boolean;
  maxCharacters: number;
  /** 计费的字符数。 */
  characters(text: string): number;
  cents(characters: number): number;
}

export interface SpeechRequest {
  jobId: string;
  text: string;
  voiceId: string;
  scenario: string;
}

/** 配音是一次长请求，没有任务编号。错误的分法和 VideoVendor.submit 一样。 */
export interface SpeechVendor {
  synthesize(
    request: SpeechRequest,
    signal: AbortSignal,
  ): Promise<{ audio: Uint8Array; characters: number }>;
}

/** speech-2.8-hd：每万字符 3.5 元，1 个汉字算 2 个字符。见 docs/research/minimax-api.md。 */
export const SPEECH_28_HD: Omit<SpeechModel, 'label' | 'simulated'> = {
  model: 'speech-2.8-hd',
  maxCharacters: 9999,
  characters: (text) =>
    [...text].reduce((sum, one) => sum + (/\p{Script=Han}/u.test(one) ? 2 : 1), 0),
  cents: (characters) => Math.ceil((characters * 350) / 10_000),
};
