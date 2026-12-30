import {
  type ImageModelOption,
  isPicturePurpose,
  isVideoProtocol,
  type ModelSettings,
  type Protocol,
  type Provider,
  PURPOSE_FOLLOWS,
  PURPOSE_LABELS,
  type Purpose,
  type PurposeSettings,
  TEXT_PROTOCOLS,
  type TextModelSettings,
} from '@green-fruit/shared';

/**
 * 模型的类别，也是模型页的几个标签和地址。要加一类：在这里加上，写明哪些供应商能提供，
 * 再给 PurposeCards 和 ProviderSection 加上它的卡片和表格。
 */
export const MODEL_KINDS = ['text', 'image', 'video', 'speech'] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];
export const KIND_LABELS: Record<ModelKind, string> = {
  text: '语言',
  image: '图片',
  video: '视频',
  speech: '配音',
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
    speech: protocol === 'minimax',
  };
  return MODEL_KINDS.filter((kind) => offers[kind]);
}

/** 显示哪几类。没有真实模型可以选的那一类不显示。 */
export const visibleKinds = ({ imageModels }: ImageModels) =>
  MODEL_KINDS.filter((kind) => kind !== 'image' || imageModels.length > 0);

export const purposeOf = (settings: ModelSettings, purpose: Purpose) =>
  settings.purposes.find((one) => one.purpose === purpose);

/** 停用了的不能再选。 */
export const isOff = (provider: Provider, model: Pick<TextModelSettings, 'disabledAt'>) =>
  Boolean(provider.disabledAt || model.disabledAt);

/** 选着的语言模型现在用不了：停用了，或者密钥解不开。 */
export const isTextBroken = (provider: Provider, model: Pick<TextModelSettings, 'disabledAt'>) =>
  isOff(provider, model) || provider.key?.usable === false;

/** 选着的图片模型现在用不了。 */
export const isImageBroken = (provider: Provider, model: Pick<ImageModelOption, 'retired'>) =>
  model.retired || provider.disabledAt !== null || provider.key?.usable === false;

/** 一个用途现在怎样，标签上只写要主人留意的两种。跟着别的用途走的不另算。 */
type Trouble = 'broken' | 'simulated' | null;
function troubleOf(settings: ModelSettings, { purpose, modelId, image }: PurposeSettings): Trouble {
  const { providers, imageModels } = settings;
  if (isPicturePurpose(purpose)) {
    if (!image) return 'simulated';
    const provider = providers.find(({ id }) => id === image.providerId);
    const model = imageModels.find(({ id }) => id === image.modelId);
    return provider && model && !isImageBroken(provider, model) ? null : 'broken';
  }
  if (!modelId) return PURPOSE_FOLLOWS[purpose] ? null : 'simulated';
  const provider = providers.find(({ models }) => models.some(({ id }) => id === modelId));
  const model = provider?.models.find(({ id }) => id === modelId);
  return provider && model && !isTextBroken(provider, model) ? null : 'broken';
}

/** 这一类里最要紧的一种情况，写在标签上，在别的类里也看得见。 */
export function troubleIn(settings: ModelSettings, kind: ModelKind): Trouble {
  if (kind === 'speech') {
    const provider = speechProvider(settings);
    return !provider ? 'simulated' : isSpeechBroken(provider) ? 'broken' : null;
  }
  const model = defaultVideoModel(settings);
  const all =
    kind === 'video'
      ? [!model?.available ? 'broken' : model.simulated ? 'simulated' : null]
      : settings.purposes
          .filter(({ purpose }) => isPicturePurpose(purpose) === (kind === 'image'))
          .map((one) => troubleOf(settings, one));
  return all.includes('broken') ? 'broken' : all.includes('simulated') ? 'simulated' : null;
}

/** 真的配音用哪个供应商。整个 studio 只有一个。 */
export const speechProvider = ({ providers }: Pick<ModelSettings, 'providers'>) =>
  providers.find(({ protocol }) => protocol === 'minimax');
export const isSpeechBroken = ({ disabledAt, key }: Provider) =>
  disabledAt !== null || key?.usable !== true;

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

/** 哪些用途在用这个供应商，或者只看它的一个语言模型。 */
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
  if (provider.protocol === 'minimax' && settings.speech.characters > 0) {
    uses.others.push(`${settings.speech.characters} 个角色的配音`);
  }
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
