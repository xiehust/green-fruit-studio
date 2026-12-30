import type { Database, ProvidersTable } from '@green-fruit/db';
import {
  MINIMAX_SITE_LABELS,
  MINIMAX_SITES,
  type MinimaxSite,
  PROTOCOL_LABELS,
} from '@green-fruit/shared';
import type { Kysely, Selectable } from 'kysely';
import type { ModelRuntime } from '../sand-ai/settings.ts';
import type { SpeechVendor } from '../speech.ts';
import { openKey } from '../text/store.ts';
import type { VendorIdentity } from '../video.ts';
import { MINIMAX } from './sites.ts';
import { createMinimaxSpeechVendor } from './speech.ts';

type ProviderRow = Selectable<ProvidersTable>;

const siteOf = ({ region }: Pick<ProviderRow, 'region'>): MinimaxSite =>
  MINIMAX_SITES.find((site) => site === region) ?? 'cn';

/** 解开密钥，写明会发到哪个站点。不能用时返回可以直接显示的原因。 */
export function openMinimaxKey(
  provider: ProviderRow,
  runtime: ModelRuntime,
): { site: MinimaxSite; key: string } | { problem: string } {
  const opened = openKey(provider, runtime.secrets);
  if (!opened) return { problem: `供应商“${provider.name}”还没有填密钥` };
  if ('problem' in opened) return opened;
  const site = siteOf(provider);
  // 地址也写在密钥的校验内容里。程序里的地址换了，要由管理员重新填密钥，不自动发到新地址。
  if (provider.base_url !== runtime.minimax.baseUrls[site]) {
    return { problem: `供应商“${provider.name}”的接口地址换过了，请管理员重新填写密钥` };
  }
  return { site, key: opened.key };
}

/** 真实的音色现在能不能用，用哪个供应商、哪个站点。 */
export interface MinimaxAccess {
  /** 还没有添加过供应商时为 null。 */
  provider: { id: string; name: string } | null;
  /** 价格和音色照这个站点的。没有供应商时按国内站算，只用来估价。 */
  site: MinimaxSite;
  problem: string | null;
}

export async function readMinimaxAccess(
  db: Kysely<Database>,
  runtime: ModelRuntime,
): Promise<MinimaxAccess> {
  const row = await db
    .selectFrom('providers')
    .selectAll()
    .where('protocol', '=', 'minimax')
    .executeTakeFirst();
  if (!row) {
    return {
      provider: null,
      site: 'cn',
      problem: `还不能用真实的音色。请管理员在“模型”页添加供应商“${PROTOCOL_LABELS.minimax}”并填写密钥`,
    };
  }
  const opened = openMinimaxKey(row, runtime);
  const problem = row.disabled_at
    ? `供应商“${row.name}”已经停用`
    : 'problem' in opened
      ? opened.problem
      : null;
  return { provider: { id: row.id, name: row.name }, site: siteOf(row), problem };
}

/** 任务里和供应商有关的部分。input 里有提交时用的站点。 */
export type SpeechJobIdentity = VendorIdentity & { provider_id: string | null; input: object };

/** 按任务提交时的供应商和站点打开。不能用时返回原因。 */
export async function openMinimaxSpeech(
  db: Kysely<Database>,
  runtime: ModelRuntime,
  { provider_id, input }: SpeechJobIdentity,
): Promise<SpeechVendor | { problem: string }> {
  const provider =
    provider_id === null
      ? undefined
      : await db
          .selectFrom('providers')
          .selectAll()
          .where('id', '=', provider_id)
          .executeTakeFirst();
  if (provider?.protocol !== 'minimax') {
    return { problem: '找不到这个任务要用的供应商' };
  }
  if (provider.disabled_at) return { problem: `供应商“${provider.name}”已经停用` };
  const opened = openMinimaxKey(provider, runtime);
  if ('problem' in opened) return opened;
  const { site } = input as { site?: MinimaxSite };
  if (site !== opened.site) {
    return {
      problem: `提交之后，供应商“${provider.name}”换成了${MINIMAX_SITE_LABELS[opened.site]}，价格不一样`,
    };
  }
  return {
    ...createMinimaxSpeechVendor({ runtime, ...opened }),
    requestsPerMinute: runtime.minimax.requestsPerMinute ?? MINIMAX[opened.site].requestsPerMinute,
  };
}
