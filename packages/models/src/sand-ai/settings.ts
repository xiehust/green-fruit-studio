import { MACHINE_WAIT_MINUTES, MINIMAX_SITES, type MinimaxSite } from '@green-fruit/shared';
import { MINIMAX } from '../minimax/sites.ts';
import { bareHost, isAllowed } from '../text/address.ts';
import { type TextRuntime, textRuntimeFromEnv } from '../text/store.ts';

/** 国内站。密钥只会发到这里。 */
const DEFAULT_BASE_URL = 'https://api.sandai.cn';
/** 官方文档没有写结果文件放在哪个域名，这几个是官方自己的域名。 */
const DOWNLOAD_DOMAINS = ['sandai.cn', 'sand.ai', 'magi.world'];

/** 官方建议单个任务每 10 秒查一次。 */
export const POLL_INTERVAL_MS = 10_000;
/** 自部署的单个任务每 5 秒查一次，等得久了更慢。 */
const SELF_HOSTED_POLL_MS = 5000;
/** 官方的默认值。 */
const BATCH_HOURS = 72;

/** 使用真实模型需要的全部服务器配置。 */
export interface ModelRuntime extends TextRuntime {
  sandAi: {
    baseUrl: string;
    /** 结果文件只从这些域名和它们的子域名下载。 */
    downloadDomains: readonly string[];
    /** 单个任务隔多久查一次。只在测试时改。 */
    pollIntervalMs: number;
    /** 批量任务最多等多少小时，到时没有做完就算过期，不收费。 */
    batchHours: number;
  };
  minimax: {
    /** 每个站点的接口地址。密钥只会发到这里。 */
    baseUrls: Record<MinimaxSite, string>;
    /** 每分钟最多合成几次。只在测试时改，平常照站点的。 */
    requestsPerMinute: number | null;
  };
  /** 自己部署的 MAGI-2。地址由主人在网页里填，存在 providers 表。 */
  selfHosted: {
    /** 单个任务隔多久查一次。只在测试时改。 */
    pollIntervalMs: number;
    /** 一直没有进展时，等多久就不再等，见 VideoVendor.giveUpAfterMs。只在测试时改。 */
    giveUpAfterMs: { submit: number; query: number };
  };
}

/** 从环境变量读取。接口服务和后台任务进程用同一份配置，写错时抛出，拒绝启动。 */
export function modelRuntimeFromEnv(env: NodeJS.ProcessEnv = process.env): ModelRuntime {
  const runtime = textRuntimeFromEnv(env);
  const fixedUrl = (name: string, official: string) => {
    const value = env[name] || official;
    const url = URL.parse(value);
    if (url && url.origin === value && canUse(url, runtime)) return value;
    throw new Error(
      `${name} 只在测试时使用，要写成 https://主机，不带路径。用 http 的本机地址时，还要在 MODEL_ALLOWED_HOSTS 里放行`,
    );
  };
  const baseUrl = fixedUrl('SAND_AI_BASE_URL', DEFAULT_BASE_URL);
  const minimaxUrls = MINIMAX_SITES.map((site) => [
    site,
    fixedUrl(`MINIMAX_${site.toUpperCase()}_BASE_URL`, MINIMAX[site].baseUrl),
  ]);
  const requestsPerMinute = Number(env.MINIMAX_REQUESTS_PER_MINUTE || 0);
  if (!(requestsPerMinute >= 0)) throw new Error('MINIMAX_REQUESTS_PER_MINUTE 必须是大于 0 的数');
  const extra = (env.SAND_AI_DOWNLOAD_DOMAINS ?? '')
    .split(',')
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
  for (const domain of extra) {
    // 至少两段，免得写成 cn 之后什么都放行。
    if (/^([a-z0-9-]+\.)+[a-z0-9-]+$/.test(domain)) continue;
    throw new Error(
      `SAND_AI_DOWNLOAD_DOMAINS 里的“${domain}”写法不对，要写成域名，例如 files.example.com`,
    );
  }
  const pollIntervalMs = Number(env.SAND_AI_POLL_MS || POLL_INTERVAL_MS);
  if (!(pollIntervalMs > 0)) throw new Error('SAND_AI_POLL_MS 必须是大于 0 的毫秒数');
  const batchHours = Number(env.SAND_AI_BATCH_HOURS || BATCH_HOURS);
  if (!Number.isInteger(batchHours) || batchHours < 1 || batchHours > 168) {
    throw new Error('SAND_AI_BATCH_HOURS 必须是 1 到 168 的整数，单位是小时');
  }
  const selfHostedPollMs = Number(env.SELF_HOSTED_POLL_MS || SELF_HOSTED_POLL_MS);
  if (!(selfHostedPollMs > 0)) throw new Error('SELF_HOSTED_POLL_MS 必须是大于 0 的毫秒数');
  const giveUpMs = Number(env.SELF_HOSTED_GIVE_UP_MS || 0);
  if (!(giveUpMs >= 0)) throw new Error('SELF_HOSTED_GIVE_UP_MS 必须是大于 0 的毫秒数');
  return {
    ...runtime,
    minimax: {
      baseUrls: Object.fromEntries(minimaxUrls),
      requestsPerMinute: requestsPerMinute || null,
    },
    selfHosted: {
      pollIntervalMs: selfHostedPollMs,
      giveUpAfterMs: {
        submit: giveUpMs || MACHINE_WAIT_MINUTES.start * 60_000,
        query: giveUpMs || MACHINE_WAIT_MINUTES.result * 60_000,
      },
    },
    sandAi: {
      baseUrl,
      downloadDomains: [...DOWNLOAD_DOMAINS, ...extra],
      pollIntervalMs,
      batchHours,
    },
  };
}

const canUse = (url: URL, { allowedHosts }: TextRuntime) =>
  url.protocol === 'https:' || (url.protocol === 'http:' && isAllowed(url, allowedHosts));

/**
 * 供应商给的下载地址能不能用。地址由供应商决定，所以不能它说去哪就去哪：
 * 只允许 https、默认端口和认识的域名。实际连接时还会再检查 IP，不连内网。
 * 不能用时返回可以直接显示的说明。
 */
export function downloadProblem(value: string, runtime: ModelRuntime): string | null {
  const url = URL.parse(value);
  if (!url || url.username || url.password) return '供应商给的下载地址写法不对';
  const isTest = url.protocol === 'http:' && isAllowed(url, runtime.allowedHosts);
  if (!isTest && (url.protocol !== 'https:' || url.port !== '')) {
    return '供应商给的下载地址不是普通的 https 地址，没有下载';
  }
  const host = bareHost(url.hostname);
  const known = runtime.sandAi.downloadDomains.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
  if (known) return null;
  return `供应商给的下载地址在 ${host}，不在允许的域名里，没有下载。请到官方文档或控制台核对，确认是它的域名之后，在服务器的环境变量 SAND_AI_DOWNLOAD_DOMAINS 里加上，重新启动后台任务进程，再重新下载`;
}
