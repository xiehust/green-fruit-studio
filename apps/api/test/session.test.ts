import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { ORIGIN, PASSWORD, type Studio, startStudio } from '../../../test/support/studio.ts';
import { MAX_FAILURES_PER_ACCOUNT, MAX_FAILURES_PER_IP } from '../src/sign-in-limit.ts';

const HOUR = 60 * 60 * 1000;
let studio: Studio;

beforeAll(async () => {
  studio = await startStudio();
});
afterAll(() => studio.stop());
afterEach(() => vi.useRealTimers());

test('登录后能读到自己是谁，退出后原来的 Cookie 不能再用', async () => {
  const member = await studio.signedIn('leaver', 'member');
  expect((await member.send('GET', '/api/session')).json()).toEqual({
    id: member.account.id,
    username: 'leaver',
    role: 'member',
  });

  const stolen = Object.fromEntries(member.cookies);
  expect((await member.send('DELETE', '/api/session')).statusCode).toBe(204);
  const replay = await studio.app.inject({ url: '/api/session', cookies: stolen });
  expect(replay.statusCode).toBe(401);
});

test('会话 Cookie 是 HttpOnly 和 SameSite=Strict', async () => {
  await studio.addAccount('cookie-user', 'member');
  const [cookie] = (await studio.browser().signIn('cookie-user')).cookies;
  expect(cookie).toMatchObject({ name: 'studio', httpOnly: true, sameSite: 'Strict', path: '/' });
});

test('https 部署时，Cookie 带 Secure 和 __Host- 前缀', async () => {
  const appOrigin = 'https://studio.example';
  const secure = await startStudio({ config: { appOrigin, trustedProxies: ['127.0.0.1'] } });
  try {
    await secure.addAccount('secure-user', 'member');
    const headers = { origin: appOrigin, 'x-forwarded-proto': 'https' };
    const response = await secure.browser().signIn('secure-user', PASSWORD, { headers });
    expect(response.statusCode).toBe(200);
    expect(response.cookies[0]).toMatchObject({ name: '__Host-studio', secure: true });
  } finally {
    await secure.stop();
  }
});

test('重新登录会更换会话编号，旧编号失效', async () => {
  const member = await studio.signedIn('rotator', 'member');
  const before = Object.fromEntries(member.cookies);
  await member.signIn('rotator');
  expect(member.cookies.get('studio')).not.toBe(before.studio);
  const replay = await studio.app.inject({ url: '/api/session', cookies: before });
  expect(replay.statusCode).toBe(401);
  expect((await member.send('GET', '/api/session')).statusCode).toBe(200);
});

test('密码错误、账号不存在和已停用的提示完全一样', async () => {
  await studio.addAccount('known', 'member');
  const { id } = await studio.addAccount('gone', 'member');
  await studio.db
    .updateTable('users')
    .set({ disabled_at: new Date() })
    .where('id', '=', id)
    .execute();

  const responses = [
    await studio.browser().signIn('known', 'wrong password here'),
    await studio.browser().signIn('nobody', PASSWORD),
    await studio.browser().signIn('gone', PASSWORD),
  ];
  for (const response of responses) {
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'sign_in_failed', message: '用户名或密码不正确' });
    expect(response.cookies).toEqual([]);
  }
});

test('同一账号失败太多次后，正确的密码也暂时不能登录；换大小写或换地址都绕不过', async () => {
  await studio.addAccount('target', 'member');
  await studio.addAccount('bystander', 'member');
  // 同时发出，确认计数不会被并发绕过。
  const attempts = await Promise.all(
    Array.from({ length: MAX_FAILURES_PER_ACCOUNT + 5 }, (_, i) =>
      studio.browser().signIn('target', 'wrong password here', { ip: `10.1.0.${i}` }),
    ),
  );
  const statuses = attempts.map((response) => response.statusCode).sort();
  expect(statuses).toEqual([...Array(MAX_FAILURES_PER_ACCOUNT).fill(401), ...Array(5).fill(429)]);

  const blocked = await studio.browser().signIn('TARGET', PASSWORD, { ip: '10.1.1.1' });
  expect(blocked.statusCode).toBe(429);
  expect(blocked.json()).toMatchObject({ error: 'too_many_attempts' });
  expect(blocked.json().retryAfterSeconds).toBeGreaterThan(0);

  const other = await studio.browser().signIn('bystander', PASSWORD, { ip: '10.1.1.1' });
  expect(other.statusCode).toBe(200);
});

test('同一地址轮流试不同账号也会被限速，成功的登录不计数', async () => {
  const ip = '10.2.0.1';
  await studio.addAccount('regular', 'member');
  for (let i = 0; i < 3; i++) {
    expect((await studio.browser().signIn('regular', PASSWORD, { ip })).statusCode).toBe(200);
  }
  for (let i = 0; i < MAX_FAILURES_PER_IP; i++) {
    const response = await studio.browser().signIn(`guess-${i}`, PASSWORD, { ip });
    expect(response.statusCode).toBe(401);
  }
  expect((await studio.browser().signIn('regular', PASSWORD, { ip })).statusCode).toBe(429);
});

test('穿插着登录自己的账号，不能清掉这个地址之前的失败次数', async () => {
  const ip = '10.2.0.2';
  await studio.addAccount('insider', 'member');
  const guess = (i: number) => studio.browser().signIn(`victim-${i}`, PASSWORD, { ip });
  for (let i = 0; i < MAX_FAILURES_PER_IP - 1; i++) await guess(i);
  expect((await studio.browser().signIn('insider', PASSWORD, { ip })).statusCode).toBe(200);
  expect((await guess(100)).statusCode).toBe(401);
  expect((await guess(101)).statusCode).toBe(429);
});

