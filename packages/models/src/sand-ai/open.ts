import type { Database, ProvidersTable } from '@green-fruit/db';
import type { MediaStore } from '@green-fruit/media';
import {
  hasFixedUrl,
  isSelfHosted,
  needsKey,
  PROTOCOL_LABELS,
  type SelfHostedProtocol,
  type VideoMode,
  type VideoProtocol,
} from '@green-fruit/shared';
import { type Kysely, type Selectable, sql } from 'kysely';
import { findMusicModel, type MusicVendor } from '../music.ts';
import { videoModelOf } from '../registry.ts';
import {
  createSelfHostedMusicVendor,
  createSelfHostedVendor,
  findKit,
} from '../self-hosted/index.ts';
import { openKey } from '../text/store.ts';
import type { VendorIdentity, VideoVendor } from '../video.ts';
import type { ModelRuntime } from './settings.ts';
import { type AssetCache, createSandAiVendor } from './vendor.ts';

type ProviderRow = Selectable<ProvidersTable>;

/** 现在的密钥属于哪个账户。每次保存密钥都会换一个随机数，所以它能认出密钥有没有换过，又不透露密钥。 */
export const accountOf = ({
  id,
  protocol,
  key_nonce,
}: Pick<ProviderRow, 'id' | 'protocol' | 'key_nonce'>) =>
  // 自部署的没有账户：换了隧道的端口仍是同一台机器，换了机器就查不到，照“没有这个任务”处理。
  isSelfHosted(protocol) ? id : (key_nonce?.toString('hex') ?? '');

/** 解开视频供应商的密钥，不用密钥的为 null。不能用时返回可以直接显示的原因。 */
export function openVideoKey(
  provider: ProviderRow,
  runtime: ModelRuntime,
): { key: string | null } | { problem: string } {
  if (!needsKey(provider.auth)) return { key: null };
  const opened = openKey(provider, runtime.secrets);
  if (!opened) return { problem: `供应商“${provider.name}”还没有填密钥` };
  if ('problem' in opened) return opened;
  // 地址也写在密钥的校验内容里。服务器换了官方接口的地址，就要由管理员重新填密钥，不自动发到新地址。
  if (hasFixedUrl(provider.protocol) && provider.base_url !== runtime.sandAi.baseUrl) {
    return { problem: `供应商“${provider.name}”的接口地址换过了，请管理员重新填写密钥` };
  }
  return opened;
}

const findProvider = (db: Kysely<Database>, protocol: VideoProtocol | SelfHostedProtocol) =>
  db.selectFrom('providers').selectAll().where('protocol', '=', protocol).executeTakeFirst();

/**
 * 现在能不能用这个视频模型，或者自己部署的别的模型，提交新任务。providerId 是要用的供应商，模拟的为 null。
 * 不能用时返回可以直接显示的原因。
 */
export async function checkVideoModel(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  { protocol, label }: { protocol: VideoProtocol | SelfHostedProtocol | null; label: string },
): Promise<{ providerId: string | null } | { problem: string }> {
  if (!protocol) return { providerId: null };
  const provider = await findProvider(db, protocol);
  if (!provider && isSelfHosted(protocol)) {
    return {
      problem: `还没有设置 ${label}。请管理员在“模型”页添加供应商“${PROTOCOL_LABELS[protocol]}”，填写地址`,
    };
  }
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

/** 现在不能用的原因，以及已经交出去的最多等多久，见 VideoVendor.giveUpAfterMs。 */
export type UnusableVendor = { problem: string } & Pick<VideoVendor, 'giveUpAfterMs'>;

/**
 * 按任务提交时的供应商，打开真实的视频接口。不能用时返回原因。
 * 停用只挡住还没有提交的：已经提交的花了钱，要接着查询和下载。
 */
export async function openVideoVendor(
  db: Kysely<Database>,
  media: MediaStore,
  runtime: ModelRuntime,
  job: VideoJobIdentity,
): Promise<VideoVendor | UnusableVendor> {
  const provider =
    job.provider_id &&
    (await db
      .selectFrom('providers')
      .selectAll()
      .where('id', '=', job.provider_id)
      .executeTakeFirst());
  const protocol = videoModelOf(job)?.protocol;
  if (!provider || !protocol || provider.protocol !== protocol) {
    return { problem: '找不到这个任务要用的供应商' };
  }
  if (provider.disabled_at && job.status === 'queued') {
    return { problem: `供应商“${provider.name}”已经停用` };
  }
  const opened = openVideoKey(provider, runtime);
  if (isSelfHosted(protocol)) {
    const kit = findKit(job.model);
    if (!kit || 'problem' in opened) {
      const problem = 'problem' in opened ? opened.problem : `没有 ${job.model} 这个模型了`;
      return { problem, giveUpAfterMs: runtime.selfHosted.giveUpAfterMs };
    }
    return createSelfHostedVendor(kit, {
      ...{ runtime, media, key: opened.key, account: accountOf(provider) },
      name: provider.name,
      baseUrl: provider.base_url ?? '',
    });
  }
  if ('problem' in opened) return opened;
  return createSandAiVendor({
    ...{ runtime, media, key: opened.key ?? '', account: accountOf(provider) },
    model: job.model,
    mode: job.video_mode ?? 'realtime',
    assets: createAssetCache(db, provider),
  });
}

/** 按任务提交时的供应商，打开做音乐的接口。不能用时返回原因。接别家的时候，在这里按 protocol 分开。 */
export async function openMusicVendor(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  job: VendorIdentity & { provider_id: string | null },
): Promise<MusicVendor | { problem: string }> {
  const model = job.simulated ? undefined : findMusicModel(job.model);
  const provider =
    job.provider_id &&
    (await db
      .selectFrom('providers')
      .selectAll()
      .where('id', '=', job.provider_id)
      .executeTakeFirst());
  if (!model || !provider || provider.protocol !== model.protocol) {
    return { problem: '找不到这个任务要用的供应商' };
  }
  if (provider.disabled_at) return { problem: `供应商“${provider.name}”已经停用` };
  const opened = openVideoKey(provider, runtime);
  if ('problem' in opened) return opened;
  return createSelfHostedMusicVendor(model, {
    ...{ runtime, key: opened.key, name: provider.name },
    baseUrl: provider.base_url ?? '',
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
