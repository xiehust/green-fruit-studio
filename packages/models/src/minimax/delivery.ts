import {
  type Emotion,
  insertSounds,
  type PlacedSound,
  type SpokenDelivery,
  type VocalSound,
} from '@green-fruit/shared';

/*
 * speech-2.8-hd 认得的情绪和语气词。依据见 docs/research/minimax-api.md。“低语”（whisper）只有 speech-2.6 能用，
 * 所以没有。
 */
const EMOTIONS: Record<Emotion, string> = {
  happy: 'happy',
  sad: 'sad',
  angry: 'angry',
  fearful: 'fearful',
  disgusted: 'disgusted',
  surprised: 'surprised',
  calm: 'calm',
  lively: 'fluent',
};
const SOUNDS: Record<VocalSound, string> = {
  laugh: 'laughs',
  chuckle: 'chuckle',
  gasp: 'gasps',
  sigh: 'sighs',
  groan: 'groans',
  pant: 'pant',
  inhale: 'inhale',
  exhale: 'exhale',
  breath: 'breath',
  cough: 'coughs',
  throat: 'clear-throat',
  sniff: 'sniffs',
  snort: 'snorts',
  sneeze: 'sneezes',
  smack: 'lip-smacking',
  hum: 'humming',
  hiss: 'hissing',
  emm: 'emm',
  burp: 'burps',
};

/** 发出去的文字：台词原文，加上插在中间的语气词。 */
export const minimaxText = (text: string, sounds: readonly PlacedSound[] = []) =>
  insertSounds(text, sounds, (sound) => `(${SOUNDS[sound]})`);

/** 加进 voice_setting 的几项。没有设的不写，由它自己来：情绪照台词配，语速、音高和音量用原来的。 */
export const minimaxVoiceSetting = ({ emotion, speed, pitch, volume }: SpokenDelivery) => ({
  ...(speed === undefined ? {} : { speed: speed / 100 }),
  ...(volume === undefined ? {} : { vol: volume / 100 }),
  ...(pitch === undefined ? {} : { pitch }),
  ...(emotion === undefined ? {} : { emotion: EMOTIONS[emotion] }),
});
