import { z } from 'zod';
import { type VoiceDelivery, voiceDeliverySchema } from './delivery.ts';
import type { ImageInfo } from './images.ts';
import type { WorkVoices } from './revoice.ts';
import { saveIdSchema, textSchema, versionSchema } from './text.ts';

export const SETTING_NAME_MAX_LENGTH = 50;
export const DESCRIPTION_MAX_LENGTH = 2000;
export const ALIASES_MAX = 10;
/** 界面上用这些符号隔开几个别名，所以别名里不能有。 */
export const ALIAS_SEPARATORS = /[、，,；;\n]/;
/** 只有一个字的名字容易和“说明”“月光”这样的普通词语混淆。 */
export const isSingleCharacter = (name: string) => [...name.trim()].length === 1;

/** 参考图的归属：造型或地点。两者的参考图和定稿走同一套流程。 */
export const REFERENCE_KINDS = ['look', 'location'] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];
export const REFERENCE_KIND_LABELS: Record<ReferenceKind, string> = {
  look: '造型',
  location: '地点',
};

/** 参考图的用途。 */
export const IMAGE_PURPOSES = ['front', 'side', 'face', 'wide', 'other'] as const;
export type ImagePurpose = (typeof IMAGE_PURPOSES)[number];
export const IMAGE_PURPOSE_LABELS: Record<ImagePurpose, string> = {
  front: '正面',
  side: '侧面',
  face: '脸部特写',
  wide: '全景',
  other: '其他角度',
};

/** 定稿必需的图片，每种用途一张。 */
export const REQUIRED_PURPOSES: Record<ReferenceKind, readonly ImagePurpose[]> = {
  look: ['front', 'side', 'face'],
  location: ['wide'],
};
/** 可以有多张的用途，不是定稿必需的。 */
export const EXTRA_PURPOSES: Record<ReferenceKind, readonly ImagePurpose[]> = {
  look: [],
  location: ['other'],
};
/** 每种可以有多张的用途最多几张。 */
export const EXTRA_IMAGES_MAX = 4;

const nameSchema = textSchema()
  .min(1, '请填写名称')
  .max(SETTING_NAME_MAX_LENGTH, `名称最多 ${SETTING_NAME_MAX_LENGTH} 个字符`);
const descriptionSchema = textSchema().max(
  DESCRIPTION_MAX_LENGTH,
  `描述最多 ${DESCRIPTION_MAX_LENGTH} 个字符`,
);
const hasChanges = (input: object) => Object.keys(input).length > 2;

const aliasSchema = nameSchema.refine(
  (alias) => !ALIAS_SEPARATORS.test(alias),
  '别名里不能有顿号、逗号、分号或换行',
);

const characterFields = {
  /** 固定称呼。 */
  name: nameSchema,
  /** 关键外貌描述，对这个角色的所有造型都适用。 */
  appearance: descriptionSchema,
  /** 别的叫法，例如林小雨的“小雨”。写进镜头时和称呼一样认。 */
  aliases: z
    .array(aliasSchema)
    .max(ALIASES_MAX, `别名最多 ${ALIASES_MAX} 个`)
    .refine((aliases) => new Set(aliases).size === aliases.length, '别名重复了'),
  /** 音色列表里的编号。null 表示暂不选。 */
  voiceId: z.string().min(1).max(200).nullable(),
  /** 平常怎么念。一句台词里设的优先。 */
  delivery: voiceDeliverySchema,
};
export const newCharacterInputSchema = z.strictObject({
  requestId: z.uuid(),
  name: characterFields.name,
  appearance: characterFields.appearance,
});
export type NewCharacterInput = z.input<typeof newCharacterInputSchema>;
export const characterChangesSchema = z
  .strictObject({
    version: versionSchema,
    saveId: saveIdSchema,
    ...z.object(characterFields).partial().shape,
  })
  .refine(hasChanges, '没有要修改的内容');

const referenceFields = { name: nameSchema, description: descriptionSchema };
/** 新建造型或地点。 */
export const newReferenceInputSchema = z.strictObject({ requestId: z.uuid(), ...referenceFields });
export type NewReferenceInput = z.input<typeof newReferenceInputSchema>;
const changesOf = <Shape extends z.ZodRawShape>(fields: Shape) =>
  z
    .strictObject({
      version: versionSchema,
      saveId: saveIdSchema,
      ...z.object(fields).partial().shape,
    })
    .refine(hasChanges, '没有要修改的内容');
