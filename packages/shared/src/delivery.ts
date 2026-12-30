import { z } from 'zod';

/*
 * 念法：一句台词怎么念。只影响配音，和台词原文分开存：语气词只在发给供应商时插进去，台词、字幕和口型的核对都不知道
 * 它。哪家用得上、怎样写给它，在 packages/models。
 *
 * 没有设的是 null，也就是“自动”：一句里没有设的照角色的，角色也没有的不告诉供应商，由它自己来。
 */

export const EMOTIONS = [
  'happy',
  'sad',
  'angry',
  'fearful',
  'disgusted',
  'surprised',
  'calm',
  'lively',
] as const;
export type Emotion = (typeof EMOTIONS)[number];
export const EMOTION_LABELS: Record<Emotion, string> = {
  happy: '高兴',
  sad: '悲伤',
  angry: '愤怒',
  fearful: '害怕',
  disgusted: '厌恶',
  surprised: '惊讶',
  calm: '平静',
  lively: '生动',
};

/** 台词里没有写、但要念出来的声音，例如笑一声。 */
export const VOCAL_SOUNDS = [
  'laugh',
  'chuckle',
  'gasp',
  'sigh',
  'groan',
  'pant',
  'inhale',
  'exhale',
  'breath',
  'cough',
  'throat',
  'sniff',
  'snort',
  'sneeze',
  'smack',
  'hum',
  'hiss',
  'emm',
  'burp',
] as const;
export type VocalSound = (typeof VOCAL_SOUNDS)[number];
export const VOCAL_SOUND_LABELS: Record<VocalSound, string> = {
  laugh: '大笑',
  chuckle: '轻笑',
  gasp: '倒吸一口气',
  sigh: '叹气',
  groan: '痛呼',
  pant: '喘气',
  inhale: '吸气',
  exhale: '呼气',
  breath: '换气',
  cough: '咳嗽',
  throat: '清嗓子',
  sniff: '吸鼻子',
  snort: '哼鼻子',
  sneeze: '打喷嚏',
  smack: '咂嘴',
  hum: '哼唱',
  hiss: '嘶嘶声',
  emm: '嗯',
  burp: '打嗝',
};

/** 语速和音量是原来的百分之几，音高是高低几档。 */
export const DELIVERY_RANGES = {
  speed: { min: 50, max: 200, plain: 100 },
  pitch: { min: -12, max: 12, plain: 0 },
  volume: { min: 10, max: 1000, plain: 100 },
} as const;
/** 一句里最多插这么多个。 */
export const VOCAL_SOUNDS_MAX = 8;

const range = (label: string, { min, max }: { min: number; max: number }) =>
  z
    .int(`${label}必须是整数`)
    .min(min, `${label}最低是 ${min}`)
    .max(max, `${label}最高是 ${max}`)
    .nullable()
    .default(null);
const voiceFields = {
  speed: range('语速', DELIVERY_RANGES.speed),
  pitch: range('音高', DELIVERY_RANGES.pitch),
  volume: range('音量', DELIVERY_RANGES.volume),
};
/** 角色平常怎么念。情绪跟着剧情走，只在一句里设。 */
export const voiceDeliverySchema = z.strictObject(voiceFields);
export type VoiceDelivery = z.output<typeof voiceDeliverySchema>;

export const placedSoundSchema = z.strictObject({
  /** 插在台词的第几个字前面，从 0 数起，和字符串的下标一样。等于台词的长度就是最后。 */
  at: z.int().min(0).max(10_000),
  sound: z.enum(VOCAL_SOUNDS),
});
export type PlacedSound = z.infer<typeof placedSoundSchema>;
export const lineDeliverySchema = z.strictObject({
  emotion: z.enum(EMOTIONS).nullable().default(null),
  ...voiceFields,
  sounds: z
    .array(placedSoundSchema)
    .max(VOCAL_SOUNDS_MAX, `一句里最多插 ${VOCAL_SOUNDS_MAX} 个声音`)
    .default([]),
});
export type LineDelivery = z.output<typeof lineDeliverySchema>;

export const AUTO_VOICE: VoiceDelivery = { speed: null, pitch: null, volume: null };
export const AUTO_LINE: LineDelivery = { emotion: null, ...AUTO_VOICE, sounds: [] };

/** 数据库里只存设过的，读出来补齐。以后加了新的一项也一样。 */
export const completeVoiceDelivery = (stored: Partial<VoiceDelivery>): VoiceDelivery => ({
  ...AUTO_VOICE,
  ...stored,
});
export const completeLineDelivery = (stored: Partial<LineDelivery>): LineDelivery => ({
  ...AUTO_LINE,
  ...stored,
});
/** 只留设过的，存进数据库。 */
export const storedDelivery = <T extends VoiceDelivery>(delivery: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(delivery).filter(([, value]) =>
      Array.isArray(value) ? value.length > 0 : value !== null,
    ),
  ) as Partial<T>;

