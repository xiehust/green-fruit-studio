import type { Database, ProvidersTable, TextModelsTable } from '@green-fruit/db';
import { findImageModel, IMAGE_MODELS, type ImageModel } from '@green-fruit/models';
import type { ModelRuntime } from '@green-fruit/models/sand-ai';
import {
  checkBaseUrl,
  describeKey,
  HOW_TO_MAKE_SECRETS_KEY,
  type KeyDestination,
  NO_KEY,
  sealKey,
  type TextRuntime,
} from '@green-fruit/models/text';
import {
  type AuthMethod,
  completeConnectionTest,
  hasFixedUrl,
  hasRegion,
  type ImageModelOption,
  MINIMAX_SITES,
  type ModelSettings,
  needsKey,
  PROTOCOL_AUTH_METHODS,
  type Protocol,
  type Provider,
  PURPOSES,
  type PurposeSettings,
  type TextModelSettings,
} from '@green-fruit/shared';
import type { Kysely, Selectable } from 'kysely';
import { ApiError } from './errors.ts';
import { readMusicModels } from './music.ts';
import { readVideoDefault, readVideoModels } from './video-models.ts';
import { countRealVoices, SPEECH_MODELS } from './voices.ts';

export type ProviderRow = Selectable<ProvidersTable>;
type ModelRow = Selectable<TextModelsTable>;

export async function readModelSettings(
  db: Kysely<Database>,
  runtime: ModelRuntime,
): Promise<ModelSettings> {
  const purposes = await db.selectFrom('purpose_models').selectAll().orderBy('purpose').execute();
  const providers = await readProviders(db, runtime);
  const works = await db
    .selectFrom('works')
    .select(['id', 'name', 'video_model as videoModel', 'video_mode as videoMode'])
    .where('archived_at', 'is', null)
    .orderBy('updated_at', 'desc')
    .execute();
  const minimax = providers.find(({ protocol }) => protocol === 'minimax');
  return {
    canSaveKeys: runtime.secrets !== null,
    keyProblem: runtime.secrets ? null : NO_SECRETS_KEY,
    providers,
    // 拆剧本在前，和 PURPOSES 的先后一样。
    purposes: purposes
      .map(toPurpose)
      .sort((a, b) => PURPOSES.indexOf(a.purpose) - PURPOSES.indexOf(b.purpose)),
    imageModels: IMAGE_MODELS.map((model) =>
      toImageModel(findImageModel(model.id, minimax?.region) ?? model),
    ),
    videoModels: await readVideoModels(db, runtime),
    videoDefault: await readVideoDefault(db),
    musicModels: await readMusicModels(db, runtime),
    speech: { models: SPEECH_MODELS, characters: await countRealVoices(db) },
    works,
  };
}

export async function readProviders(
  db: Kysely<Database>,
  { secrets }: TextRuntime,
  id?: string,
): Promise<Provider[]> {
  const rows = await db
    .selectFrom('providers')
    .selectAll()
    .$if(id !== undefined, (query) => query.where('id', '=', id as string))
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  const models = await db
    .selectFrom('text_models')
    .selectAll()
    .$if(id !== undefined, (query) => query.where('provider_id', '=', id as string))
    .orderBy('id')
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    protocol: row.protocol,
    auth: row.auth,
    baseUrl: row.base_url,
    region: row.region,
    key: describeKey(row, secrets),
    disabledAt: row.disabled_at?.toISOString() ?? null,
    version: row.version,
    saveId: row.save_id,
    models: models.filter((model) => model.provider_id === row.id).map(toTextModel),
  }));
}

export const toTextModel = (row: ModelRow): TextModelSettings => ({
  id: row.id,
  providerId: row.provider_id,
  name: row.name,
  seesImages: row.sees_images,
  inputPerMillionCents: row.input_per_million_cents,
  outputPerMillionCents: row.output_per_million_cents,
  formatLevel: row.format_level,
  lastTest: completeConnectionTest(row.last_test),
  disabledAt: row.disabled_at?.toISOString() ?? null,
  version: row.version,
  saveId: row.save_id,
});

export const toPurpose = (row: Selectable<Database['purpose_models']>): PurposeSettings => ({
  purpose: row.purpose,
  modelId: row.model_id,
  image:
    row.provider_id && row.image_model
      ? { providerId: row.provider_id, modelId: row.image_model }
      : null,
  version: row.version,
  saveId: row.save_id,
});

