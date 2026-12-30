import { randomUUID } from 'node:crypto';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import type {
  Approval,
  ApprovalDetails,
  Character,
  Provider,
  Shot,
  VideoProviderTest,
  Voice,
} from '@green-fruit/shared';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { type Minimax, minimaxEnv, startMinimax } from '../../../test/support/minimax.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { AGENT_ROUTES, APPROVAL_ROUTES } from '../src/agent/gate.ts';
import { change, settingsClient } from './support.ts';

/** 供应商“MiniMax”的设置、音色，和 agent 提的真实配音。不启动后台，提交了的都停在排队中。 */
vi.setConfig({ testTimeout: 60_000 });
const KEY = 'sk-minimax-very-secret-7f3a';
const BOTH = 'minimax:Chinese (Mandarin)_Gentleman';
const CN_ONLY = 'minimax:male-qn-qingse';
const WORDS = { owner_words: '配音用真的' };

let cn: Minimax;
let intl: Minimax;
let studio: Studio;
let me: ReturnType<typeof settingsClient>;

beforeAll(async () => {
  cn = await startMinimax({ site: 'cn', key: KEY });
  intl = await startMinimax({ site: 'intl', key: `${KEY}-intl` });
});
afterAll(async () => {
  await cn.stop();
  await intl.stop();
});
beforeEach(async () => {
  cn.reset();
  intl.reset();
  const models = modelRuntimeFromEnv({ ...minimaxEnv(cn, intl), SECRETS_KEY: 'ab'.repeat(32) });
  studio = await startStudio({ config: { models } });
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(async () => {
  expect(studio.logs.join('')).not.toMatch(/sk-minimax|secret-in/);
  await studio.stop();
});

const tryAdd = (changes: object = {}) =>
  me.send('POST', '/api/providers', {
    body: {
      ...{ requestId: randomUUID(), name: 'MiniMax', protocol: 'minimax' },
      ...{ auth: 'bearer', region: 'cn', key: KEY },
      ...changes,
    },
  });
async function add(changes: object = {}): Promise<Provider> {
  const response = await tryAdd(changes);
  expect(response.statusCode, response.body).toBe(201);
  return response.json();
}
const edit = ({ id, version }: Provider, changes: object) =>
  me.send('PATCH', `/api/providers/${id}`, { body: change(version, changes) });
const check = async ({ id }: Provider): Promise<VideoProviderTest> =>
  (await me.send('POST', `/api/providers/${id}/test`)).json();
const voices = async (): Promise<Voice[]> => (await me.send('GET', '/api/voices')).json();
const realIds = async () => (await voices()).filter((one) => !one.simulated).map(({ id }) => id);
async function tryVoice(characterId: string, voiceId: string | null) {
  const url = `/api/characters/${characterId}`;
  const { version } = (await me.send('GET', url)).json<Character>();
  return me.send('PATCH', url, { body: change(version, { voiceId }) });
}
async function useVoice(shot: Shot, voiceId: string) {
  const response = await tryVoice(shot.lines[0]?.characterId ?? '', voiceId);
  expect(response.statusCode, response.body).toBe(200);
}

test('默认没有接上：真实的音色不列出来，也不能选', async () => {
  const all = await voices();
  expect(all).toHaveLength(8);
  expect(all.every(({ simulated, problem, sample }) => simulated && !problem && !sample)).toBe(
    true,
  );
  const { shot } = await me.newReadyShot({ texts: ['我来了。'] });
  const refused = await tryVoice(shot.lines[0]?.characterId ?? '', BOTH);
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    expect.stringContaining('请管理员在“模型”页添加供应商'),
  ]);
});

