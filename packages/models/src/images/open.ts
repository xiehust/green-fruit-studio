import type { Database } from '@green-fruit/db';
import type { PicturePurpose } from '@green-fruit/shared';
import type { Kysely } from 'kysely';
import {
  describeRetirement,
  findImageModel,
  IMAGE_MODELS,
  type ImageModel,
  type ImageVendor,
  isRetired,
  SIMULATED_IMAGE_MODEL,
} from '../image.ts';
import { createMinimaxImageVendor } from '../minimax/image.ts';
import { minimaxImage } from '../minimax/image-model.ts';
import { openMinimaxKey } from '../minimax/open.ts';
import type { ModelRuntime } from '../sand-ai/settings.ts';
import { openKey } from '../text/store.ts';
import type { VendorIdentity } from '../video.ts';
import { createStabilityVendor } from './bedrock.ts';

/** 出图现在用哪个模型。problem 是用不了的原因：选了但用不了时，不悄悄换成模拟的。 */
export interface ChosenImageModel {
  model: ImageModel;
  /** 用哪个供应商的身份。模拟的为 null。 */
  provider: { id: string; name: string } | null;
  problem: string | null;
}

const findProvider = (db: Kysely<Database>, id: string) =>
  db.selectFrom('providers').selectAll().where('id', '=', id).executeTakeFirst();

/** 打开供应商的身份或密钥。密钥只会发给 AWS，图片用的区域写在模型表里，不能由人改到别处。 */
async function openProvider(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  id: string,
  { protocol }: Pick<ImageModel, 'protocol'>,
) {
  const provider = await findProvider(db, id);
  if (!provider) return { problem: '找不到出图用的供应商' };
  if (provider.protocol !== protocol) {
    return { problem: `供应商“${provider.name}”换过接口类型，不能用来出图了` };
  }
  if (protocol === 'minimax') {
    const opened = openMinimaxKey(provider, runtime);
    return 'problem' in opened ? opened : { provider, ...opened };
  }
  const opened = openKey(provider, runtime.secrets);
  if (opened && 'problem' in opened) return { problem: opened.problem };
  if (!opened && provider.auth !== 'aws') {
    return { problem: `供应商“${provider.name}”还没有填密钥` };
  }
  return { provider, site: null, key: opened?.key ?? null };
}

export async function chooseImageModel(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  purpose: PicturePurpose,
  now = new Date(),
): Promise<ChosenImageModel> {
  const row = await db
    .selectFrom('purpose_models')
    .select(['provider_id', 'image_model'])
    .where('purpose', '=', purpose)
    .executeTakeFirst();
  if (!row?.provider_id || !row.image_model) {
    return { model: SIMULATED_IMAGE_MODEL, provider: null, problem: null };
  }
  const chosen = await findProvider(db, row.provider_id);
  const model = findImageModel(row.image_model, chosen?.region);
  if (!model) {
    const problem = '选好的图片模型已经没有了，请在“模型”页重新选';
    return { model: SIMULATED_IMAGE_MODEL, provider: null, problem };
  }
  const opened = await openProvider(db, runtime, row.provider_id, model);
  if ('problem' in opened) {
    return { model, provider: null, problem: opened.problem ?? '供应商用不了' };
  }
  const { provider } = opened;
  const problem = provider.disabled_at
    ? `供应商“${provider.name}”已经停用`
    : isRetired(model, now)
      ? describeRetirement(model, now)
      : null;
  return { model, provider: { id: provider.id, name: provider.name }, problem };
}

/** 任务里和供应商有关的部分。 */
export type ImageJobIdentity = VendorIdentity & {
  provider_id: string | null;
  status: string;
  model_label: string;
};

/** 按任务提交时的供应商和接口打开。不能用时返回原因。 */
export async function openImageVendor(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  job: ImageJobIdentity,
): Promise<ImageVendor | { problem: string }> {
  const model = IMAGE_MODELS.find(({ operations }) =>
    Object.values(operations).some((endpoint) => endpoint?.model === job.model),
  );
  if (!model || !job.provider_id) return { problem: `没有 ${job.model} 这个图片模型了` };
  const opened = await openProvider(db, runtime, job.provider_id, model);
  if ('problem' in opened) return { problem: opened.problem ?? '供应商用不了' };
  if (opened.provider.disabled_at) {
    return { problem: `供应商“${opened.provider.name}”已经停用` };
  }
  if (opened.site) {
    // 名字里写着是在哪个站点报的价。
    const now = minimaxImage(opened.site);
    if (now.label !== job.model_label) {
      const problem = `提交之后，供应商“${opened.provider.name}”换成了${now.region}，价格不一样`;
      return { problem };
    }
    return createMinimaxImageVendor({ runtime, site: opened.site, key: opened.key });
  }
  return createStabilityVendor(job.model, {
    region: model.region,
    key: opened.key,
    overrides: runtime.bedrock,
    resolve: runtime.resolve,
  });
}
