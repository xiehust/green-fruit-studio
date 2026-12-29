import type { Database, ProvidersTable, TextModelsTable } from '@green-fruit/db';
import {
  type AuthMethod,
  type ConnectionTest,
  type FormatLevel,
  isVideoProtocol,
  needsKey,
  type Protocol,
  PURPOSE_LABELS,
  type SavedKey,
  type TextPurpose,
} from '@green-fruit/shared';
import type { Kysely, Selectable } from 'kysely';
import { type TextModel, TextModelError, type TextUsage } from '../text.ts';
import { textCents } from '../text-price.ts';
import { type AllowedHosts, parseAllowedHosts } from './address.ts';
import { type ClientOptions, createTextModel, type TextConnection } from './create.ts';
import { createSecretBox, HOW_TO_MAKE_SECRETS_KEY, type SecretBox } from './secrets.ts';

type ProviderRow = Selectable<ProvidersTable>;
type ModelRow = Selectable<TextModelsTable>;

/** 使用文字模型需要的服务器配置。 */
export interface TextRuntime extends ClientOptions {
  /** 没有配置主密钥时为 null。 */
  secrets: SecretBox | null;
  allowedHosts: AllowedHosts;
}

/** 从环境变量读取。接口服务和后台任务进程用同一份配置，写错时抛出。 */
export const textRuntimeFromEnv = (env: NodeJS.ProcessEnv = process.env): TextRuntime => ({
  secrets: createSecretBox(env.SECRETS_KEY),
  allowedHosts: parseAllowedHosts(env.MODEL_ALLOWED_HOSTS ?? ''),
});

/** 密钥会发到哪里、怎么发。改了其中任何一项，就必须重新填密钥。 */
export interface KeyDestination {
  id: string;
  protocol: Protocol;
  auth: AuthMethod;
  base_url: string | null;
  region: string | null;
}

/**
 * 密文属于哪个供应商的哪一项，以及会发到哪里。发到哪里也写进去，
 * 能改数据库的人就不能靠改地址，让服务器把密钥发给自己。
 */
const keyContext = ({ id, protocol, auth, base_url, region }: KeyDestination) => [
  'providers',
  id.toLowerCase(),
  'api_key',
  protocol,
  auth,
  base_url ?? '',
  region ?? '',
];

/** 太短的密钥不显示末 4 位，否则露出的部分太多。 */
const LAST4_MIN_LENGTH = 12;

/** 加密一个密钥，得到要写进 providers 表的几列。 */
export function sealKey(secrets: SecretBox, key: string, destination: KeyDestination) {
  const { ciphertext, nonce, masterFingerprint } = secrets.seal(key, keyContext(destination));
  return {
    key_ciphertext: ciphertext,
    key_nonce: nonce,
    key_master: masterFingerprint,
    key_last4: key.length >= LAST4_MIN_LENGTH ? key.slice(-4) : '',
  };
}
export const NO_KEY = {
  key_ciphertext: null,
  key_nonce: null,
  key_master: null,
  key_last4: null,
};

/** 解开保存的密钥。解不开时说明原因，不抛出。没有填过时为 null。 */
export function openKey(
  row: ProviderRow,
  secrets: SecretBox | null,
): { key: string } | { problem: string } | null {
  if (!row.key_ciphertext || !row.key_nonce || !row.key_master) return null;
  if (!secrets) {
    return {
      problem: `服务器没有配置主密钥，解不开保存的密钥。请恢复原来的 SECRETS_KEY；找不到的话，${HOW_TO_MAKE_SECRETS_KEY}，然后重新填写密钥`,
    };
  }
  if (secrets.masterFingerprint !== row.key_master) {
    return { problem: '服务器的主密钥换过了，解不开以前保存的密钥，请重新填写' };
  }
  try {
    const sealed = {
      ciphertext: row.key_ciphertext,
      nonce: row.key_nonce,
      masterFingerprint: row.key_master,
    };
    return { key: secrets.open(sealed, keyContext(row)) };
  } catch {
    return { problem: '保存的密钥和这个供应商对不上，可能被改动过，请重新填写' };
  }
}

/** 界面上能看到的密钥情况。 */
export function describeKey(row: ProviderRow, secrets: SecretBox | null): SavedKey | null {
  const opened = openKey(row, secrets);
  if (!opened) return null;
  const problem = 'problem' in opened ? opened.problem : null;
  return { last4: row.key_last4 ?? '', usable: problem === null, problem };
}

