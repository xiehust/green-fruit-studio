import { z } from 'zod';
import {
  BLOCKING_MAX_LENGTH,
  SCENE_TIME_MAX_LENGTH,
  SHOT_ACTION_MAX_LENGTH,
  SHOT_DETAIL_MAX_LENGTH,
  SHOT_TEXT_FIELDS,
  SHOT_TEXT_LABELS,
  type ShotTextField,
} from './shot-texts.ts';
import { textSchema } from './text.ts';

/*
 * 英文的拍摄说明：同一个镜头的画面和声音，用英文写一遍，给只认得准英文的模型看。中文的仍然是给人看的那一份，也以它
 * 为准：英文是照着哪些中文写的，和英文一起存下，中文后来改了就知道英文对不上了，不会悄悄拿旧的去拍。
 */

export const ENGLISH_TEXT_MAX_LENGTH = 2000;
export const ENGLISH_SOUND_MAX_LENGTH = 500;

/** 不是说话，但是从嘴里出来的声音。 */
const VOICES =
  /\b(?:(?:roar|growl|snarl|howl|scream|shriek|yell|shout|bellow|sob|wail|whimper|moan|groan|grunt|gasp|breath|laugh|giggl|chuckl|cackl|weep|panting)\w*|cry|cries|crying|cheer(?:s|ing)?)\b/i;
/** 要有的声音里写了吼叫、喘气、哭笑之类的。 */
export const asksForVoices = (sound: string): boolean => VOICES.test(sound);

/** 从选项里选的两样。写了英文，它们也只照英文，所以改了一样要重写。 */
type ChosenField = 'size' | 'cameraMove';
/** 英文替代的是哪几样中文：镜头的画面，和这一场的光线、这一段的站位。它们都写在同一段英文里。 */
export type EnglishSourceField = ShotTextField | ChosenField | 'time' | 'blocking';
export const ENGLISH_SOURCE_LABELS: Record<EnglishSourceField, string> = {
  ...SHOT_TEXT_LABELS,
  size: '景别',
  cameraMove: '运镜',
  time: '时间和光线',
  blocking: '开场站位',
};
/** 景别和运镜存的是选项的编号，没有选时是空的。早先写的英文没有记这两样，就不知道对不对得上，照旧能用。 */
export type EnglishSource = Record<Exclude<EnglishSourceField, ChosenField>, string> &
  Partial<Record<ChosenField, string>>;

export interface EnglishTone {
  lineId: string;
  tone: string;
}
export const ENGLISH_TONE_MAX_LENGTH = 200;

export interface ShotEnglish {
  /**
   * 动作、站位、景别、机位、镜头怎样动和光线，全部用英文写。提到角色时用他的称呼。只写了声音时是空的：拍的时候照旧用
   * 中文，声音留着补现场声时用。
   */
  text: string;
  /** 要有什么声音，例如脚步、兵器相碰。 */
  sound: string;
  /** 每句台词用什么语气说，照角色的声音重说时用。没有写的句子不列，一句都没有写时没有这一项。 */
  tones?: EnglishTone[];
  /** 写的时候看着的中文。 */
  source: EnglishSource;
}

const CHOICE_MAX_LENGTH = 30;
const source = (label: string, max: number) => textSchema().max(max, `${label}最多 ${max} 个字符`);
export const shotEnglishSchema = z
  .strictObject({
    text: textSchema().max(
      ENGLISH_TEXT_MAX_LENGTH,
      `英文的拍摄说明最多 ${ENGLISH_TEXT_MAX_LENGTH} 个字符`,
    ),
    sound: textSchema().max(
      ENGLISH_SOUND_MAX_LENGTH,
      `要有的声音最多 ${ENGLISH_SOUND_MAX_LENGTH} 个字符`,
    ),
    tones: z
      .array(
        z.strictObject({
          lineId: z.uuid(),
          tone: textSchema()
            .min(1)
            .max(ENGLISH_TONE_MAX_LENGTH, `语气最多 ${ENGLISH_TONE_MAX_LENGTH} 个字符`),
        }),
      )
      .min(1)
      .max(200)
      .optional(),
    source: z.strictObject({
      action: source('动作', SHOT_ACTION_MAX_LENGTH),
      cameraPosition: source('机位', SHOT_DETAIL_MAX_LENGTH),
      lens: source('焦距和景深', SHOT_DETAIL_MAX_LENGTH),
      composition: source('构图', SHOT_DETAIL_MAX_LENGTH),
      eyeline: source('视线落点', SHOT_DETAIL_MAX_LENGTH),
      focus: source('焦点', SHOT_DETAIL_MAX_LENGTH),
      time: source('时间和光线', SCENE_TIME_MAX_LENGTH),
      blocking: source('开场站位', BLOCKING_MAX_LENGTH),
      // 更新之前打开的页面不会发这两样。
      size: source('景别', CHOICE_MAX_LENGTH).optional(),
      cameraMove: source('运镜', CHOICE_MAX_LENGTH).optional(),
    }),
  })
  .refine(
    ({ text, sound, tones }) => text !== '' || sound !== '' || tones,
    '英文的拍摄说明、声音和语气不能都是空的',
  )
  .nullable();

/** 现在的中文，写英文时和它一起存下。 */
export const englishSourceOf = (
  shot: Record<ShotTextField, string> & Partial<Record<ChosenField, string | null>>,
  { time, blocking }: Pick<EnglishSource, 'time' | 'blocking'>,
): EnglishSource => ({
  action: shot.action.trim(),
  cameraPosition: shot.cameraPosition.trim(),
  lens: shot.lens.trim(),
  composition: shot.composition.trim(),
  eyeline: shot.eyeline.trim(),
  focus: shot.focus.trim(),
  time: time.trim(),
  blocking: blocking.trim(),
  ...(shot.size === undefined ? {} : { size: shot.size ?? '' }),
  ...(shot.cameraMove === undefined ? {} : { cameraMove: shot.cameraMove ?? '' }),
});

/**
 * 写好英文之后，中文又改了哪几样。空的就是对得上。站位只管一段的开头，所以只有第一个镜头要看它。只写了声音的没有
 * 什么要对。
 */
export function staleSources(
  { text, source: written }: ShotEnglish,
  now: EnglishSource,
  { isFirst }: { isFirst: boolean },
): EnglishSourceField[] {
  if (!text.trim()) return [];
  const fields: EnglishSourceField[] = [
    ...SHOT_TEXT_FIELDS,
    'size',
    'cameraMove',
    'time',
    ...(isFirst ? (['blocking'] as const) : []),
  ];
  return fields.filter((field) => written[field] !== undefined && written[field] !== now[field]);
}

/** 数据库存 JSON 时会改字段的先后，读出来照固定的先后排好，比较时才不会以为改过。 */
export function completeEnglish(saved: ShotEnglish | null): ShotEnglish | null {
  if (!saved) return null;
  const { text, sound, tones, source: from } = saved;
  return {
    text,
    sound,
    ...(tones ? { tones: tones.map(({ lineId, tone }) => ({ lineId, tone })) } : {}),
    source: englishSourceOf(from, from),
  };
}
