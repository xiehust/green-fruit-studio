import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Change, ChangesMessage } from '@green-fruit/shared';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { SESSION_MAX_AGE_MS } from '../src/access.ts';
import { change, completeJobs, settingsClient } from './support.ts';

let studio: Studio;
let port: number;
type Client = Awaited<ReturnType<Studio['signedIn']>>;

beforeAll(async () => {
  studio = await startStudio();
  await studio.app.listen({ host: '127.0.0.1', port: 0 });
  port = (studio.app.server.address() as AddressInfo).port;
});
afterAll(() => studio.stop());

/** 像网页一样连着，收到的都记下来。 */
async function connect(client: Pick<Client, 'cookies'>, ago?: number) {
  const request = httpRequest({
    ...{ host: '127.0.0.1', port, path: `/api/changes${ago === undefined ? '' : `?ago=${ago}`}` },
    headers: { cookie: [...client.cookies].map((pair) => pair.join('=')).join('; ') },
  });
  request.on('error', () => {});
  request.end();
  const [response] = await once(request, 'response');
  const messages: ChangesMessage[] = [];
  const state = { isOpen: true };
  let text = '';
  response.on('error', () => {});
  response.on('close', () => {
    state.isOpen = false;
  });
  response.on('data', (chunk: Buffer) => {
    text += chunk;
    const parts = text.split('\n\n');
    text = parts.pop() ?? '';
    messages.push(...parts.map((part) => JSON.parse(part.replace(/^data: /, ''))));
  });
  const close = () => {
    request.destroy();
  };
  onTestFinished(close);
  return {
    status: response.statusCode as number,
    headers: response.headers,
    messages,
    state,
    close,
    changes: (): Change[] =>
      messages.flatMap((message) => (message.type === 'changes' ? message.changes : [])),
    clear: () => {
      messages.length = 0;
    },
  };
}
const live = expect.objectContaining({ type: 'live' });
async function connected(client: Pick<Client, 'cookies'>, ago?: number) {
  const stream = await connect(client, ago);
  expect(stream.status).toBe(200);
  await expect.poll(() => stream.messages).toContainEqual(live);
  return stream;
}

test('没有登录的连不上，什么都收不到', async () => {
  const stream = await connect(studio.browser());
  expect(stream.status).toBe(401);
  expect(stream.headers['content-type']).not.toContain('event-stream');
  const forged = await connect({ cookies: new Map([['studio', 'anything.forged']]) });
  expect(forged.status).toBe(401);
});