test('添加时要选站点，地址是固定的；只能有一个，不能改成别的接口', async () => {
  for (const [changes, message] of [
    [{ region: null }, '请选择国内站还是国际站'],
    [{ region: 'us-east-1' }, '请选择国内站还是国际站'],
    [{ baseUrl: 'https://example.com' }, '接口地址是固定的'],
    [{ auth: 'x_api_key' }, '不能用这个鉴权方式'],
    // 站点的写法不能当成 Bedrock 的区域。
    [{ protocol: 'bedrock', region: 'cn' }, '请填写区域'],
  ] as const) {
    const response = await tryAdd(changes);
    expect([response.statusCode, response.json().message]).toEqual([
      400,
      expect.stringContaining(message),
    ]);
  }
  const provider = await add();
  expect(provider).toMatchObject({ protocol: 'minimax', region: 'cn', models: [] });
  expect(JSON.stringify(provider)).not.toContain(KEY);
  expect((await tryAdd({ name: '另一个' })).json().message).toContain('已经有这种供应商了');
  const turned = await edit(provider, { protocol: 'sand_ai', key: KEY });
  expect([turned.statusCode, turned.json().message]).toEqual([
    400,
    expect.stringContaining('不能互相改'),
  ]);
  const model = await me.send('POST', `/api/providers/${provider.id}/models`, {
    body: { requestId: randomUUID(), name: 'speech-2.8-hd' },
  });
  expect(model.json().message).toContain('模型是固定的');
});

test('测试连接不花钱；换站点必须重新填密钥，填成另一个站点的说得明白', async () => {
  const provider = await add();
  expect(await check(provider)).toMatchObject({ ok: true, balanceCents: null });
  expect(cn.requests.map(({ endpoint }) => endpoint)).toEqual(['voices']);

  const silent = await edit(provider, { region: 'intl' });
  expect([silent.statusCode, silent.json().message]).toEqual([
    400,
    expect.stringContaining('密钥'),
  ]);
  const moved = await edit(provider, { region: 'intl', key: KEY });
  expect(moved.statusCode, moved.body).toBe(200);
  const wrong = await check(moved.json());
  expect(wrong.ok).toBe(false);
  expect(wrong.message).toContain('选错了站点');
  // 旧站点再也没有收到请求。
  expect([cn.requests.length, intl.requests.length]).toEqual([1, 1]);
  const right = await edit(moved.json(), { key: intl.key });
  expect(await check(right.json())).toMatchObject({ ok: true });
});

test('只列这个站点有的音色；换了站点，没有的那个说明要重新选，不悄悄换', async () => {
  const provider = await add();
  const before = await realIds();
  expect(before).toEqual(expect.arrayContaining([BOTH, CN_ONLY]));
  const { shot } = await me.newReadyShot({ texts: ['我来了。'] });
  await useVoice(shot, CN_ONLY);
  expect((await me.shotJobs(shot.id)).lines[0]).toMatchObject({ simulated: false, problem: null });

  expect((await edit(provider, { region: 'intl', key: intl.key })).statusCode).toBe(200);
  const after = await realIds();
  expect(after).toContain(BOTH);
  expect(after).not.toContain(CN_ONLY);
  const [line] = (await me.shotJobs(shot.id)).lines;
  expect(line?.problem).toContain('国际站没有“');
  const refused = await me.trySpeak(shot.id);
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    expect.stringContaining('请重新选择'),
  ]);
  expect(await realJobs()).toEqual([]);
  expect((await tryVoice(shot.lines[0]?.characterId ?? '', 'minimax:没有这个')).statusCode).toBe(
    400,
  );
});

test('停用之后不能选、不能提交；角色的音色留着，启用后照旧', async () => {
  const provider = await add();
  const { shot } = await me.newReadyShot({ texts: ['我来了。'] });
  await useVoice(shot, BOTH);
  const turn = async (how: 'disable' | 'restore') =>
    expect((await me.send('POST', `/api/providers/${provider.id}/${how}`)).statusCode).toBe(200);
  await turn('disable');
  expect((await me.shotJobs(shot.id)).lines[0]?.problem).toContain('已经停用');
  expect((await voices()).find(({ id }) => id === BOTH)?.problem).toContain('已经停用');
  expect((await me.trySpeak(shot.id)).statusCode).toBe(409);
  await turn('restore');
  expect((await me.shotJobs(shot.id)).lines[0]?.problem).toBeNull();
});

