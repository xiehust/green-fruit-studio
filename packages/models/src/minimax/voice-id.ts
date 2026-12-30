/** 角色记下的音色编号，前面写明是哪一家的：simulated: 是模拟的，minimax: 是 MiniMax 的。 */
const PREFIX = 'minimax:';
export const isMinimaxVoice = (voiceId: string) => voiceId.startsWith(PREFIX);
/** MiniMax 自己的编号。 */
export const minimaxVoiceId = (voiceId: string) => voiceId.slice(PREFIX.length);
export const toVoiceId = (minimaxId: string) => `${PREFIX}${minimaxId}`;
