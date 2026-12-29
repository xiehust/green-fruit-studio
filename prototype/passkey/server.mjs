// 用完即弃：用通行密钥登记和批准的小试。只监听本机，什么都不存盘，不碰 studio 的数据。
//
// 要试的规矩：
// 1. 网址用 localhost（127.0.0.1 不能用通行密钥），端口可以变，来源只认自己列出来的。
// 2. 第一把密钥要带终端里才有的登记码；之后再加，必须先用已有的密钥确认。
// 3. 每次批准都要重新验证本人。验证题和这一次批准的内容绑在一起，只能用一次。
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';

const here = dirname(fileURLToPath(import.meta.url));
const RP_ID = 'localhost';
const FIVE_MINUTES = 5 * 60_000;
/** 密钥存在哪里，由浏览器自己说，没有证明，只用来显示和提醒。 */
export const PROVIDERS = {
  'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': 'Apple 密码（iCloud 钥匙串）',
  'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': 'Apple 密码（公司管理的）',
  'adce0002-35bc-c60a-648b-0b25f1f05503': 'Mac 上的 Chrome',
  'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': 'Google 密码管理工具',
  'bada5566-a7aa-401f-bd96-45619a55120d': '1Password（浏览器插件）',
  'd548826e-79b4-db40-a3d8-11116f7e8349': 'Bitwarden（浏览器插件）',
  '00000000-0000-0000-0000-000000000000': '没有说明',
};
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/page.js': ['page.js', 'text/javascript'],
  '/page.css': ['page.css', 'text/css'],
  '/webauthn.js': ['node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js', 'text/javascript'],
};
class Refused extends Error {}

