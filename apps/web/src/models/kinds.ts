import {
  isVideoProtocol,
  type ModelSettings,
  type Protocol,
  type Provider,
  PURPOSE_FOLLOWS,
  PURPOSE_LABELS,
  type Purpose,
  type PurposeSettings,
  TEXT_PROTOCOLS,
} from '@green-fruit/shared';

/**
 * 模型的类别，也是模型页的几个标签和地址。要加一类，例如配音：在这里加上，写明哪些供应商能提供，
 * 再给 PurposeCards 和 ProviderSection 加上它的卡片和表格。
 */
export const MODEL_KINDS = ['text', 'image', 'video'] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];
export const KIND_LABELS: Record<ModelKind, string> = {
  text: '语言',
  image: '图片',
  video: '视频',
};
export const isModelKind = (value: string | undefined): value is ModelKind =>
  (MODEL_KINDS as readonly (string | undefined)[]).includes(value);

type ImageModels = Pick<ModelSettings, 'imageModels'>;

/** 这种接口的供应商能提供哪几类。 */
export function kindsOf(protocol: Protocol, { imageModels }: ImageModels): ModelKind[] {
  const offers: Record<ModelKind, boolean> = {
    text: (TEXT_PROTOCOLS as readonly string[]).includes(protocol),
    image: imageModels.some((model) => model.protocol === protocol),
    video: isVideoProtocol(protocol),
  };
  return MODEL_KINDS.filter((kind) => offers[kind]);
}

/** 显示哪几类。没有真实模型可以选的那一类不显示。 */
export const visibleKinds = ({ imageModels }: ImageModels) =>
  MODEL_KINDS.filter((kind) => kind !== 'image' || imageModels.length > 0);

export const purposeOf = (settings: ModelSettings, purpose: Purpose) =>
  settings.purposes.find((one) => one.purpose === purpose);

/** 有没有哪个用途还在用模拟的。跟着别的用途走的不另算。 */
export function isSimulated(settings: ModelSettings, kind: ModelKind): boolean {
  if (kind === 'video') return defaultVideoModel(settings)?.simulated ?? false;
  const isUnset = ({ purpose, modelId, image }: PurposeSettings) =>
    kind === 'text' ? !modelId && !PURPOSE_FOLLOWS[purpose] : !image;
  const isOfKind = ({ purpose }: PurposeSettings) =>
    (purpose === 'look_image' || purpose === 'location_image') === (kind === 'image');
  return settings.purposes.some((one) => isOfKind(one) && isUnset(one));
}

export const defaultVideoModel = ({ videoModels, videoDefault }: ModelSettings) =>
  videoModels.find(({ id }) => id === videoDefault.videoModel);

/** 作品名最多列这么多个，再多就写还有几部。 */
const WORKS_SHOWN = 3;

/** 停用、删除一个供应商或模型，会影响什么。 */
export interface Uses {
  /** 选了它的用途，删除之前要先给它们换一个。 */
  chosen: string[];
  /** 没有直接选它，但也会受影响的。 */
  others: string[];
}

/** 哪些用途在用这个供应商，或者只看它的一个文字模型。 */
export function usesOf(settings: ModelSettings, provider: Provider, modelId?: string): Uses {
  const hasModel = (id: string | null) =>
    id !== null && (modelId ? id === modelId : provider.models.some((model) => model.id === id));
  const chosen = settings.purposes.filter(
    (one) => hasModel(one.modelId) || (!modelId && one.image?.providerId === provider.id),
  );
  const followers = settings.purposes.filter(({ purpose, modelId: own }) => {
    const leader = PURPOSE_FOLLOWS[purpose];
    return leader && !own && chosen.some((one) => one.purpose === leader);
  });
  const uses = {
    chosen: chosen.map(({ purpose }) => PURPOSE_LABELS[purpose]),
    others: followers.map(({ purpose }) => PURPOSE_LABELS[purpose]),
  };
  if (modelId || !isVideoProtocol(provider.protocol)) return uses;
  const own = settings.videoModels
    .filter(({ protocol }) => protocol === provider.protocol)
    .map(({ id }) => id);
  if (own.includes(settings.videoDefault.videoModel)) uses.others.push('新作品默认的视频');
  const works = settings.works.filter(({ videoModel }) => own.includes(videoModel));
  if (works.length > 0) {
    const names = works.slice(0, WORKS_SHOWN).map(({ name }) => `“${name}”`);
    const more = works.length > WORKS_SHOWN ? `等 ${works.length} 部作品` : '';
    uses.others.push(`${names.join('、')}${more}的视频`);
  }
  return uses;
}
export const allUses = ({ chosen, others }: Uses) => [...chosen, ...others].join('、');