test('试听只有主人能点：agent 和批准都没有这条接口；价格变了、模拟的音色不做', async () => {
  const route = 'POST /api/works/:id/voice-samples';
  expect([AGENT_ROUTES.has(route), APPROVAL_ROUTES.has(route)]).toEqual([false, false]);
  await add();
  const { work } = await me.newReadyShot();
  const ask = (voiceId: string, fingerprint: string) =>
    me.send('POST', `/api/works/${work.id}/voice-samples`, {
      body: { requestId: randomUUID(), voiceId, fingerprint },
    });
  expect((await ask(BOTH, '0'.repeat(64))).statusCode).toBe(409);
  expect((await ask('simulated:child', '0'.repeat(64))).json().message).toContain('没有试听');
  expect(await studio.db.selectFrom('jobs').select('id').execute()).toEqual([]);
});

test('没有设预算的作品不能做试听；同一个编号再发一次只做一次', async () => {
  await add();
  const { work } = await me.newReadyShot({ budgetCents: null });
  const sample = (await voices()).find(({ id }) => id === BOTH)?.sample;
  const body = { requestId: randomUUID(), voiceId: BOTH, fingerprint: sample?.fingerprint };
  const ask = () => me.send('POST', `/api/works/${work.id}/voice-samples`, { body });
  expect((await ask()).json().message).toContain('预算');
  await me.setBudget(work.id, 100);
  expect([(await ask()).statusCode, (await ask()).statusCode]).toEqual([201, 200]);
  expect(await studio.db.selectFrom('jobs').select('cost_cents').execute()).toEqual([
    { cost_cents: sample?.cents },
  ]);
});

/** agent 给镜头提的真实配音。 */
async function askForSpeech(agent: AgentClient, shot: Shot) {
  return agent.use('generate', {
    scope: { kind: 'segments', ids: [shot.segment.id] },
    ...WORDS,
  });
}
const realJobs = () =>
  studio.db.selectFrom('jobs').selectAll().where('simulated', '=', false).execute();

test('agent 提的真实配音先等主人批准，写明是真的花钱、念的是哪几句；批准后才提交', async () => {
  await add();
  const { shot } = await me.newReadyShot({ texts: ['你说过会等我的。', '我来了。'] });
  await useVoice(shot, BOTH);
  const agent = await connectAgent(studio);
  const said = await askForSpeech(agent, shot);
  expect(said.text).toContain('2 句配音');
  expect(said.text).toContain('真的花钱');
  expect(await realJobs()).toEqual([]);

  const url = `/api/approvals/${said.data.approvalId}`;
  const seen = (await me.send('GET', url)).json<Approval>();
  expect(seen).toMatchObject({ status: 'pending', cents: 2 });
  expect(seen.items).toMatchObject([
    {
      simulated: false,
      how: '2 句配音，音色：温润男声',
      cents: 2,
      modelLabel: 'MiniMax speech-2.8-hd',
    },
  ]);
  expect(seen.items[0]?.consoleUrl).toContain('platform.minimax.cn');
  const [details] = (await me.send('GET', `${url}/details`)).json<(ApprovalDetails | null)[]>();
  expect(details?.lines).toEqual([
    { speaker: '温润男声', text: '你说过会等我的。' },
    { speaker: '温润男声', text: '我来了。' },
  ]);
  const done = await me.send('POST', `${url}/approve`, {
    body: { fingerprint: seen.fingerprint },
  });
  expect(done.statusCode, done.body).toBe(200);
  expect((await realJobs()).map(({ kind, approval_id }) => [kind, approval_id])).toEqual(
    Array(2).fill(['speech', said.data.approvalId]),
  );
});

