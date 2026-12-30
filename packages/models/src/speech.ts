import {
  type LineDelivery,
  type MinimaxSite,
  type PlacedSound,
  type SpokenDelivery,
  spokenDelivery,
  type VoiceDelivery,
} from '@green-fruit/shared';
import { minimaxText } from './minimax/delivery.ts';
import { MINIMAX } from './minimax/sites.ts';
import { isMinimaxVoice } from './minimax/voice-id.ts';
import type { VendorIdentity } from './video.ts';

/** 一个配音模型的静态资料。 */
export interface SpeechModel {
  model: string;
  label: string;
  simulated: boolean;
  /** 真实的用哪个站点，价格不一样。模拟的为 null。 */
  site: MinimaxSite | null;
  maxCharacters: number;
  /** 计费的字符数。插进去的声音也算上：官方的例子里好像没有收，但没有写明，宁可报高。 */
  characters(text: string, sounds?: readonly PlacedSound[]): number;
  cents(characters: number): number;
}

export interface SpeechRequest {
  jobId: string;
  text: string;
  voiceId: string;
  scenario: string;
  delivery?: SpokenDelivery | undefined;
}

/**
 * 配音是一次长请求，没有任务编号。错误的分法和 VideoVendor.submit 一样，另外 NoAudioError 是供应商处理了、但没有给
 * 声音，官方没有写收不收费。
 */
export interface SpeechVendor extends VendorIdentity {
  /** 供应商每分钟最多收几次。没有限制时不填。 */
  requestsPerMinute?: number;
  synthesize(request: SpeechRequest): Promise<{
    audio: Uint8Array;
    characters: number;
    /** 供应商说的时长，没有说时不填。用来核对文件完整。 */
    durationMs?: number | undefined;
  }>;
}

export class NoAudioError extends Error {}

/** speech-2.8-hd：1 个汉字算 2 个字符，两个站点一样，价格不一样。见 docs/research/minimax-api.md。 */
export const SPEECH_28_HD: Pick<SpeechModel, 'model' | 'maxCharacters' | 'characters'> = {
  model: 'speech-2.8-hd',
  maxCharacters: 9999,
  characters: (text, sounds = []) =>
    [...minimaxText(text, sounds)].reduce(
      (sum, one) => sum + (/\p{Script=Han}/u.test(one) ? 2 : 1),
      0,
    ),
};

/** 模拟的一份：单价用国内站的，但不联网、不花钱。 */
export const SIMULATED_SPEECH: SpeechModel = {
  ...SPEECH_28_HD,
  label: `模拟 ${SPEECH_28_HD.model}`,
  simulated: true,
  site: null,
  cents: MINIMAX.cn.speechCents,
};

/** 真实的，在这个站点。 */
export const minimaxSpeech = (site: MinimaxSite): SpeechModel => ({
  ...SPEECH_28_HD,
  label: `MiniMax ${SPEECH_28_HD.model}`,
  simulated: false,
  site,
  cents: MINIMAX[site].speechCents,
});

/** 用模拟的还是真实的，由音色决定。site 是现在的供应商在哪个站点。 */
export const speechModelOf = (voiceId: string | null, site: MinimaxSite): SpeechModel =>
  voiceId !== null && isMinimaxVoice(voiceId) ? minimaxSpeech(site) : SIMULATED_SPEECH;

/** 这个声音用不用得上怎么念。模拟的提示音用不上。 */
export const followsDelivery = (voiceId: string | null) =>
  voiceId !== null && isMinimaxVoice(voiceId);

/** 用这个声音念这一句时，要告诉供应商怎么念。用不上时是空的。 */
export const deliveryFor = (
  voiceId: string | null,
  text: string,
  line: LineDelivery,
  character: VoiceDelivery,
): SpokenDelivery => (followsDelivery(voiceId) ? spokenDelivery(text, line, character) : {});