function toImageModel(model: ImageModel): ImageModelOption {
  const { id, label, free, protocol, region, priceNote, operations } = model;
  return {
    ...{ id, label, free, region, priceNote },
    protocol: protocol ?? 'minimax',
    cents: {
      look_image: operations.sheet?.cents ?? null,
      location_image: operations.place?.cents ?? null,
    },
    otherCents: operations.angle?.cents ?? null,
  };
}

const NO_SECRETS_KEY = `服务器还没有配置主密钥，不能保存密钥。${HOW_TO_MAKE_SECRETS_KEY}`;

/** 主人填的连接方式。 */
export interface ConnectionInput {
  protocol: Protocol;
  auth: AuthMethod;
  baseUrl: string | null;
  region: string | null;
}

/** 在保存过的连接方式上加上这次的修改。换成另一种接口时，原来的地址或区域不再适用。 */
export function mergeConnection(
  before: ProviderRow,
  changes: { [Field in keyof ConnectionInput]?: ConnectionInput[Field] | undefined },
): ConnectionInput {
  const protocol = changes.protocol ?? before.protocol;
  // 固定的地址由 checkConnection 填。
  const hasNoUrl = protocol === 'bedrock' || hasFixedUrl(protocol);
  // 区域和站点的写法不同，换成另一种接口时要重新选。
  const keepsRegion = hasRegion(protocol) && protocol === before.protocol;
  return {
    protocol,
    auth: changes.auth ?? before.auth,
    baseUrl: changes.baseUrl ?? (hasNoUrl ? null : before.base_url),
    region: changes.region ?? (keepsRegion ? before.region : null),
  };
}

/** 请求和密钥会不会发到和以前不同的地方。 */
export const isMoved = (before: ProviderRow, after: Omit<KeyDestination, 'id'>) =>
  (['protocol', 'auth', 'base_url', 'region'] as const).some(
    (field) => before[field] !== after[field],
  );

/** 核对连接方式，得到要保存的几列。地址会整理成统一的写法。 */
export function checkConnection(
  { protocol, auth, baseUrl, region }: ConnectionInput,
  { allowedHosts, sandAi, minimax }: ModelRuntime,
) {
  const invalid = (message: string) => new ApiError(400, 'invalid_input', message);
  if (!PROTOCOL_AUTH_METHODS[protocol].includes(auth)) {
    throw invalid('这种接口不能用这个鉴权方式，请重新选择');
  }
  if (protocol === 'bedrock') {
    if (!region || MINIMAX_SITES.some((site) => site === region)) {
      throw invalid('请填写区域，例如 us-east-1');
    }
    if (baseUrl) throw invalid('Amazon Bedrock 不用填接口地址，填区域就可以');
    return { protocol, auth, region, base_url: null };
  }
  if (protocol === 'minimax') {
    const site = MINIMAX_SITES.find((one) => one === region);
    if (!site) throw invalid('请选择国内站还是国际站，两边的密钥不能混用');
    if (baseUrl) throw invalid('这个供应商的接口地址是固定的，不用填');
    return { protocol, auth, region: site, base_url: minimax.baseUrls[site] };
  }
  if (hasFixedUrl(protocol)) {
    if (baseUrl || region) throw invalid('这个供应商的接口地址是固定的，不用填');
    return { protocol, auth, region: null, base_url: sandAi.baseUrl };
  }
  if (region) throw invalid('这种接口不用填区域');
  if (!baseUrl) throw invalid('请填写接口地址');
  const checked = checkBaseUrl(baseUrl, protocol, allowedHosts);
  if ('problem' in checked) throw invalid(checked.problem);
  return { protocol, auth, region: null, base_url: checked.url };
}

/**
 * 得到密钥那几列要写的内容，undefined 表示不用改。before 是修改之前的样子，新建时没有。
 * 改了接口类型、鉴权方式、地址或区域，密钥就会发到别处，所以必须重新填，不能沿用。
 */
export function keyColumns(
  key: string | undefined,
  destination: KeyDestination,
  { secrets }: TextRuntime,
  before?: ProviderRow,
) {
  if (!needsKey(destination.auth)) {
    if (key) throw new ApiError(400, 'invalid_input', '这种鉴权方式不用密钥，请清空密钥再保存');
    return NO_KEY;
  }
  if (key) {
    if (!secrets) throw new ApiError(409, 'secrets_key_missing', NO_SECRETS_KEY);
    return sealKey(secrets, key, destination);
  }
  if (!before) throw new ApiError(400, 'key_required', '请填写密钥');
  if (isMoved(before, destination)) {
    throw new ApiError(
      400,
      'key_required',
      '改了接口类型、地址、区域或鉴权方式，要重新填写密钥。这样别人就不能靠改地址拿到已经保存的密钥',
    );
  }
  return undefined;
}
