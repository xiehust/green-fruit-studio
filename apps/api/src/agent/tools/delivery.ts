import {
  DELIVERY_RANGES,
  EMOTION_LABELS,
  EMOTIONS,
  type LineDelivery,
  readMarkedSounds,
  VOCAL_SOUND_LABELS,
  type VoiceDelivery,
} from '@green-fruit/shared';
import { z } from 'zod';
import { ApiError } from '../../errors.ts';

const { speed, pitch, volume } = DELIVERY_RANGES;
const timesOf = ({ min, max }: { min: number; max: number }) =>
  z
    .number()
    .min(min / 100)
    .max(max / 100)
    .optional();

/** agent 写怎么念：语速和音量写几倍，和给人看的一样；没有填的就是自动。 */
const voiceShape = {
  speed: timesOf(speed),
  pitch: z.int().min(pitch.min).max(pitch.max).optional(),
  volume: timesOf(volume),
};
export const usualDeliverySchema = z.strictObject(voiceShape);
export const lineDeliveryInputSchema = z.strictObject({
  shotId: z.uuid(),
  lineId: z.uuid(),
  emotion: z.enum(EMOTIONS.map((one) => EMOTION_LABELS[one])).optional(),
  ...voiceShape,
  say: z
    .string()
    .max(1000)
    .optional()
    .describe(
      `要加声音才填：逐字抄一遍原文，在出声的地方插进去，例如“【倒吸一口气】你怎么在这里”。能用：${Object.values(VOCAL_SOUND_LABELS).join('、')}`,
    ),
});

const percent = (times: number | undefined) =>
  times === undefined ? null : Math.round(times * 100);
export const toVoiceDelivery = (input: z.output<typeof usualDeliverySchema>): VoiceDelivery => ({
  speed: percent(input.speed),
  pitch: input.pitch ?? null,
  volume: percent(input.volume),
});

/** 换算成存的样子。say 里除了加的声音，字要和原文一样。 */
export function toLineDelivery(
  text: string,
  { shotId, lineId, emotion, say, ...voice }: z.output<typeof lineDeliveryInputSchema>,
): LineDelivery {
  const sounds = say === undefined ? [] : readMarkedSounds(say.trim(), text);
  if (!sounds) {
    const message = `say 去掉【】之后，要和原文一字不差，【】里只能用列出来的声音。原文是：${text}`;
    throw new ApiError(400, 'invalid_input', message);
  }
  return {
    emotion: EMOTIONS.find((one) => EMOTION_LABELS[one] === emotion) ?? null,
    ...toVoiceDelivery(voice),
    sounds,
  };
}