test('在同一个 IPv6 /64 网段里换地址绕不过限速，别的网段不受影响', async () => {
  const guess = (i: number, ip: string) => studio.browser().signIn(`v6-${i}`, PASSWORD, { ip });
  for (let i = 0; i < MAX_FAILURES_PER_IP; i++) {
    expect((await guess(i, `2001:db8:0:1:${i.toString(16)}::1`)).statusCode).toBe(401);
  }
  expect((await guess(100, '2001:db8:0:1:ffff::9')).statusCode).toBe(429);
  expect((await guess(101, '2001:db8:0:2::1')).statusCode).toBe(401);
});

test('账号存不存在，登录失败花的时间差不多', async () => {
  await studio.addAccount('timed', 'member');
  const time = async (username: string, i: number) => {
    const start = performance.now();
    await studio.browser().signIn(username, 'wrong password here', { ip: `10.3.0.${i}` });
    return performance.now() - start;
  };
  // 取最快的一次，减少其他测试同时运行的影响。跳过哈希时只需要几分之一的时间。
  const existing: number[] = [];
  const missing: number[] = [];
  for (let i = 0; i < 6; i++) {
    existing.push(await time('timed', i));
    missing.push(await time('no-such-account', i));
  }
  expect(Math.min(...missing)).toBeGreaterThan(Math.min(...existing) / 3);
});

test('用旧会话同时登录两次都成功，两个新会话都能用，旧的失效', async () => {
  const member = await studio.signedIn('double', 'member');
  const old = Object.fromEntries(member.cookies);
  const signIn = () =>
    studio.app.inject({
      method: 'POST',
      url: '/api/session',
      headers: { origin: ORIGIN },
      cookies: old,
      payload: { username: 'double', password: PASSWORD },
    });
  const status = async (cookies: Record<string, string>) =>
    (await studio.app.inject({ url: '/api/session', cookies })).statusCode;

  for (const response of await Promise.all([signIn(), signIn()])) {
    expect(response.statusCode).toBe(200);
    expect(await status({ studio: response.cookies[0]?.value ?? '' })).toBe(200);
  }
  expect(await status(old)).toBe(401);
});

test('退出时还有没结束的请求，它结束后不会让会话复活', async () => {
  const own = await startStudio();
  try {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    own.app.get('/api/slow', async () => {
      entered.resolve();
      await release.promise;
      return {};
    });
    const member = await own.signedIn('slow-reader', 'member');
    const cookies = Object.fromEntries(member.cookies);
    const slow = own.app.inject({ url: '/api/slow', cookies });
    await entered.promise;
    expect((await member.send('DELETE', '/api/session')).statusCode).toBe(204);
    release.resolve();
    expect((await slow).statusCode).toBe(200);

    expect((await own.app.inject({ url: '/api/session', cookies })).statusCode).toBe(401);
    expect(await own.db.selectFrom('sessions').select('id').execute()).toEqual([]);
  } finally {
    await own.stop();
  }
});

test('用户名含空字符时返回 400', async () => {
  const response = await studio.browser().signIn('a\0b');
  expect([response.statusCode, response.json().error]).toEqual([400, 'invalid_input']);
});

test('8 小时没有操作要重新登录，期间有操作则顺延', async () => {
  const member = await studio.signedIn('idler', 'member');
  const start = Date.now();
  const expiresAt = async () => {
    const row = await studio.db
      .selectFrom('sessions')
      .select('expires_at')
      .where('user_id', '=', member.account.id)
      .executeTakeFirstOrThrow();
    return row.expires_at.getTime();
  };
  expect(Math.abs((await expiresAt()) - start - 8 * HOUR)).toBeLessThan(5000);

  vi.useFakeTimers({ toFake: ['Date'], now: start + 5 * HOUR });
  expect((await member.send('GET', '/api/session')).statusCode).toBe(200);
  expect(Math.abs((await expiresAt()) - start - 13 * HOUR)).toBeLessThan(5000);

  vi.setSystemTime(start + 14 * HOUR);
  expect((await member.send('GET', '/api/session')).statusCode).toBe(401);
});

test('数据库里已过期的会话不能再用', async () => {
  const member = await studio.signedIn('expired', 'member');
  await studio.db
    .updateTable('sessions')
    .set({ expires_at: new Date(Date.now() - 1000) })
    .where('user_id', '=', member.account.id)
    .execute();
  expect((await member.send('GET', '/api/session')).statusCode).toBe(401);
});

test('一直在用，登录满 7 天后也要重新登录', async () => {
  const member = await studio.signedIn('always-on', 'member');
  const start = Date.now();
  vi.useFakeTimers({ toFake: ['Date'], now: start });
  for (let hours = 7; hours < 7 * 24; hours += 7) {
    vi.setSystemTime(start + hours * HOUR);
    expect((await member.send('GET', '/api/session')).statusCode).toBe(200);
  }
  vi.setSystemTime(start + 7 * 24 * HOUR + 1000);
  expect((await member.send('GET', '/api/session')).statusCode).toBe(401);
});

test('密码不出现在日志里，数据库里只有 Argon2id 哈希', async () => {
  const admin = await studio.signedIn('log-admin', 'admin');
  const secret = 'a very secret passphrase';
  await admin.send('POST', '/api/members', { body: { username: 'logged', password: secret } });
  await studio.browser().signIn('logged', secret);
  await studio.browser().signIn('logged', `${secret} typo`);

  expect(studio.logs.length).toBeGreaterThan(0);
  expect(studio.logs.join('')).not.toContain(secret);
  const { password_hash } = await studio.db
    .selectFrom('users')
    .select('password_hash')
    .where('username', '=', 'logged')
    .executeTakeFirstOrThrow();
  expect(password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
});
