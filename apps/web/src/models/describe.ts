import {
  type ConnectionTest,
  hasFixedModels,
  type ImageModelOption,
  MINIMAX_SITE_LABELS,
  type MinimaxSite,
  type ModelSettings,
  type PicturePurpose,
  type Protocol,
  type Provider,
} from '@green-fruit/shared';
import { ago } from '../ago.ts';
import { formatPrice, formatYuan } from '../money.ts';
import type { Tone } from '../ui/Badge.tsx';
import { purposeOf } from './kinds.ts';

/** 每种接口适合什么情况，要准备什么，以及怎么填。name 是新建时先填好的名称，可以改。 */
export const PROTOCOL_GUIDES: Record<
  Protocol,
  { fits: string; prepare: string; address: string; model: string; name: string; baseUrl: string }
> = {
  openai: {
    fits: '大多数模型服务都支持，例如 OpenAI、DeepSeek、MiniMax，以及自己运行的 Ollama 和 vLLM。',
    prepare: '接口地址、密钥、模型名',
    name: 'OpenAI 兼容',
    baseUrl: '',
    address: '不带 /chat/completions，例如 https://api.openai.com/v1 或 https://api.deepseek.com',
    model: '照供应商文档里的写法，例如 deepseek-flash',
  },
  anthropic: {
    fits: 'Claude 官方接口，以及兼容它的服务，例如 DeepSeek 和 MiniMax。',
    prepare: '接口地址、密钥、模型名',
    name: 'Claude',
    baseUrl: 'https://api.anthropic.com',
    address:
      '不带 /v1/messages。官方就是 https://api.anthropic.com，MiniMax 是 https://api.minimax.cn/anthropic',
    model: '照供应商文档里的写法，例如 claude-opus-5-6',
  },
  sand_ai: {
    fits: '用 MAGI-2 或 MAGI-2.5 生成视频，会真的花钱。用的是 Sand.ai 国内站，按秒收费。',
    prepare: '开放平台的 API 密钥。要先在它的网站实名认证、充值',
    name: 'Sand.ai',
    baseUrl: '',
    address: '',
    model: '',
  },
  self_hosted_magi: {
    fits: '自己在有 GPU 的机器上用 vLLM-Omni 部署的 MAGI-2。真的生成，studio 不另外计费。',
    prepare: '机器的地址。经过隧道连的，填隧道在这台服务器上的地址',
    name: '我的机器',
    baseUrl: '',
    address: '不带 /v1。127.0.0.1 和 localhost 可以直接用 http，例如 http://127.0.0.1:8000',
    model: '',
  },
  self_hosted_h3: {
    fits: '自己在有 GPU 的机器上用 vLLM-Omni 部署的 MiniMax H3，FastH3（草稿）和原版（定稿）都行。真的生成，studio 不另外计费。',
    prepare: '机器的地址。经过隧道连的，填隧道在这台服务器上的地址',
    name: 'H3 视频机器',
    baseUrl: '',
    address: '不带 /v1。127.0.0.1 和 localhost 可以直接用 http，例如 http://127.0.0.1:8000',
    model: '',
  },
  self_hosted_h3_image: {
    fits: '自己在有 GPU 的机器上用 vLLM-Omni 部署的 MiniMax-H3-Image，给角色和地点出图。真的画，studio 不另外计费。',
    prepare: '机器的地址。它和做视频的 H3 是两个服务，端口不一样',
    name: 'H3 图片机器',
    baseUrl: '',
    address: '不带 /v1。127.0.0.1 和 localhost 可以直接用 http，例如 http://127.0.0.1:8001',
    model: '',
  },
  self_hosted_yue2: {
    fits: '自己部署的 YuE2，照仓库里 deploy/yue2 的办法。给歌词和风格，出带人声的歌，也给歌对歌词、分人声。真的做，studio 不另外计费。',
    prepare: '机器的地址，平常是 tunnel.sh 打开的那个',
    name: '唱歌机器',
    baseUrl: '',
    address: '照 deploy/yue2 部署的是 http://127.0.0.1:18004',
    model: '',
  },
  self_hosted_stable_audio: {
    fits: '自己部署的 Stable Audio 3，照仓库里 deploy/music 的办法。给描述和秒数，出没有人声的配乐。真的做，studio 不另外计费。',
    prepare: '机器的地址，平常是 tunnel.sh 打开的那个。它和唱歌的是两个服务，端口不一样',
    name: '配乐机器',
    baseUrl: '',
    address: '照 deploy/music 部署的是 http://127.0.0.1:18003',
    model: '',
  },
  minimax: {
    fits: '用 MiniMax 官方的音色给角色配音，会真的花钱，按字数收费。',
    prepare: '开放平台的 API 密钥，要按量付费的那种。先实名认证、充值',
    name: 'MiniMax',
    baseUrl: '',
    address: '',
    model: '',
  },
  bedrock: {
    fits: '已经有 AWS 账号，想用 Amazon Bedrock 上的模型，不只是 Claude。',
    prepare: '区域、模型编号，以及服务器的 AWS 身份或 Bedrock API 密钥',
    name: 'AWS',
    baseUrl: '',
    address: '例如 us-east-1',
    model: '新模型要填推理配置编号，例如 global.anthropic.claude-opus-5-6',
  },
};