const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** 开始一次小试。ports 个端口用来看换端口之后行不行；extraPorts 是经 SSH 转发之后浏览器里看到的端口。 */
export async function startPasskeyTrial({ label = 'studio', ports = 2, extraPorts = [], keepKey = false, onDone = () => {} } = {}) {
  const setupCode = randomBytes(16).toString('hex');
  // 同一台电脑上所有 localhost 的网页共用 rpId，所以每份安装的用户编号要随机，不然会互相覆盖。
  const userID = randomBytes(16);
  const keys = [];
  const approvals = new Map();
  /** 出过、还没用的题。每道单独记：只留一道的话，别的网页一打开就会把主人的作废。 */
  const pending = new Map();
  const origins = new Set(extraPorts.map((port) => `http://localhost:${port}`));
  const log = [];

  /** 出一道题，只能用一次。bound 是这次要批准的内容，摘要写进题里。 */
  function challenge(kind, bound = '') {
    const nonce = randomBytes(32);
    const value = createHash('sha256').update(nonce).update(kind).update(bound).digest();
    for (const [key, one] of pending) if (Date.now() > one.until || pending.size > 200) pending.delete(key);
    pending.set(value.toString('base64url'), { kind, bound, until: Date.now() + FIVE_MINUTES });
    return value;
  }
  /** 从签名里带回来的题找到出题时的记录，马上作废。题是不是真的签过，由后面核对签名时确认。 */
  function take(response, kind, bound = '') {
    let asked = '';
    try {
      asked = JSON.parse(Buffer.from(response.response.clientDataJSON, 'base64url')).challenge;
    } catch {}
    const one = pending.get(asked);
    pending.delete(asked);
    if (!one || one.kind !== kind || one.bound !== bound || Date.now() > one.until) throw new Refused('验证题不对、过期了，或者已经用过');
    return asked;
  }
  const describe = ({ id, amountCents, what }) => JSON.stringify([id, amountCents, what]);
  async function confirm(kind, bound, response) {
    const expectedChallenge = take(response, kind, bound);
    const key = keys.find((one) => one.id === response?.id);
    if (!key) throw new Refused('不是登记过的密钥');
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: [...origins],
      expectedRPID: RP_ID,
      credential: { id: key.id, publicKey: key.publicKey, counter: key.counter },
      // 不只是“在场”，还要核对过指纹或者密码。
      requireUserVerification: true,
    }).catch((error) => {
      throw new Refused(error.message);
    });
    if (!verified) throw new Refused('签名不对');
    key.counter = authenticationInfo.newCounter;
    return { userVerified: authenticationInfo.userVerified, backedUp: authenticationInfo.credentialBackedUp };
  }
  const ask = async (kind, bound) =>
    generateAuthenticationOptions({
      rpID: RP_ID,
      challenge: challenge(kind, bound),
      allowCredentials: keys.map(({ id, transports }) => ({ id, transports })),
      userVerification: 'required',
      timeout: FIVE_MINUTES,
    });
  const approvalOf = (id) => {
    const found = approvals.get(id);
    if (!found) throw new Refused('没有这个请求');
    if (found.approved) throw new Refused('已经批准过了');
    return found;
  };

  const routes = {
    'GET /api/state': () => ({ label, keepKey, registered: keys.length, ports: listening, approvals: [...approvals.values()] }),
    // agent 能做的只有这一件：提一个请求。
    'POST /api/requests': ({ amountCents, what }) => {
      const one = { id: randomBytes(6).toString('hex'), amountCents, what, approved: false };
      approvals.set(one.id, one);
      return one;
    },
    'POST /api/register/options': async ({ code, response }) => {
      if (keys.length === 0) {
        if (typeof code !== 'string' || !same(code, setupCode)) throw new Refused('第一把密钥要用终端里打开的网页登记');
      } else await confirm('add-key', '', response);
      return generateRegistrationOptions({
        rpName: '漫剧 studio 检查',
        rpID: RP_ID,
        userID,
        userName: `漫剧 studio 检查（可以删）${label}`,
        challenge: challenge('register'),
        attestationType: 'none',
        excludeCredentials: keys.map(({ id, transports }) => ({ id, transports })),
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        timeout: FIVE_MINUTES,
      });
    },
    'POST /api/register': async ({ response }) => {
      const expectedChallenge = take(response, 'register');
      const { verified, registrationInfo } = await verifyRegistrationResponse({
        response,
        expectedChallenge,
        expectedOrigin: [...origins],
        expectedRPID: RP_ID,
        requireUserVerification: true,
      }).catch((error) => {
        throw new Refused(error.message);
      });
      if (!verified) throw new Refused('登记没有通过核对');
      const { credential, aaguid, credentialDeviceType, credentialBackedUp, userVerified } = registrationInfo;
      keys.push({ id: credential.id, publicKey: credential.publicKey, counter: credential.counter, transports: credential.transports });
      const summary = { provider: PROVIDERS[aaguid] ?? aaguid, synced: credentialDeviceType === 'multiDevice', backedUp: credentialBackedUp, userVerified };
      log.push({ step: '登记', ...summary });
      return summary;
    },
    'POST /api/add-key/options': () => ask('add-key'),
    'POST /api/approve/options': ({ id }) => ask('approve', describe(approvalOf(id))),
    'POST /api/approve': async ({ id, response }) => {
      const one = approvalOf(id);
      const result = await confirm('approve', describe(one), response);
      one.approved = true;
      log.push({ step: '批准', ...result });
      return result;
    },
    'POST /api/done': (body) => {
      // 只收认识的几项，都截短，因为会写进结果文件。
      const text = (value) => String(value ?? '').slice(0, 300);
      const notes = Array.isArray(body.notes) ? body.notes.slice(0, 20).map(text) : [];
      onDone({ ok: body.ok === true, browser: text(body.browser), notes, log });
      return {};
    },
  };

  async function handle(request, response) {
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    response.setHeader('content-security-policy', "default-src 'self'; connect-src 'self' http://gfs.localhost:*; frame-ancestors 'none'; base-uri 'none'");
    response.setHeader('referrer-policy', 'no-referrer');
    try {
      const { pathname } = new URL(request.url, 'http://localhost');
      const file = request.method === 'GET' && FILES[pathname];
      if (file) {
        response.writeHead(200, { 'content-type': file[1], 'cache-control': 'no-store' });
        return response.end(readFileSync(join(here, file[0])));
      }
      const route = routes[`${request.method} ${pathname}`];
      if (!route) return send(404, { message: '没有这个地址' });
      let body = {};
      if (request.method === 'POST') {
        if (!origins.has(request.headers.origin)) throw new Refused(`来源不对：${request.headers.origin}`);
        if (request.headers['content-type'] !== 'application/json') throw new Refused('只接受 JSON');
        let raw = '';
        for await (const chunk of request) {
          raw += chunk;
          if (raw.length > 100_000) throw new Refused('太长');
        }
        body = JSON.parse(raw);
      }
      send(200, await route(body));
    } catch (error) {
      if (!(error instanceof Refused)) console.error(error);
      send(error instanceof Refused ? 403 : 500, { message: error.message });
    }
  }

  const listening = [];
  const servers = [];
  for (let index = 0; index < ports; index += 1) {
    const server = createServer(handle);
    await new Promise((done, failed) => server.once('error', failed).listen(0, '127.0.0.1', done));
    listening.push(server.address().port);
    origins.add(`http://localhost:${server.address().port}`);
    servers.push(server);
  }
  return {
    ports: listening,
    setupCode,
    // 登记码放在 # 后面，不会出现在请求和日志里。
    url: `http://localhost:${listening[0]}/#code=${setupCode}`,
    log,
    stop: () => servers.forEach((server) => { server.close(); server.closeAllConnections(); }),
  };
}
