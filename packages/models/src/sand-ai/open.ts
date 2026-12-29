import type { Database, ProvidersTable } from '@green-fruit/db';
import type { MediaStore } from '@green-fruit/media';
import { PROTOCOL_LABELS, type VideoMode, type VideoProtocol } from '@green-fruit/shared';
import { type Kysely, type Selectable, sql } from 'kysely';
import { videoModelOf } from '../registry.ts';
import { openKey } from '../text/store.ts';
import type { VendorIdentity, VideoVendor } from '../video.ts';
import type { ModelRuntime } from './settings.ts';
import { type AssetCache, createSandAiVendor } from './vendor.ts';

type ProviderRow = Selectable<ProvidersTable>;

/** 现在的密钥属于哪个账户。每次保存密钥都会换一个随机数，所以它能认出密钥有没有换过，又不透露密钥。 */
export const accountOf = ({ key_nonce }: Pick<ProviderRow, 'key_nonce'>) =>
  key_nonce?.toString('hex') ?? '';

/** 解开视频供应商的密钥。不能用时返回可以直接显示的原因。 */
export function openVideoKey(
  provider: ProviderRow,
  runtime: ModelRuntime,
): { key: string } | { problem: string } {
  const opened = openKey(provider, runtime.secrets);
  if (!opened) return { problem: `供应商“${provider.name}”还没有填密钥` };
  if ('problem' in opened) return opened;
  // 地址也写在密钥的校验内容里。服务器换了地址，就要由管理员重新填密钥，不自动发到新地址。
  if (provider.base_url !== runtime.sandAi.baseUrl) {
    return { problem: `供应商“${provider.name}”的接口地址换过了，请管理员重新填写密钥` };
  }
  return opened;
}

const findProvider = (db: Kysely<Database>, protocol: VideoProtocol) =>
  db.selectFrom('providers').selectAll().where('protocol', '=', protocol).executeTakeFirst();

/**
 * 现在能不能用这个模型提交新任务。providerId 是要用的供应商，模拟的为 null。
 * 不能用时返回可以直接显示的原因。
 */
export async function checkVideoModel(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  { protocol, label }: { protocol: VideoProtocol | null; label: string },
): Promise<{ providerId: string | null } | { problem: string }> {
  if (!protocol) return { providerId: null };
  const provider = await findProvider(db, protocol);
  if (!provider) {
    return {
      problem: `还不能用 ${label}：没有密钥。请管理员在“模型”页添加供应商“${PROTOCOL_LABELS[protocol]}”并填写密钥`,
    };
  }
  if (provider.disabled_at) {
    return { problem: `还不能用 ${label}：供应商“${provider.name}”已经停用` };
  }
  const opened = openVideoKey(provider, runtime);
  if ('problem' in opened) return { problem: `还不能用 ${label}：${opened.problem}` };
  return { providerId: provider.id };
}

/** 任务里和供应商有关的部分。 */
export type VideoJobIdentity = VendorIdentity & {
  provider_id: string | null;
  status: string;
  video_mode: VideoMode | null;
};

/**
 * 按任务提交时的供应商，打开真实的视频接口。不能用时返回原因。
 * 停用只挡住还没有提交的：已经提交的花了钱，要接着查询和下载。
 */
export async function openSandAiVendor(
  db: Kysely<Database>,
  media: MediaStore,
  runtime: ModelRuntime,
  job: VideoJobIdentity,
): Promise<VideoVendor | { problem: string }> {
  const provider =
    job.provider_id &&
    (await db
      .selectFrom('providers')
      .selectAll()
      .where('id', '=', job.provider_id)
      .executeTakeFirst());
  if (!provider || videoModelOf(job)?.protocol !== 'sand_ai') {
    return { problem: '找不到这个任务要用的供应商' };
  }
  if (provider.disabled_at && job.status === 'queued') {
    return { problem: `供应商“${provider.name}”已经停用` };
  }
  const opened = openVideoKey(provider, runtime);
  if ('problem' in opened) return opened;
  return createSandAiVendor({
    runtime,
    key: opened.key,
    account: accountOf(provider),
    mode: job.video_mode ?? 'realtime',
    media,
    assets: createAssetCache(db, provider),
  });
}

/** 素材属于密钥所在的账户。换了密钥就清空，见接口服务里修改供应商的地方。 */
function createAssetCache(db: Kysely<Database>, provider: ProviderRow): AssetCache {
  return {
    async find(mediaId) {
      const row = await db
        .selectFrom('vendor_assets')
        .select('asset_id')
        .where('provider_id', '=', provider.id)
        .where('media_id', '=', mediaId)
        .executeTakeFirst();
      return row?.asset_id ?? null;
    },
    async save(mediaId, assetId) {
      // 上传期间换过密钥的话，这个编号属于原来的账户，不记。
      await db
        .insertInto('vendor_assets')
        .columns(['provider_id', 'media_id', 'asset_id'])
        .expression((eb) =>
          eb
            .selectFrom('providers')
            .select((one) => [
              'providers.id',
              sql<string>`${mediaId}::uuid`.as('media_id'),
              one.val(assetId).as('asset_id'),
            ])
            .where('id', '=', provider.id)
            .where('version', '=', provider.version)
            .forShare(),
        )
        .onConflict((conflict) =>
          conflict.columns(['provider_id', 'media_id']).doUpdateSet({ asset_id: assetId }),
        )
        .execute();
    },
    async forget(mediaIds) {
      if (mediaIds.length === 0) return;
      await db
        .deleteFrom('vendor_assets')
        .where('provider_id', '=', provider.id)
        .where('media_id', 'in', mediaIds)
        .execute();
    },
  };
}