/** 新建时先填好的名称。名称不能重复，已经有了就接着编号。 */
export function suggestName(protocol: Protocol, providers: readonly Pick<Provider, 'name'>[]) {
  const { name } = PROTOCOL_GUIDES[protocol];
  const taken = new Set(providers.map((provider) => provider.name.toLowerCase()));
  let suggested = name;
  for (let next = 2; taken.has(suggested.toLowerCase()); next += 1) suggested = `${name} ${next}`;
  return suggested;
}

export const defaultModelId = (settings: ModelSettings) =>
  purposeOf(settings, 'split_script')?.modelId ?? null;

/** 主按钮“测试连接”用哪个模型：正在用作默认的优先，其次是第一个启用的。 */
export function modelToTest(provider: Provider, defaultId: string | null) {
  const usable = provider.models.filter((model) => !model.disabledAt);
  return usable.find(({ id }) => id === defaultId) ?? usable[0] ?? null;
}

/** 最近一次测试，不管用的是哪个模型。 */
export function latestTest(provider: Provider) {
  return provider.models
    .filter((model) => model.lastTest !== null)
    .map((model) => ({ model, test: model.lastTest as ConnectionTest }))
    .sort((a, b) => b.test.testedAt.localeCompare(a.test.testedAt))[0];
}

/** 供应商现在怎样。 */
export function describeProvider(
  provider: Provider,
  now: number,
): { tone: Tone | undefined; text: string } {
  if (provider.disabledAt) return { tone: undefined, text: '已停用' };
  if (provider.key && !provider.key.usable) {
    return { tone: 'bad', text: '密钥解不开，要重新填' };
  }
  // 模型固定的供应商每次现查，不留记录。
  if (hasFixedModels(provider.protocol)) {
    return { tone: undefined, text: provider.key ? '已填密钥' : '已填地址' };
  }
  const latest = latestTest(provider);
  if (!latest) return { tone: undefined, text: '还没有测试' };
  const when = ago(latest.test.testedAt, now);
  return latest.test.ok
    ? { tone: 'ok', text: `已连接，${when}测试正常` }
    : { tone: 'bad', text: `${when}测试没有通过` };
}

/** 从哪一页过来的，设置好之后回去。只认自己网站里的页面，不能被链接带到别处；参数只认是哪一集。 */
export function returnPath(search: string): string | null {
  const from = new URLSearchParams(search).get('from');
  return from &&
    /^\/(works|episodes|shots|looks|locations|characters)\/[\w/-]+(\?episode=[\w-]+)?$/.test(from)
    ? from
    : null;
}
export function describeReturn(path: string): string {
  if (/^\/works\/[\w-]+\/script/.test(path)) return '回到剧本';
  if (/^\/works\/[\w-]+$/.test(path)) return '回到作品设置';
  if (/^\/episodes\/[\w-]+$/.test(path)) return '回到画布';
  if (/^\/works\/[\w-]+\/music$/.test(path)) return '回到音乐';
  if (/^\/episodes\/[\w-]+\/final$/.test(path)) return '回到成片';
  if (/^\/episodes\/[\w-]+\/shots$/.test(path)) return '回到这一集';
  if (path.startsWith('/shots/')) return '回到镜头';
  if (/^\/(looks|locations|characters)\/|\/settings$/.test(path)) return '回到设定';
  return '回到刚才的页面';
}

/** 一个用途每张多少钱。地点的全景和其他角度不一样时都写。 */
export function describeImagePrice(
  { cents, otherCents, free }: Pick<ImageModelOption, 'cents' | 'otherCents' | 'free'>,
  purpose: PicturePurpose,
): string | null {
  const own = cents[purpose];
  if (own === null) return null;
  if (free) return formatPrice(own, false, free);
  const isSame = purpose !== 'location_image' || otherCents === null || otherCents === own;
  return isSame ? formatYuan(own) : `${formatYuan(own)}，其他角度 ${formatYuan(otherCents)}`;
}

/** 连到哪里。MiniMax 的地址是固定的，写站点。 */
export const describeAddress = ({
  protocol,
  baseUrl,
  region,
}: Pick<Provider, 'protocol' | 'baseUrl' | 'region'>) =>
  protocol === 'minimax' ? MINIMAX_SITE_LABELS[region as MinimaxSite] : (baseUrl ?? region);
