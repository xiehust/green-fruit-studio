import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import ipaddr from 'ipaddr.js';

/** 解析 TRUSTED_PROXIES。写错的地址和会相信所有人的网段都直接报错。 */
export function parseTrustedProxies(value: string): string[] {
  const entries = value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const [address = '', prefix, ...rest] = entry.split('/');
    const version = isIP(address);
    const bits = version === 4 ? 32 : 128;
    const validPrefix =
      prefix === undefined ||
      (/^\d+$/.test(prefix) && Number(prefix) >= 1 && Number(prefix) <= bits);
    if (version === 0 || !validPrefix || rest.length > 0) {
      throw new Error(
        `TRUSTED_PROXIES 里的 ${entry} 不是有效的地址或网段，正确的写法例如 127.0.0.1 或 172.18.0.0/16`,
      );
    }
  }
  return entries;
}

/**
 * 登录限速时，哪些地址算同一个来源。
 * 一个 IPv6 用户通常能随意使用整个 /64 网段，所以按 /64 计数；IPv4 按单个地址。
 */
export function sourceNetwork(source: string): string {
  // 有些代理会带上端口：1.2.3.4:5678 或 [2001:db8::1]:5678。
  const ip = source.replace(/^\[(.+)\](:\d+)?$|^(\d+(?:\.\d+){3}):\d+$/, '$1$3');
  if (!ipaddr.isValid(ip)) return ip;
  const address = ipaddr.process(ip); // ::ffff:1.2.3.4 会还原成 IPv4
  if (address.kind() === 'ipv4') return address.toString();
  const network = [...address.toByteArray().slice(0, 8), 0, 0, 0, 0, 0, 0, 0, 0];
  return `${ipaddr.fromByteArray(network).toString()}/64`;
}

const REPEAT_AFTER_MS = 10 * 60 * 1000;

/**
 * 反向代理的地址或请求头配错时，服务照常运行，但所有人会共用一个地址的登录次数。
 * 启动时看不出来，所以在有人登录时检查，并在日志里说明怎么改。
 */
export function createProxyCheck(appOrigin: string) {
  const lastWarnedAt = new Map<string, number>();
  const https = appOrigin.startsWith('https:');

  return (request: FastifyRequest) => {
    const warn = (problem: string, message: string) => {
      const last = lastWarnedAt.get(problem);
      if (last !== undefined && Date.now() - last < REPEAT_AFTER_MS) return;
      lastWarnedAt.set(problem, Date.now());
      request.log.warn({ connectedFrom: request.socket.remoteAddress }, message);
    };

    if (request.headers['x-forwarded-for']) {
      // 只有直接连过来的地址可信时，ips 里才会有第二个地址。
      if ((request.ips?.length ?? 1) < 2) {
        warn(
          'untrusted',
          `收到转发来的请求，但 ${request.socket.remoteAddress} 不在 TRUSTED_PROXIES 里，所有经过它的人会共用登录失败次数。如果它是你的反向代理，请把它加进 TRUSTED_PROXIES 并重启`,
        );
        return;
      }
    } else if (https) {
      warn(
        'no-forwarded-for',
        '登录请求没有带 X-Forwarded-For，无法区分不同的用户，所有人会共用登录失败次数。请让反向代理传递 X-Forwarded-For',
      );
    }
    if (https && request.protocol !== 'https') {
      warn(
        'no-forwarded-proto',
        '登录请求没有标明来自 https，会话无法自动续期。请让反向代理传递 X-Forwarded-Proto: https',
      );
    }
  };
}