export const referenceChangesSchema = changesOf(referenceFields);

export const LOCATION_SOUND_MAX_LENGTH = 500;
/** 地点另外多一项：听得到什么，用英文写，做环境声时用，见 ADR 0030。不参加定稿。 */
const locationFields = {
  ...referenceFields,
  sound: textSchema().max(
    LOCATION_SOUND_MAX_LENGTH,
    `听得到什么最多 ${LOCATION_SOUND_MAX_LENGTH} 个字符`,
  ),
};
export const newLocationInputSchema = z.strictObject({
  requestId: z.uuid(),
  ...referenceFields,
  sound: locationFields.sound.optional(),
});
export const locationChangesSchema = changesOf(locationFields);

/** 上传图片时放在地址里的参数，图片本身是请求的内容。 */
export const imageUploadQuerySchema = z.strictObject({
  requestId: z.uuid(),
  purpose: z.enum(IMAGE_PURPOSES),
  /** 要换掉的图片，也就是用户当时看到的那张。没有图时不传。 */
  replaces: z.uuid().optional(),
});

/** 确认定稿时带上看到的全部内容的版本，和最新内容对不上就不能定稿。 */
export const approvalInputSchema = z.strictObject({
  version: versionSchema,
  /** 造型所属角色的版本，因为定稿也包含角色的称呼和关键外貌。地点没有。 */
  characterVersion: versionSchema.optional(),
  imageIds: z.array(z.uuid()).max(100),
});
export type ApprovalInput = z.input<typeof approvalInputSchema>;

/** 没有定稿、当前内容就是定稿、定稿后又有改动。 */
export type ApprovalStatus = 'none' | 'approved' | 'changed';

export interface ReferenceImage extends ImageInfo {
  /** 媒体文件的编号，图片地址见 mediaUrl()。换一张图就是新的编号。 */
  id: string;
  purpose: ImagePurpose;
}

/** 参与定稿的文字。造型的定稿还包含角色的固定称呼和关键外貌。 */
export interface ReferenceText {
  name: string;
  description: string;
  characterName: string | null;
  characterAppearance: string | null;
}

/** 一版定稿：确认时的文字和图片，不会再变。 */
export interface ApprovedReference extends ReferenceText {
  id: string;
  /** 从 1 开始。最大的一版是当前定稿。 */
  number: number;
  images: ReferenceImage[];
  approvedBy: string;
  approvedAt: string;
}

/** 一个造型或地点，包括正在改的内容和全部定稿。 */
export interface Reference extends ReferenceText {
  kind: ReferenceKind;
  id: string;
  work: { id: string; name: string };
  /** 造型所属的角色。地点为 null。 */
  character: { id: string; version: number; disabledAt: string | null } | null;
  /** 地点听得到什么，英文。造型和没有写的是空的。 */
  sound: string;
  /** 和 saveId 一样，只随名称、描述和听得到什么变化。图片用各自的编号核对。 */
  version: number;
  saveId: string;
  disabledAt: string | null;
  images: ReferenceImage[];
  status: ApprovalStatus;
  /** 新的在前，第一个是当前定稿。 */
  approved: ApprovedReference[];
}

export type ReferenceSummary = Pick<Reference, 'id' | 'name' | 'status' | 'disabledAt'> & {
  /** 还缺哪些定稿必需的图片。 */
  missing: ImagePurpose[];
  /** 列表里显示的一张：造型用脸部特写，地点用全景。没有图时为 null。 */
  imageId: string | null;
};

export interface Character {
  id: string;
  work: { id: string; name: string };
  name: string;
  aliases: string[];
  appearance: string;
  voiceId: string | null;
  delivery: VoiceDelivery;
  version: number;
  saveId: string;
  disabledAt: string | null;
  looks: ReferenceSummary[];
}

/** 一部作品的角色和地点。 */
export interface WorkSettings {
  work: { id: string; name: string };
  characters: Character[];
  locations: ReferenceSummary[];
  /** 有台词的角色的声音。没有接能照标准音说的机器，或者没有人说话时是 null。 */
  voices: WorkVoices | null;
}

export function missingPurposes(
  kind: ReferenceKind,
  images: readonly { purpose: ImagePurpose }[],
): ImagePurpose[] {
  return REQUIRED_PURPOSES[kind].filter(
    (purpose) => !images.some((image) => image.purpose === purpose),
  );
}