test('agent 提了之后换了音色或站点：不照旧的批准', async () => {
  const provider = await add();
  const { shot } = await me.newReadyShot({ texts: ['等'.repeat(200)] });
  await useVoice(shot, BOTH);
  const agent = await connectAgent(studio);
  const url = `/api/approvals/${(await askForSpeech(agent, shot)).data.approvalId}`;
  const { fingerprint } = (await me.send('GET', url)).json<Approval>();
  expect((await edit(provider, { region: 'intl', key: intl.key })).statusCode).toBe(200);
  const now = (await me.send('GET', url)).json<Approval>();
  expect(now.changes.join('')).toMatch(/价格|元/);
  const refused = await me.send('POST', `${url}/approve`, { body: { fingerprint } });
  expect(refused.statusCode).toBe(409);
  expect(await realJobs()).toEqual([]);
});

test('一次里有真的也有模拟的：agent 说清楚哪些不花钱；又有人换成真的，批准页写明', async () => {
  await add();
  const story = await me.newReadyShot({ texts: ['我来了。'] });
  await useVoice(story.shot, BOTH);
  const other = await me.newCharacter(story.work.id, '陆沉');
  expect((await tryVoice(other.id, 'simulated:young-man-warm')).statusCode).toBe(200);
  const [line] = story.shot.lines;
  const second = await me.saveShot(await me.newShot(story.scene.id), {
    cast: story.shot.cast,
    action: '转身',
    lines: [{ ...line, id: randomUUID(), characterId: other.id, text: '好。', offscreen: true }],
  });
  const agent = await connectAgent(studio);
  const said = await agent.use('generate', {
    scope: { kind: 'segments', ids: [story.shot.segment.id, second.segment.id] },
    ...WORDS,
  });
  expect(said.text).toContain('一共 0.01 元，真的花钱。里面镜头 2 的 1 句配音是模拟的，不花钱');
  expect((await tryVoice(other.id, BOTH)).statusCode).toBe(200);
  const now = (await me.send('GET', `/api/approvals/${said.data.approvalId}`)).json<Approval>();
  expect(now.changes.join()).toContain('镜头 2：换了音色，多了 1 句真的配音，会花钱');
});

test('主人给过额度的，配音直接从额度里花；用模拟音色的不碰额度', async () => {
  await add();
  const agent = await connectAgent(studio);
  const withAllowance = async () => {
    const story = await me.newReadyShot({ texts: ['我来了。'] });
    const given = await me.send('POST', `/api/works/${story.work.id}/allowance`, {
      body: { terms: { cents: 10, expiresAt: null, includesFree: false }, seen: null },
    });
    expect(given.statusCode, given.body).toBe(200);
    return story.shot;
  };
  expect((await askForSpeech(agent, await withAllowance())).text).toContain('都是模拟的');
  expect(await realJobs()).toEqual([]);

  const shot = await withAllowance();
  await useVoice(shot, BOTH);
  const paid = await askForSpeech(agent, shot);
  expect(paid.text).toContain('从主人给的额度里花的');
  expect(paid.text).toContain('额度还剩 0.09 元');
  expect(await realJobs()).toMatchObject([{ kind: 'speech', cost_cents: 1 }]);
});

test('agent 看得到能用的音色，记录里写名字；换成真的声音写明以后要花钱', async () => {
  await add();
  const { shot, work } = await me.newReadyShot({ texts: ['我来了。'] });
  const agent = await connectAgent(studio);
  const { data } = await agent.use('read_settings', { workId: work.id, withVoices: true });
  const listed = JSON.stringify(data.voices);
  expect(listed).toContain(`${BOTH}｜温润男声`);
  expect(listed).toContain('simulated:child｜童声');
  expect(listed.length).toBeLessThan(4000);
  const characterId = shot.lines[0]?.characterId ?? '';
  const { version } = (await me.send('GET', `/api/characters/${characterId}`)).json<Character>();
  await agent.use('save_character', { characterId, version, voiceId: BOTH });
  const { rows } = await studio.pool.query('select changes::text from agent_activities');
  const steps = rows.map(({ changes }) => changes).join('');
  expect(steps).toContain('温润男声（真的声音，配音要花钱）');
  expect(steps).not.toContain('minimax:');
});
