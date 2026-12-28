import { afterEach, expect, test } from 'vitest';
import { ORIGIN, PASSWORD, type Studio, startStudio } from '../../../test/support/studio.ts';
import type { AppConfig } from '../src/config.ts';
import { MAX_FAILURES_PER_IP } from '../src/sign-in-limit.ts';

const PUBLIC_ORIGIN = 'https://studio.example';
let studio: Studio;
afterEach(() => studio.stop());

async function start(config: Partial<AppConfig>) {
  studio = await startStudio({ config });
  await studio.addAccount('colleague', 'member');
  const origin = config.appOrigin ?? ORIGIN;
  /** 从 ip 直接连过来，forwardedFor 是请求头里自称的来源。 */
  return (username: string, ip: string, forwardedFor?: string, protocol = 'https') =>
    studio.browser().signIn(username, PASSWORD, {
      ip,
      headers: {
        origin,
        ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
        ...(protocol ? { 'x-forwarded-proto': protocol } : {}),
      },
    });
}
const warnings = () =>
  studio.logs.filter((line) => JSON.parse(line).level === 40 && line.includes('转发'));

test('没有设置可信代理时，换 X-Forwarded-For 绕不过限速', async () => {
  const signIn = await start({});
  for (let i = 0; i < MAX_FAILURES_PER_IP; i++) {
    expect((await signIn(`guess-${i}`, '10.0.0.1', `203.0.113.${i}`)).statusCode).toBe(401);
  }
  expect((await signIn('colleague', '10.0.0.1', '203.0.113.200')).statusCode).toBe(429);
});

test('只相信可信代理传来的地址，经过代理的人分开计数', async () => {
  const signIn = await start({ appOrigin: PUBLIC_ORIGIN, trustedProxies: ['10.0.0.1'] });
  // 攻击者在自己的请求头里写假地址，代理会把真实地址接在后面。
  for (let i = 0; i < MAX_FAILURES_PER_IP; i++) {
    await signIn(`guess-${i}`, '10.0.0.1', `198.51.100.${i}, 203.0.113.1`);
  }
  expect((await signIn('colleague', '10.0.0.1', '1.1.1.1, 203.0.113.1')).statusCode).toBe(429);
  expect((await signIn('colleague', '10.0.0.1', '203.0.113.2')).statusCode).toBe(200);
  expect(warnings()).toEqual([]);

  // 不经过代理、直接连过来的人，不能冒充别的地址。
  for (let i = 0; i < MAX_FAILURES_PER_IP; i++) {
    await signIn(`direct-${i}`, '10.0.0.9', `203.0.113.${i + 100}`);
  }
  expect((await signIn('colleague', '10.0.0.9', '203.0.113.250')).statusCode).toBe(429);
});

test('代理传来的地址带端口时，换端口绕不过限速', async () => {
  const signIn = await start({ appOrigin: PUBLIC_ORIGIN, trustedProxies: ['10.0.0.1'] });
  for (let i = 0; i < MAX_FAILURES_PER_IP; i++) {
    await signIn(`v4-${i}`, '10.0.0.1', `203.0.113.7:${1000 + i}`);
    await signIn(`v6-${i}`, '10.0.0.1', `[2001:db8:0:1::${i.toString(16)}]:${1000 + i}`);
  }
  for (const source of [
    '203.0.113.7:9999',
    '203.0.113.7',
    '[2001:db8:0:1::ff]:9',
    '2001:db8:0:1::ff',
  ]) {
    expect((await signIn('colleague', '10.0.0.1', source)).statusCode).toBe(429);
  }
  expect((await signIn('colleague', '10.0.0.1', '203.0.113.8:1000')).statusCode).toBe(200);
});

test('代理不在 TRUSTED_PROXIES 里时，日志写明该加哪个地址，且不刷屏', async () => {
  const signIn = await start({ appOrigin: PUBLIC_ORIGIN, trustedProxies: ['127.0.0.1'] });
  await signIn('colleague', '172.18.0.1', '203.0.113.1');
  await signIn('colleague', '172.18.0.1', '203.0.113.2');
  expect(warnings()).toHaveLength(1);
  expect(warnings()[0]).toContain('172.18.0.1 不在 TRUSTED_PROXIES 里');
});

test('代理没有传转发头时，日志写明缺哪一个', async () => {
  const signIn = await start({ appOrigin: PUBLIC_ORIGIN, trustedProxies: ['10.0.0.1'] });
  await signIn('colleague', '10.0.0.1', undefined);
  await signIn('colleague', '10.0.0.1', '203.0.113.1', '');
  const text = studio.logs.join('');
  expect(text).toContain('没有带 X-Forwarded-For');
  expect(text).toContain('请让反向代理传递 X-Forwarded-Proto: https');
});
