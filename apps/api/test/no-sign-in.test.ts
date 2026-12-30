import { request as httpRequest } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { text } from 'node:stream/consumers';
import type { SignedIn, Work } from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { FROM_PAGE, ORIGIN, type Studio, startStudio } from '../../../test/support/studio.ts';
import { PUBLIC_ROUTES } from '../src/access.ts';
import { createAccount } from '../src/accounts.ts';
import { loadConfig } from '../src/config.ts';

/** 网页不用登录时（ADR 0026）。 */
let studio: Studio;
/** 照常要登录的，对照着看。 */
let guarded: Studio;

beforeAll(async () => {
  const webRoot = import.meta.dirname;
  [studio, guarded] = await Promise.all([
    startStudio({ webRoot, config: { needsSignIn: false } }),
    startStudio({ webRoot }),
  ]);
  await createAccount(studio.db, { username: 'owner', password: null, role: 'admin' });
  await studio.addAccount('later-admin', 'admin');
  // 以后新加的接口，什么都没有配置。
  studio.app.get('/api/added-without-any-config', async () => 'secret');
});
afterAll(() => Promise.all([studio.stop(), guarded.stop()]));

const { host } = FROM_PAGE;
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** 浏览器在自己的页面里读东西时带的。 */
const OWN = { host, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' };
const EMBEDDED = { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' };

type InjectMethod = 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'DELETE';
/** 登记了的每一条接口，编号都填上。 */
const routesOf = ({ app }: Studio) =>
  [...app.registeredRoutes].map((route) => {
    const [method = '', url = ''] = route.split(' ');
    const path = url
      .replaceAll(/:\w+/g, () => crypto.randomUUID())
      .replace('*', url === '/*' ? 'support.ts' : 'unknown');
    return { route, method: method as InjectMethod, url: path };
  });

/** 别的网站和别的机器能发出的各种请求。每一种都要在做任何事之前就被拒绝。 */
const FOREIGN: Record<string, { headers: Record<string, string>; ip?: string }> = {
  别人的域名指回本机: {
    headers: { ...OWN, host: 'evil.example:4100', origin: 'http://evil.example:4100' },
  },
  前面像本机的域名: {
    headers: { ...OWN, host: '127.0.0.1.evil.example', origin: 'http://127.0.0.1.evil.example' },
  },
  本机名字下面的域名: { headers: { ...OWN, host: 'evil.localhost:4100' } },
  局域网里的地址: { headers: { ...OWN, host: '192.168.1.5:4100' } },
  别的网站用脚本读: {
    headers: {
      host,
      origin: 'https://evil.example',
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'cors',
    },
  },
  别的网站当图片嵌: { headers: { host, 'sec-fetch-site': 'cross-site', ...EMBEDDED } },
  别的网站放进框里: {
    headers: {
      host,
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'iframe',
    },
  },
  本机别的端口上的网页: { headers: { host, 'sec-fetch-site': 'same-site', ...EMBEDDED } },
  很旧的浏览器只说来源: { headers: { host, origin: 'http://127.0.0.1:3000' } },
  很旧的浏览器只说从哪页来: { headers: { host, referer: 'https://evil.example/page' } },
  不肯说来源的页面: { headers: { host, origin: 'null' } },
  别的网站让浏览器先读好: {
    headers: {
      host,
      'sec-fetch-site': 'none',
      'sec-fetch-mode': 'navigate',
      'sec-purpose': 'prefetch',
    },
  },
  '别的网站让浏览器先读好，只看得出从哪页来': {
    headers: {
      host,
      'sec-fetch-site': 'none',
      'sec-fetch-mode': 'navigate',
      referer: 'https://evil.example/',
    },
  },
  反向代理只写了对方的地址: { headers: { ...OWN, origin: ORIGIN, 'x-real-ip': '10.0.0.8' } },
  反向代理只写了自己: { headers: { ...OWN, origin: ORIGIN, via: '1.1 proxy' } },
  经过反向代理: { headers: { ...OWN, origin: ORIGIN, 'x-forwarded-for': '10.0.0.8' } },
  经过把网页开给别人的工具: { headers: { ...OWN, 'x-forwarded-host': 'someone.example' } },
  别的机器连过来: { headers: { ...OWN, origin: ORIGIN }, ip: '192.168.1.9' },
};

test.each(Object.entries(FOREIGN))('每一条接口都拒绝：%s', async (_name, { headers, ip }) => {
  const routes = routesOf(studio);
  expect(routes.length).toBeGreaterThan(100);
  expect(routes.map(({ route }) => route)).toContain('GET /api/added-without-any-config');
  // 网页的文件和健康检查也算，不认识的地址也一样。
  expect(routes.map(({ route }) => route)).toContain('GET /*');
  for (const { method, url } of [
    ...routes,
    { method: 'GET' as const, url: '/works/anything' },
    { method: 'GET' as const, url: '/assets/gone.js' },
  ]) {
    const response = await studio.app.inject({
      method,
      url,
      headers,
      ...(ip ? { remoteAddress: ip } : {}),
    });
    expect([method, url, response.statusCode]).toEqual([method, url, 403]);
    if (method !== 'HEAD') expect(response.json().error).toBe('bad_origin');
    // 浏览器也不会把回答交给别的网站。
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(response.headers['cross-origin-resource-policy']).toBe('same-origin');
  }
});

test('从别处点链接过来，只能打开网页，读不到接口和图片', async () => {
  const headers = {
    host,
    'sec-fetch-site': 'cross-site',
    'sec-fetch-mode': 'navigate',
    'sec-fetch-dest': 'document',
  };
  for (const { route, method, url } of routesOf(studio)) {
    const { statusCode } = await studio.app.inject({ method, url, headers });
    expect([route, statusCode]).toEqual([route, route === 'GET /*' ? 200 : 403]);
  }
});

test('浏览器替人先打开网页可以，自己的页面这时发的请求也可以', async () => {
  const page = { host, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  const ahead = { 'sec-purpose': 'prefetch;prerender' };
  const works = { ...OWN, ...ahead };
  for (const [url, headers] of [
    ['/support.ts', { ...page, ...ahead, 'sec-fetch-site': 'none' }],
    ['/api/works', works],
  ] as const) {
    const { statusCode } = await studio.app.inject({ url, headers });
    expect([url, statusCode]).toEqual([url, 200]);
  }
});

test('自己的页面都能用：每一条接口都不再问是谁', async () => {
  // 已经有作品，“建示例作品”就不会真的开始建，不然测试完了它还在后面写文件。
  await studio.db
    .insertInto('works')
    .values({
      name: '占位',
      aspect_ratio: '9:16',
      style_type: 'anime',
      style_description: '',
      request_id: crypto.randomUUID(),
      save_id: crypto.randomUUID(),
    })
    .execute();
  for (const { route, method, url } of routesOf(studio)) {
    // 一直开着的那一条在下面用真的连接测。
    if (route === 'GET /api/changes') continue;
    const headers = method === 'GET' ? OWN : { ...OWN, origin: ORIGIN };
    const { body } = await studio.app.inject({ method, url, headers });
    // 有一条只给 agent 用，仍然不给网页用。
    expect([route, body]).toEqual([
      route,
      expect.not.stringMatching(/"error":"(bad_origin|not_signed_in)"/),
    ]);
  }
});

test('写操作照旧要写明来源，读的时候说得再对也不行', async () => {
  for (const { route, method, url } of routesOf(studio)) {
    if (READS.has(method)) continue;
    const { statusCode } = await studio.app.inject({ method, url, headers: OWN });
    expect([route, statusCode]).toEqual([route, 403]);
  }
});

test('经 SSH 转发换了端口、用 localhost、直接输入网址、用命令行读，都能用', async () => {
  for (const address of ['127.0.0.1:52000', 'localhost:4100', 'localhost', '[::1]:8080']) {
    const origin = `http://${address}`;
    const typed = { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' };
    for (const headers of [{ ...OWN }, typed, {}, { referer: `${origin}/works` }]) {
      const response = await studio.app.inject({
        url: '/api/works',
        headers: { ...headers, host: address },
      });
      expect([address, headers, response.statusCode]).toEqual([address, headers, 200]);
    }
    const viewing = await studio.app.inject({
      method: 'POST',
      url: '/api/viewing',
      headers: { ...OWN, host: address, origin },
      payload: { windowId: crypto.randomUUID(), place: null },
    });
    expect(viewing.statusCode).toBe(204);
  }
});

test('打开就是最早的那个管理员，做的都记在这个账号名下；不发 Cookie，没有登录、退出和成员', async () => {
  const page = studio.browser();
  const me = (await page.send('GET', '/api/session')).json<SignedIn>();
  expect(me).toMatchObject({ username: 'owner', role: 'admin', needsSignIn: false });
  const created = await page.send('POST', '/api/works', {
    body: {
      requestId: crypto.randomUUID(),
      name: '不用登录',
      aspectRatio: '9:16',
      styleType: 'anime',
      styleDescription: '',
    },
  });
  expect(created.statusCode).toBe(201);
  const script = await page.send('POST', `/api/works/${created.json<Work>().id}/scripts`, {
    body: { requestId: crypto.randomUUID(), text: '第 1 集\n旧站台，夜。\n阿栀：有人吗？' },
  });
  expect(script.statusCode, script.body).toBe(201);
  const makers = await studio.db.selectFrom('scripts').select('created_by').execute();
  expect(makers).toEqual([{ created_by: me.id }]);
  // 只有管理员能看的也能看。
  expect((await page.send('GET', '/api/model-settings')).statusCode).toBe(200);
  expect(page.cookies.size).toBe(0);
  for (const [method, url] of [
    ['POST', '/api/session'],
    ['DELETE', '/api/session'],
    ['GET', '/api/members'],
    ['POST', '/api/members'],
  ] as const) {
    const response = await page.send(method, url, method === 'POST' ? { body: {} } : {});
    expect([method, url, response.statusCode]).toEqual([method, url, 404]);
  }
});

test('一直开着的那个连接：自己的页面收得到，别的网站连不上', async () => {
  await studio.app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = studio.app.server.address() as AddressInfo;
  const open = (headers: Record<string, string>) =>
    new Promise<{ status: number | undefined; first: string }>((resolve, reject) => {
      const sent = httpRequest({ port, path: '/api/changes', headers }, (response) => {
        response.setEncoding('utf8').once('data', (first: string) => {
          resolve({ status: response.statusCode, first });
          sent.destroy();
        });
      });
      sent.on('error', reject).end();
    });
  const own = `127.0.0.1:${port}`;
  expect(await open({ ...OWN, host: own })).toEqual({
    status: 200,
    first: expect.stringContaining('data: '),
  });
  // 没有写地址的，只有很老的写法才发得出来。
  const socket = connect(port, '127.0.0.1');
  socket.write('GET /api/works HTTP/1.0\r\n\r\n');
  expect(await text(socket)).toMatch(/^HTTP\/1\.1 403 /);
  for (const headers of [
    { ...OWN, host: `evil.example:${port}` },
    { host: own, 'sec-fetch-site': 'cross-site' },
    { host: own, 'sec-fetch-site': 'same-site' },
  ]) {
    expect((await open(headers)).status).toBe(403);
  }
});

test('没有设过密码的账号，改成要登录之后，怎么填都登录不了', async () => {
  await createAccount(guarded.db, { username: 'no-password', password: null, role: 'admin' });
  for (const password of ['!', 'null', 'a long enough password']) {
    const { statusCode, body } = await guarded.browser().signIn('no-password', password);
    expect([password, statusCode]).toEqual([password, 401]);
    expect(JSON.parse(body).error).toBe('sign_in_failed');
  }
});

test('要登录时，除了公开的，登记过的每一条接口没有登录都不行', async () => {
  for (const { route, method, url } of routesOf(guarded)) {
    if (PUBLIC_ROUTES.has(route)) continue;
    const { statusCode } = await guarded.app.inject({ method, url, headers: FROM_PAGE });
    expect([route, statusCode]).toEqual([route, 401]);
  }
});

const env = {
  PGHOST: 'db',
  PGUSER: 'studio',
  PGDATABASE: 'studio',
  PGPASSWORD: 'database-password-value',
  SESSION_SECRET: 'x'.repeat(32),
};

test('没有写明的都要登录，写错了不启动', () => {
  expect(loadConfig(env).app.needsSignIn).toBe(true);
  expect(loadConfig({ ...env, SIGN_IN: '' }).app.needsSignIn).toBe(true);
  expect(loadConfig({ ...env, SIGN_IN: 'required' }).app.needsSignIn).toBe(true);
  for (const SIGN_IN of ['off', 'false', '0', 'None']) {
    expect(() => loadConfig({ ...env, SIGN_IN })).toThrow('SIGN_IN');
  }
});

test('只在本机用时才能不用登录；有一处像是对外的就不启动，并说明是哪一处', () => {
  const load = (extra: object) => () => loadConfig({ ...env, SIGN_IN: 'none', ...extra });
  expect(load({})().app.needsSignIn).toBe(false);
  // 开发时界面在另一个端口上。
  expect(load({ APP_ORIGIN: 'http://127.0.0.1:5173' })().app.needsSignIn).toBe(false);
  for (const HOST of ['0.0.0.0', '::', '192.168.1.5', 'localhost', '127.0.0.2', '::1']) {
    expect(load({ HOST })).toThrow(`没有启动：HOST 是 ${HOST}`);
  }
  expect(load({ TRUSTED_PROXIES: '127.0.0.1' })).toThrow('TRUSTED_PROXIES');
  const outside = { APP_ORIGIN: 'https://studio.example', TRUSTED_PROXIES: '127.0.0.1' };
  expect(load(outside)).toThrow('设了对外的地址 APP_ORIGIN；设了反向代理 TRUSTED_PROXIES');
  expect(load(outside)).toThrow('请去掉 SIGN_IN，照常登录');
  // 要登录的不受影响。
  expect(loadConfig({ ...env, ...outside }).app.needsSignIn).toBe(true);
});
