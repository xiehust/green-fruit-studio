import { type AddressedProtocol, allowsLoopback, normalizeBaseUrl } from '@green-fruit/shared';
import ipaddr from 'ipaddr.js';

/** 服务器会主动去访问主人填写的地址，所以只连公网。放行名单里的“主机:端口”才能连本机和内网。 */
export type AllowedHosts = ReadonlySet<string>;

/** 云主机查询自己身份的地址，拿到它就等于拿到服务器的权限。什么时候都不连，放行了也不行。 */
const METADATA_ADDRESSES = new Set([
  '100.100.100.200', // 阿里云
  '168.63.129.16', // Azure
  'fd20:ce::254', // Google Cloud
]);
/** AWS 在主机内部提供服务的网段：元数据（::254）、容器身份（::23）等。 */
const AWS_INTERNAL = ipaddr.IPv6.parseCIDR('fd00:ec2::/32');
/** 放行之后才能连的网段。链路本地（169.254.0.0/16，多数云的元数据地址在这里）不在其中。 */
const PRIVATE_RANGES = new Set(['loopback', 'private', 'uniqueLocal', 'carrierGradeNat']);

/** 连本机和内网时放开多少：都不行、只有本机、都可以。 */
export type PrivateAccess = 'none' | 'loopback' | 'all';

/** 能不能连这个 IP。IPv4 映射成的 IPv6 地址按 IPv4 判断。 */
export function canConnect(address: string, access: PrivateAccess): boolean {
  if (!ipaddr.isValid(address)) return false;
  const ip = ipaddr.process(address);
  if (METADATA_ADDRESSES.has(ip.toString())) return false;
  if (ip instanceof ipaddr.IPv6 && ip.match(AWS_INTERNAL)) return false;
  const range = ip.range();
  if (PRIVATE_RANGES.has(range)) {
    return access === 'all' || (access === 'loopback' && range === 'loopback');
  }
  // 前 96 位全是 0 的旧写法（::a.b.c.d）也能表示内网的 IPv4。
  if (ip instanceof ipaddr.IPv6 && ip.parts.slice(0, 6).every((part) => part === 0)) return false;
  return range === 'unicast';
}

/** 去掉 IPv6 地址外面的方括号。 */
export const bareHost = (hostname: string) => hostname.replace(/^\[(.*)\]$/, '$1');

const hostAndPort = (url: URL) =>
  `${url.hostname}:${url.port || (url.protocol === 'https:' ? 443 : 80)}`;

export const isAllowed = (url: URL, allowed: AllowedHosts) => allowed.has(hostAndPort(url));

/** 写明是本机的地址。域名解析到本机的不算，那是别人能改的。 */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * 这个地址能连到哪些本机和内网的 IP。allowsLoopback：自己部署的模型常常经过隧道连，地址就是本机，不用放行；
 * 没有离开过本机，所以 http 也不算明文传输。
 */
export const accessOf = (
  url: URL,
  { allowed, allowsLoopback }: { allowed: AllowedHosts; allowsLoopback: boolean },
): PrivateAccess =>
  isAllowed(url, allowed)
    ? 'all'
    : allowsLoopback && LOOPBACK_HOSTS.has(url.hostname)
      ? 'loopback'
      : 'none';

/** 解析环境变量里的放行名单：逗号分隔的“主机:端口”。写错时抛出，让服务拒绝启动。 */
export function parseAllowedHosts(value: string): AllowedHosts {
  const entries = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return new Set(
    entries.map((entry) => {
      const url = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+):\d{1,5}$/i.test(entry)
        ? URL.parse(`http://${entry}`)
        : null;
      if (!url) {
        throw new Error(
          `MODEL_ALLOWED_HOSTS 里的“${entry}”写法不对，要写成“主机:端口”，例如 127.0.0.1:11434`,
        );
      }
      return hostAndPort(url);
    }),
  );
}

/** 整理并检查主人填的接口地址。problem 是可以直接显示的说明。 */
export function checkBaseUrl(
  value: string,
  protocol: AddressedProtocol,
  allowed: AllowedHosts,
): { url: string } | { problem: string } {
  const url = URL.parse(value);
  if (!url || !['https:', 'http:'].includes(url.protocol)) {
    return { problem: '接口地址的写法不对，要以 https:// 开头' };
  }
  if (url.username || url.password || url.search || url.hash) {
    return { problem: '接口地址里不能有用户名、密码、问号或井号后面的内容，密钥请填在密钥栏' };
  }
  const access = accessOf(url, { allowed, allowsLoopback: allowsLoopback(protocol) });
  if (url.protocol === 'http:' && access === 'none') {
    return {
      problem:
        '接口地址要用 https，否则密钥会明文传输。本机或内网的模型，请先在服务器的环境变量 MODEL_ALLOWED_HOSTS 里放行',
    };
  }
  const host = bareHost(url.hostname);
  if (ipaddr.isValid(host) && !canConnect(host, access)) {
    return { problem: BLOCKED_HINT };
  }
  return { url: normalizeBaseUrl(value, protocol) ?? url.origin };
}

export const BLOCKED_HINT =
  '这个地址指向本机、内网或云主机的内部地址，已经拦下，没有发出密钥。如果就是要用本机或内网的模型，请在服务器的环境变量 MODEL_ALLOWED_HOSTS 里放行它的“主机:端口”';
