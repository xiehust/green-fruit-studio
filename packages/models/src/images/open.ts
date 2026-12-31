import type { Database } from '@green-fruit/db';
import type { PicturePurpose } from '@green-fruit/shared';
import { type Kysely, sql } from 'kysely';
import {
  findImageModel,
  IMAGE_MODELS,
  type ImageModel,
  type ImageVendor,
  SIMULATED_IMAGE_MODEL,
} from '../image.ts';
import { createMinimaxImageVendor } from '../minimax/image.ts';
import { minimaxImage } from '../minimax/image-model.ts';
import { openMinimaxKey } from '../minimax/open.ts';
import { openVideoKey } from '../sand-ai/open.ts';
import type { ModelRuntime } from '../sand-ai/settings.ts';
import { createSelfHostedImageVendor } from '../self-hosted/index.ts';
import { SELF_HOSTED_H3_IMAGE } from '../self-hosted-h3-image.ts';
import type { VendorIdentity } from '../video.ts';

/** 出图现在用哪个模型。problem 是用不了的原因：选了但用不了时，不悄悄换成模拟的。 */
export interface ChosenImageModel {
  model: ImageModel;
  /** 用哪个供应商的身份。模拟的为 null。 */
  provider: { id: string; name: string } | null;
  problem: string | null;
  /** 选过的已经没有了，要重新选。不悄悄换成别的。 */
  missing: boolean;
}

const findProvider = (db: Kysely<Database>, id: string) =>
  db.selectFrom('providers').selectAll().where('id', '=', id).executeTakeFirst();

/** 打开供应商的密钥。 */
async function openProvider(db: Kysely<Database>, runtime: ModelRuntime, id: string) {
  const provider = await findProvider(db, id);
  if (!provider) return { problem: '找不到出图用的供应商' };
  if (provider.protocol === 'self_hosted_h3_image') {
    const opened = openVideoKey(provider, runtime);
    if ('problem' in opened) return opened;
    const machine = { name: provider.name, baseUrl: provider.base_url ?? '', key: opened.key };
    return { provider, createVendor: () => createSelfHostedImageVendor({ runtime, ...machine }) };
  }
  if (provider.protocol !== 'minimax') {
    return { problem: `供应商“${provider.name}”换过接口类型，不能用来出图了` };
  }
  const opened = openMinimaxKey(provider, runtime);
  if ('problem' in opened) return opened;
  const { site, key } = opened;
  return {
    provider,
    /** 名字里写着是在哪个站点报的价。 */
    now: minimaxImage(site),
    createVendor: () => createMinimaxImageVendor({ runtime, site, key }),
  };
}

export async function chooseImageModel(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  purpose: PicturePurpose,
): Promise<ChosenImageModel> {
  const row = await db
    .selectFrom('purpose_models')
    .select(['provider_id', 'image_model'])
    .where('purpose', '=', purpose)
    .executeTakeFirst();
  if (!row?.provider_id || !row.image_model) {
    return { model: SIMULATED_IMAGE_MODEL, provider: null, problem: null, missing: false };
  }
  const chosen = await findProvider(db, row.provider_id);
  const model = findImageModel(row.image_model, chosen?.region);
  if (!model) {
    const problem = '以前选的图片模型已经不能用了，请在“模型”页重新选';
    return { model: SIMULATED_IMAGE_MODEL, provider: null, problem, missing: true };
  }
  const opened = await openProvider(db, runtime, row.provider_id);
  if ('problem' in opened) {
    return { model, provider: null, problem: opened.problem ?? '供应商用不了', missing: false };
  }
  const { provider } = opened;
  const problem = provider.disabled_at ? `供应商“${provider.name}”已经停用` : null;
  return { model, provider: { id: provider.id, name: provider.name }, problem, missing: false };
}

/**
 * 出空景和开场图的机器：接上了的自己部署的图片机器，有几台就用先接上的。它要照着站位图一点不动地换人，现在只试过这一种
 * （ADR 0034），所以不跟着“造型和地点用哪个图片模型”走。没有时说明原因，后面还能接着写。
 */
export async function findOpeningMachine(
  db: Kysely<Database>,
  runtime: ModelRuntime,
): Promise<{ model: ImageModel; provider: { id: string; name: string } } | { problem: string }> {
  const rows = await db
    .selectFrom('providers')
    .select(['id', 'name', 'disabled_at'])
    .where('protocol', '=', 'self_hosted_h3_image')
    // 停用的排在后面：都停用了，才说停用。
    .orderBy(sql`disabled_at is not null`)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  let problem: string | null = null;
  for (const { id, name, disabled_at } of rows) {
    if (disabled_at) {
      problem ??= `图片机器“${name}”停用了`;
      continue;
    }
    const opened = await openProvider(db, runtime, id);
    if (!('problem' in opened)) {
      const { provider } = opened;
      return { model: SELF_HOSTED_H3_IMAGE, provider: { id: provider.id, name: provider.name } };
    }
    problem ??= opened.problem ?? null;
  }
  return { problem: problem ?? '还没有接上自己部署的图片机器（H3-Image）' };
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
  if (!model || !job.provider_id) {
    return { problem: `${job.model_label} 已经不能用了，请换一个图片模型` };
  }
  const opened = await openProvider(db, runtime, job.provider_id);
  if ('problem' in opened) return { problem: opened.problem ?? '供应商用不了' };
  if (opened.provider.disabled_at) {
    return { problem: `供应商“${opened.provider.name}”已经停用` };
  }
  const { now } = opened;
  if (now && now.label !== job.model_label) {
    const problem = `提交之后，供应商“${opened.provider.name}”换成了${now.region}，价格不一样`;
    return { problem };
  }
  return opened.createVendor();
}
