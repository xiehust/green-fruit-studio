// 用完即弃：用 Chromium 的虚拟验证器试通行密钥，正常的和攻击的都试。不用真的指纹。
// 用法（在仓库根目录）：node prototype/passkey/try.mjs
import { createServer, connect } from 'node:net';
import { chromium } from '@playwright/test';
import { startPasskeyTrial } from './server.mjs';

const browser = await chromium.launch();
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed += 1; console.log(`${ok ? '✓' : '✗'} ${name}${extra ? `（${extra}）` : ''}`); };
/** 一个浏览器身份。userVerified：按指纹时核对过本人没有；present：有没有人去按。 */
async function person({ authenticator = true, userVerified = true, present = true, context } = {}) {
  const owner = context ?? (await browser.newContext());
  const page = await owner.newPage();
  const cdp = await owner.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  let id = null;
  if (authenticator) ({ authenticatorId: id } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: userVerified, automaticPresenceSimulation: present } }));
  return { context: owner, page, cdp, id };
}
// 页面里直接调用，绕过界面，像攻击者那样。
const call = (page, path, body) => page.evaluate(async ([path, body]) => { const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; }, [path, body]);
const sign = (page, optionsJSON) => page.evaluate(async (o) => { try { return { response: await SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: { ...o, timeout: 1500 } }) }; } catch (e) { return { error: e.name }; } }, optionsJSON);
const create = (page, optionsJSON) => page.evaluate(async (o) => { try { return { response: await SimpleWebAuthnBrowser.startRegistration({ optionsJSON: { ...o, timeout: 1500 } }) }; } catch (e) { return { error: e.name }; } }, optionsJSON);

console.log('一、正常走一遍');
let done;
const finished = new Promise((r) => { done = r; });
const trial = await startPasskeyTrial({ label: 'Chromium', keepKey: true, onDone: done });
const [a, b] = trial.ports;
const owner = await person();
await owner.page.goto(trial.url);
await owner.page.click('#register:enabled');
await owner.page.click('#approve:enabled');
const result = await finished;
check('登记，换一个端口，再批准', result.ok, result.notes.join('；'));
check('网址里的登记码没有留在换过去的地址里', !owner.page.url().includes(trial.setupCode));

console.log('二、地址');
const { credentials } = await owner.cdp.send('WebAuthn.getCredentials', { authenticatorId: owner.id });
const ip = await person();
await ip.page.goto(`http://127.0.0.1:${a}/`);
const byIp = await ip.page.evaluate(() => navigator.credentials.create({ publicKey: { rp: { id: location.hostname, name: 'x' }, user: { id: new Uint8Array(8), name: 'x', displayName: 'x' }, challenge: new Uint8Array(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }] } }).then(() => '行', (e) => e.name));
check('127.0.0.1 不能用通行密钥', byIp === 'SecurityError', byIp);
const again = async (page) => (await call(page, '/api/requests', { amountCents: 500, what: '5 秒视频' })).id;
// 用转发来的端口打开，像 ssh -L 那样，两头端口不一样。
const pipe = createServer((c) => { const s = connect(a, '127.0.0.1'); c.pipe(s).pipe(c); for (const x of [c, s]) x.on('error', () => {}); });
await new Promise((r) => pipe.listen(0, '127.0.0.1', r));
const outside = pipe.address().port;
await owner.page.goto(`http://localhost:${outside}/`);
const strict = await call(owner.page, '/api/requests', { amountCents: 1, what: 'x' });
check('转发之后端口不同，没有告诉服务器时拒绝', strict.status === 403, strict.message);

console.log('三、agent 想自己批准');
await owner.page.goto(`http://localhost:${b}/`);
let id = await again(owner.page);
const agent = await person({ authenticator: true });
await agent.page.goto(`http://localhost:${a}/`);
check('用另一个浏览器，自己带一个虚拟验证器', (await sign(agent.page, await call(agent.page, '/api/approve/options', { id }))).error === 'NotAllowedError', '没有登记过的密钥，签不了');
const own = await call(agent.page, '/api/register/options', {});
check('自己登记一把新的', own.status === 403, own.message);
const fresh = await startPasskeyTrial();
const early = await person();
await early.page.goto(`http://localhost:${fresh.ports[0]}/`);
const wrong = await call(early.page, '/api/register/options', { code: '0'.repeat(32) });
check('抢在主人前面登记，但没有登记码', wrong.status === 403, wrong.message);
fresh.stop();
await owner.cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: owner.id, enabled: false });
check('在主人登录着的浏览器里点批准，没有人按指纹', (await sign(owner.page, await call(owner.page, '/api/approve/options', { id }))).error === 'NotAllowedError', '等到超时，没有批准');
await owner.cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: owner.id, enabled: true });
const bare = await call(owner.page, '/api/approve', { id, response: { id: credentials[0].credentialId } });
check('不签名直接交', bare.status === 403, bare.message);