/** 连上一个模型需要的全部内容，包括解密后的密钥。不能用时抛出 TextModelError。 */
export function connectionOf(
  provider: ProviderRow,
  model: ModelRow,
  secrets: SecretBox | null,
): TextConnection {
  const opened = openKey(provider, secrets);
  if (opened && 'problem' in opened) throw new TextModelError('unauthorized', opened.problem);
  if (!opened && needsKey(provider.auth)) {
    throw new TextModelError('unauthorized', `供应商“${provider.name}”还没有填密钥`);
  }
  const common = { model: model.name, key: opened?.key ?? null };
  if (provider.protocol === 'bedrock') {
    return { ...common, protocol: 'bedrock', region: provider.region ?? '' };
  }
  const { protocol, auth, base_url } = provider;
  if (isVideoProtocol(protocol)) {
    throw new TextModelError('rejected', `供应商“${provider.name}”是视频供应商，没有语言模型`);
  }
  return { ...common, protocol, auth, baseUrl: base_url ?? '' };
}

export interface OpenedTextModel {
  /** text_models 的编号。用过它的任务要用外键引用，这样它就只能停用，不能删除。 */
  id: string;
  model: TextModel;
  /** 按主人填的单价算出多少分，向上取整。没有填单价或没有用量时为 null。 */
  costCents(usage: TextUsage | null): number | null;
}

/** 打开某个用途的默认模型。没有设置、已经停用或密钥解不开时抛出 TextModelError。 */
export async function openDefaultTextModel(
  db: Kysely<Database>,
  runtime: TextRuntime,
  purpose: TextPurpose,
): Promise<OpenedTextModel> {
  const row = await db
    .selectFrom('purpose_models')
    .select('model_id')
    .where('purpose', '=', purpose)
    .executeTakeFirst();
  if (!row?.model_id) {
    throw new TextModelError(
      'model_not_found',
      `还没有选“${PURPOSE_LABELS[purpose]}”用哪个模型，请管理员在“模型”页设置`,
    );
  }
  return openTextModel(db, runtime, row.model_id);
}

/** 打开一个已经保存的模型。 */
export async function openTextModel(
  db: Kysely<Database>,
  runtime: TextRuntime,
  id: string,
): Promise<OpenedTextModel> {
  const model = await db
    .selectFrom('text_models')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  const provider =
    model &&
    (await db
      .selectFrom('providers')
      .selectAll()
      .where('id', '=', model.provider_id)
      .executeTakeFirst());
  if (!provider) throw new TextModelError('model_not_found', '没有这个模型，可能刚被删除');
  if (model.disabled_at || provider.disabled_at) {
    throw new TextModelError('rejected', `模型“${provider.name} · ${model.name}”已经停用`);
  }

  return {
    id: model.id,
    model: createTextModel(connectionOf(provider, model, runtime.secrets), {
      ...runtime,
      label: `${provider.name} · ${model.name}`,
      formatLevel: model.format_level,
      onFormatLevel: async (level) => {
        // 请求期间设置改过的话，这个结果说的是以前的连接方式，不要。
        await recordObservation(db, { provider, model }, { format_level: level });
      },
    }),
    costCents: (usage) => textCostCents(model, usage),
  };
}

type Versioned = { id: string; version: number };

/**
 * 记下从一次请求得知的情况。请求期间供应商或模型的设置改过，就不记，返回 false：它说的是以前的设置。
 * 先锁住供应商再核对版本。写在更新的条件里不够：保存新地址的事务还没提交时，条件里看到的仍是旧版本。
 */
export const recordObservation = (
  db: Kysely<Database>,
  { provider, model }: { provider: Versioned; model: Versioned },
  values: { format_level?: FormatLevel; last_test?: ConnectionTest },
): Promise<boolean> =>
  db.transaction().execute(async (trx) => {
    const current = await trx
      .selectFrom('providers')
      .select('version')
      .where('id', '=', provider.id)
      .forShare()
      .executeTakeFirst();
    if (current?.version !== provider.version) return false;
    const { last_test, ...rest } = values;
    const result = await trx
      .updateTable('text_models')
      .set({ ...rest, ...(last_test ? { last_test: JSON.stringify(last_test) } : {}) })
      .where('id', '=', model.id)
      .where('version', '=', model.version)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  });

/** 没有填单价或没有用量时为 null。 */
export function textCostCents(
  prices: Pick<ModelRow, 'input_per_million_cents' | 'output_per_million_cents'>,
  usage: TextUsage | null,
): number | null {
  const { input_per_million_cents: input, output_per_million_cents: output } = prices;
  if (!usage || input === null || output === null) return null;
  return textCents({ inputPerMillionCents: input, outputPerMillionCents: output }, usage);
}