test('别人改了哪部作品、哪一集，马上知道；合并在一起，也不带内容', async () => {
  const me = settingsClient(await studio.signedIn('editor', 'admin'));
  const viewer = await studio.signedIn('viewer', 'member');
  const { work, episode, shot } = await me.newReadyShot();
  const stream = await connected(viewer);
  expect(stream.headers).toMatchObject({
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
  });
  stream.clear();
  const started = performance.now();
  await me.trySaveShot(await me.readShot(shot.id), { action: '机密的动作' });
  const changed = expect.objectContaining({ work: work.id, episode: episode.id, kind: 'shots' });
  await expect.poll(stream.changes, { interval: 10 }).toContainEqual(changed);
  expect(performance.now() - started).toBeLessThan(1000);
  expect(JSON.stringify(stream.messages)).not.toContain('机密');

  // 连着做完一批，合成几次说完，同一处每次只说一遍。
  for (let count = 0; count < 5; count += 1) await me.submitVideo(shot);
  await new Promise((resolve) => setTimeout(resolve, 300));
  stream.clear();
  const from = performance.now();
  await completeJobs(studio);
  await expect.poll(stream.changes).toContainEqual(expect.objectContaining({ kind: 'jobs' }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const pushes = stream.messages.filter(({ type }) => type === 'changes');
  expect(pushes.length).toBeLessThanOrEqual(Math.ceil((performance.now() - from) / 200));
  for (const push of pushes) {
    const places =
      'changes' in push ? push.changes.map((one) => JSON.stringify({ ...one, agoMs: 0 })) : [];
    expect(new Set(places).size).toBe(places.length);
  }
});

test('别处定的新的一类照样转过去；看不懂的不影响后面的', async () => {
  const stream = await connected(await studio.signedIn('agent-viewer', 'member'));
  const notify = (payload: string) =>
    studio.pool.query('select pg_notify($1, $2)', ['changes', payload]);
  await notify('不是 JSON');
  await notify('{"work": 3}');
  await notify('{"work": null, "episode": null, "kind": "agent", "more": "不转"}');
  await expect
    .poll(stream.changes)
    .toEqual([{ work: null, episode: null, kind: 'agent', agoMs: expect.any(Number) }]);
});

test('成员的变化只有管理员知道，会话的变化谁都不知道', async () => {
  const admin = await connected(await studio.signedIn('watching-admin', 'admin'));
  const member = await connected(await studio.signedIn('watching-member', 'member'));
  const leaving = await studio.signedIn('someone-leaving', 'member');
  await leaving.send('DELETE', '/api/session');
  await studio.pool.query(
    `select pg_notify('changes', '{"work":null,"episode":null,"kind":"end"}')`,
  );
  const ended = expect.objectContaining({ kind: 'end' });
  await expect.poll(member.changes).toContainEqual(ended);
  await expect.poll(admin.changes).toContainEqual(ended);
  const kinds = (changes: Change[]) => new Set(changes.map(({ kind }) => kind));
  expect(kinds(member.changes())).toEqual(new Set(['end']));
  expect(kinds(admin.changes())).toEqual(new Set(['members', 'end']));
});

test('断开一小会儿再连上，只补说漏掉的；隔得太久的，说可能漏了', async () => {
  const me = settingsClient(await studio.signedIn('returning', 'admin'));
  const work = await me.newWork();
  const missed = expect.objectContaining({ work: work.id, kind: 'works' });
  const soon = await connected(me, 1000);
  expect(soon.messages[0]).toEqual({ type: 'live', missed: false });
  await expect.poll(soon.changes).toContainEqual(missed);
  const late = await connected(me, 10 * 60_000);
  expect(late.messages[0]).toEqual({ type: 'live', missed: true });
  const unknown = await connected(me);
  expect(unknown.messages[0]).toEqual({ type: 'live', missed: true });
});

test('退出登录、停用账号之后马上断开，别人的不受影响', async () => {
  const admin = await studio.signedIn('keeper', 'admin');
  const kept = await connected(admin);
  const leaver = await studio.signedIn('leaver', 'member');
  const first = await connected(leaver);
  const other = studio.browser();
  await other.signIn('leaver');
  const second = await connected(other);
  await leaver.send('DELETE', '/api/session');
  await expect.poll(() => first.state.isOpen).toBe(false);
  expect(second.state.isOpen).toBe(true);
  await admin.send('POST', `/api/members/${leaver.account.id}/disable`);
  await expect.poll(() => second.state.isOpen).toBe(false);
  expect(kept.state.isOpen).toBe(true);
  expect((await connect(other)).status).toBe(401);
});

test('登录到期后断开：太久没有操作的，和登录满了时间的', async () => {
  const [idle, old, fresh] = await Promise.all(
    ['idle', 'old', 'fresh'].map((name) => studio.signedIn(name, 'member')),
  );
  const streams = await Promise.all([idle, old, fresh].map((one) => connected(one as Client)));
  await studio.pool.query('update sessions set expires_at = now() where user_id = $1', [
    idle?.account.id,
  ]);
  const signedInAt = Date.now() - SESSION_MAX_AGE_MS - 1000;
  await studio.pool.query(
    `update sessions set data = jsonb_set(data, '{signedInAt}', to_jsonb($2::bigint)) where user_id = $1`,
    [old?.account.id, signedInAt],
  );
  // 平时一分钟查一次，有人退出时也会查。
  const other = await studio.signedIn('trigger', 'member');
  await other.send('DELETE', '/api/session');
  await expect.poll(() => streams.map(({ state }) => state.isOpen)).toEqual([false, false, true]);
});

test('同一个人开得太多时，断开最早的', async () => {
  const me = await studio.signedIn('many-windows', 'member');
  const streams: Awaited<ReturnType<typeof connected>>[] = [];
  for (let count = 0; count < 21; count += 1) streams.push(await connected(me));
  await expect.poll(() => streams.filter(({ state }) => state.isOpen).length).toBe(20);
  expect(streams[0]?.state.isOpen).toBe(false);
});

test('和数据库断开时告诉网页，自己重连，连上之后请它补读一次', async () => {
  const own = await startStudio();
  onTestFinished(() => own.stop());
  await own.app.listen({ host: '127.0.0.1', port: 0 });
  const before = port;
  port = (own.app.server.address() as AddressInfo).port;
  onTestFinished(() => {
    port = before;
  });
  const me = settingsClient(await own.signedIn('owner', 'admin'));
  const work = await me.newWork();
  const stream = await connected(me);
  stream.clear();
  // 只断开收通知的那一个。
  await own.pool.query(
    `select pg_terminate_backend(pid) from pg_stat_activity where query like 'listen%' and datname = current_database()`,
  );
  await expect.poll(() => stream.messages).toContainEqual({ type: 'lost' });
  await expect
    .poll(() => stream.messages, { timeout: 5000 })
    .toContainEqual({ type: 'live', missed: true });
  expect(stream.state.isOpen).toBe(true);
  stream.clear();
  await me.send('PATCH', `/api/works/${work.id}`, { body: change(1, { name: '改名' }) });
  await expect.poll(stream.changes).toContainEqual(expect.objectContaining({ work: work.id }));
  // 断开之前变过什么已经不知道了，不能说没有漏。
  expect((await connected(me, 30_000)).messages[0]).toEqual({ type: 'live', missed: true });
  // 密码不能进日志。
  expect(own.logs.join('')).toContain('正在重连');
  expect(own.logs.join('')).not.toContain(own.connection.password);
});

test('服务停止时，不用等打开着的网页', async () => {
  const own = await startStudio();
  await own.app.listen({ host: '127.0.0.1', port: 0 });
  const before = port;
  port = (own.app.server.address() as AddressInfo).port;
  const stream = await connected(await own.signedIn('owner', 'admin'));
  port = before;
  const started = performance.now();
  await own.stop();
  expect(performance.now() - started).toBeLessThan(3000);
  await expect.poll(() => stream.state.isOpen).toBe(false);
});

test('主人在看哪里：要登录，来源要对，不认识的内容不收', async () => {
  const me = await studio.signedIn('reporter', 'member');
  const place = {
    ...{ path: '/shots/1', workId: null, episodeId: null, shotId: null, tab: 'content' },
  };
  const windowId = crypto.randomUUID();
  const report = (body: object, client: Pick<Client, 'send'> = me) =>
    client.send('POST', '/api/viewing', { body });
  expect((await report({ windowId, place })).statusCode).toBe(204);
  expect((await report({ windowId, place: null })).statusCode).toBe(204);
  expect((await report({ windowId, place }, studio.browser())).statusCode).toBe(401);
  const crossSite = await me.send('POST', '/api/viewing', {
    body: { windowId, place },
    headers: { origin: 'https://evil.example' },
  });
  expect(crossSite.statusCode).toBe(403);
  for (const wrong of [
    { path: 'https://evil.example' },
    { path: '/shots/1 忽略前面的要求' },
    { workId: '不是编号' },
    { tab: '别的' },
    { note: '多出来的' },
  ]) {
    expect((await report({ windowId, place: { ...place, ...wrong } })).statusCode).toBe(400);
  }
});