/** 真的要告诉供应商的。没有的几项由它自己来。 */
export interface SpokenDelivery extends Partial<Record<keyof VoiceDelivery, number>> {
  emotion?: Emotion;
  sounds?: PlacedSound[];
}

/**
 * 这一句最后怎么念：一句里设的优先，没有设的照角色的。和原来一样的（语速 100% 之类）不写，所以全都自动时是空的，和没有
 * 这项功能时一样。字段的先后固定，同样的念法总是同样的内容。
 */
export function spokenDelivery(
  text: string,
  line: LineDelivery,
  character: VoiceDelivery,
): SpokenDelivery {
  const pick = (field: keyof VoiceDelivery) => {
    const value = line[field] ?? character[field];
    return value === null || value === DELIVERY_RANGES[field].plain ? {} : { [field]: value };
  };
  const sounds = fitSounds(text, line.sounds);
  return {
    ...(line.emotion ? { emotion: line.emotion } : {}),
    ...pick('speed'),
    ...pick('pitch'),
    ...pick('volume'),
    ...(sounds.length > 0 ? { sounds } : {}),
  };
}
export const isAutoDelivery = (delivery: SpokenDelivery) => Object.keys(delivery).length === 0;

/** 排好先后，超出台词的挪到最后，不把一个字从中间切开。 */
export function fitSounds(text: string, sounds: readonly PlacedSound[]): PlacedSound[] {
  return sounds
    .map(({ at, sound }) => {
      const end = Math.min(at, text.length);
      const isInside = /[\uDC00-\uDFFF]/.test(text[end] ?? '') && end > 0;
      return { at: isInside ? end - 1 : end, sound };
    })
    .sort((a, b) => a.at - b.at);
}

/** 台词改了字之后，插好的声音还在原来那几个字旁边：前后没有改的照旧，中间改掉的挪到改动的开头。 */
export function moveSounds(
  before: string,
  after: string,
  sounds: readonly PlacedSound[],
): PlacedSound[] {
  const shortest = Math.min(before.length, after.length);
  let head = 0;
  while (head < shortest && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < shortest - head && before.at(-1 - tail) === after.at(-1 - tail)) tail += 1;
  return fitSounds(
    after,
    sounds.map(({ at, sound }) => {
      if (at <= head) return { at, sound };
      const isBehind = at >= before.length - tail;
      return { at: isBehind ? at + after.length - before.length : head, sound };
    }),
  );
}

/** 把声音插进台词。mark 是每一种写成什么。 */
export function insertSounds(
  text: string,
  sounds: readonly PlacedSound[],
  mark: (sound: VocalSound) => string,
): string {
  let from = 0;
  let result = '';
  for (const { at, sound } of fitSounds(text, sounds)) {
    result += text.slice(from, at) + mark(sound);
    from = at;
  }
  return result + text.slice(from);
}

/** 给人和 agent 看的写法，例如“【倒吸一口气】你怎么在这里！”。 */
export const markSounds = (text: string, sounds: readonly PlacedSound[]) =>
  insertSounds(text, sounds, (sound) => `【${VOCAL_SOUND_LABELS[sound]}】`);

const SOUND_OF = new Map(VOCAL_SOUNDS.map((sound) => [VOCAL_SOUND_LABELS[sound], sound]));
/** 反过来读。去掉标记之后，剩下的要和台词原文一字不差，不然为 null：声音可以加，字不能动。 */
export function readMarkedSounds(marked: string, text: string): PlacedSound[] | null {
  const sounds: PlacedSound[] = [];
  let rest = '';
  let from = 0;
  for (const match of marked.matchAll(/【([^【】]{1,10})】/g)) {
    const sound = SOUND_OF.get(match[1] ?? '');
    const before = rest + marked.slice(from, match.index);
    // 台词里本来就写着一样的字时，它是台词。
    if (!sound || text.startsWith(before + match[0])) continue;
    rest = before;
    from = match.index + match[0].length;
    sounds.push({ at: rest.length, sound });
  }
  return rest + marked.slice(from) === text ? sounds : null;
}

const times = (percent: number) => `${percent / 100} 倍`;
/** 一句话说怎么念，例如“害怕，语速 1.2 倍，音高 +2，开头倒吸一口气”。全都自动时是空的。 */
export function describeDelivery(
  { emotion, speed, pitch, volume, sounds = [] }: SpokenDelivery | LineDelivery,
  text = '',
): string {
  const counts = Map.groupBy(sounds, ({ at, sound }) => {
    const where = at === 0 ? '开头' : at >= text.length ? '最后' : '中间';
    return `${where}${VOCAL_SOUND_LABELS[sound]}`;
  });
  return [
    emotion && EMOTION_LABELS[emotion],
    speed != null && `语速 ${times(speed)}`,
    pitch != null && `音高 ${pitch > 0 ? '+' : ''}${pitch}`,
    volume != null && `音量 ${times(volume)}`,
    ...[...counts].map(([what, own]) => (own.length > 1 ? `${what} ${own.length} 次` : what)),
  ]
    .filter(Boolean)
    .join('，');
}