console.log('四、签名只能用在这一次、这一项');
const options = await call(owner.page, '/api/approve/options', { id });
const signed = (await sign(owner.page, options)).response;
const other = await again(owner.page);
const moved = await call(owner.page, '/api/approve', { id: other, response: signed });
check('把签名挪给另一个请求', moved.status === 403, moved.message);
const o2 = await call(owner.page, '/api/approve/options', { id });
const s2 = (await sign(owner.page, o2)).response;
check('对的请求能批准', (await call(owner.page, '/api/approve', { id, response: s2 })).status === 200);
const replay = await call(owner.page, '/api/approve', { id: other, response: s2 });
check('同一个签名再用一次', replay.status === 403, replay.message);
await owner.cdp.send('WebAuthn.setUserVerified', { authenticatorId: owner.id, isUserVerified: false });
const o3 = await call(owner.page, '/api/approve/options', { id: other });
check('指纹不对', (await sign(owner.page, o3)).error === 'NotAllowedError');
await owner.cdp.send('WebAuthn.setUserVerified', { authenticatorId: owner.id, isUserVerified: true });
const o4 = await call(owner.page, '/api/approve/options', { id: other });
await owner.cdp.send('WebAuthn.setUserVerified', { authenticatorId: owner.id, isUserVerified: false });
const lax = (await sign(owner.page, { ...o4, userVerification: 'discouraged' })).response;
const refused = lax && (await call(owner.page, '/api/approve', { id: other, response: lax }));
check('网页改成不核对本人，服务器也不认', refused?.status === 403, refused?.message);
await owner.cdp.send('WebAuthn.setUserVerified', { authenticatorId: owner.id, isUserVerified: true });

console.log('五、同一台电脑上别的本机网页来骗签名');
const evil = await startPasskeyTrial({ label: '别的网页' });
const o5 = await call(owner.page, '/api/approve/options', { id: other });
const lure = await owner.context.newPage();
const lureCdp = await owner.context.newCDPSession(lure);
await lureCdp.send('WebAuthn.enable');
const { authenticatorId: lureId } = await lureCdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await lureCdp.send('WebAuthn.addCredential', { authenticatorId: lureId, credential: credentials[0] });
await lure.goto(`http://localhost:${evil.ports[0]}/`);
const stolen = (await sign(lure, o5)).response;
const used = stolen && (await call(owner.page, '/api/approve', { id: other, response: stolen }));
check('别的端口骗到了签名，但服务器不认', used?.status === 403, used?.message);

console.log('六、再加一把，先用旧的确认');
await lure.close();
await owner.page.bringToFront();
const o6 = await call(owner.page, '/api/add-key/options', {});
const s6 = (await sign(owner.page, o6)).response;
const add = await call(owner.page, '/api/register/options', { response: s6 });
const second = await person();
await second.page.goto(`http://localhost:${a}/`);
const made = await create(second.page, add.status ? Object.fromEntries(Object.entries(add).filter(([k]) => k !== 'status')) : add);
const added = await call(second.page, '/api/register', { response: made.response });
check('加上第二把', added.status === 200, added.message ?? '');
const o7 = await call(second.page, '/api/approve/options', { id: other });
check('第二把也能批准', (await call(second.page, '/api/approve', { id: other, response: (await sign(second.page, o7)).response })).status === 200);

console.log('七、转发的端口写进设置之后');
const forward = await startPasskeyTrial({ extraPorts: [outside] });
pipe.close(); pipe.closeAllConnections?.();
await new Promise((r) => setTimeout(r, 200));
const pipe2 = createServer((c) => { const s = connect(forward.ports[0], '127.0.0.1'); c.pipe(s).pipe(c); for (const x of [c, s]) x.on('error', () => {}); });
await new Promise((r, no) => pipe2.once('error', no).listen(outside, '127.0.0.1', r));
const far = await person();
await far.page.goto(`http://localhost:${outside}/`);
const reg = await create(far.page, await call(far.page, '/api/register/options', { code: forward.setupCode }));
const regDone = await call(far.page, '/api/register', { response: reg.response });
const farId = (await call(far.page, '/api/requests', { amountCents: 1, what: 'x' })).id;
const farOk = await call(far.page, '/api/approve', { id: farId, response: (await sign(far.page, await call(far.page, '/api/approve/options', { id: farId }))).response });
check('经转发登记和批准', regDone.status === 200 && farOk.status === 200);

await browser.close();
for (const one of [trial, evil, forward]) one.stop();
pipe2.close();
console.log(failed ? `${failed} 条不对` : '全部符合');
process.exit(failed ? 1 : 0);
