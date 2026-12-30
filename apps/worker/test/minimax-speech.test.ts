import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import type {
  Approval,
  Character,
  Job,
  Provider,
  Shot,
  ShotJobs,
  Voice,
} from '@green-fruit/shared';
import { AUTO_LINE } from '@green-fruit/shared';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import {
  type Minimax,
  minimaxEnv,
  minimaxError,
  startMinimax,
} from '../../../test/support/minimax.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker, type Worker, waitForJob } from '../../../test/support/worker.ts';
import { change, expectRecordsHaveFiles, settingsClient } from '../../api/test/support.ts';
import { costOf } from './support.ts';

vi.setConfig({ testTimeout: 60_000 });
const SECRETS_KEY = 'ab'.repeat(32);
const KEY = 'sk-minimax-very-secret-7f3a';
const VOICE = 'minimax:Chinese (Mandarin)_Gentleman';

let cn: Minimax;
let intl: Minimax;
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let provider: Provider;
let worker: Worker | null = null;
let output = '';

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
  output = '';
  const models = modelRuntimeFromEnv({ ...minimaxEnv(cn, intl), SECRETS_KEY });
  studio = await startStudio({ config: { models } });
  me = settingsClient(await studio.signedIn('owner', 'admin'));
  provider = await me.post<Provider>('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: 'MiniMax', protocol: 'minimax' },
    ...{ auth: 'bearer', region: 'cn', key: KEY },
  });
});
afterEach(async () => {
  await stop();
  await expectNoSecrets();
  await studio.stop();
});

const start = async (env: Record<string, string> = {}) => {
  const all = { ...minimaxEnv(cn, intl), SECRETS_KEY, ...env };
  worker = await startWorker(studio, { env: all });
};
async function stop(how: 'stop' | 'kill' = 'stop') {
  await worker?.[how]();
  output += worker?.output() ?? '';
  worker = null;
}
/** 密钥和供应商的原文，不能留在日志、数据库、接口的回答里。 */
async function expectNoSecrets() {
  const secret = /sk-minimax|secret-in/;
  expect(output).not.toMatch(secret);
  expect(studio.logs.join('')).not.toMatch(secret);
  for (const table of ['jobs', 'job_events', 'received_results', 'providers']) {
    const { rows } = await studio.pool.query(`select row_to_json(t)::text as line from ${table} t`);
    expect(rows.map(({ line }) => line).join('')).not.toMatch(secret);
  }
}

/** 几句台词，说话的人用真实的音色。 */
async function newSpoken(...texts: string[]): Promise<Shot> {
  const { shot } = await me.newReadyShot({ texts });
  await pickVoice(shot.lines[0]?.characterId ?? '', VOICE);
  return shot;
}
async function pickVoice(characterId: string, voiceId: string) {
  const url = `/api/characters/${characterId}`;
  const { version } = (await me.send('GET', url)).json<Character>();
  const response = await me.send('PATCH', url, { body: change(version, { voiceId }) });
  expect(response.statusCode, response.body).toBe(200);
}
const wait = (job: Pick<Job, 'id'> | undefined, status: Job['status']) =>
  waitForJob(me.readJob, job?.id ?? '', status);
const messages = ({ events }: Job) => events.map(({ message }) => message).join(' → ');
/** 等后台真的发出了请求，供应商一直不回答。 */
function hold() {
  const reached = Promise.withResolvers<void>();
  cn.next('speech', () => {
    reached.resolve();
    return undefined;
  });
  return reached.promise;
}

test('从提交到保存：发的是台词原文和角色的音色，按实际用量记在真实的一边', async () => {
  const shot = await newSpoken('你说过会等我的。', '我来了。');
  const quoted = await me.shotJobs(shot.id);
  // 7 个汉字加 1 个句号是 15 个字符，0.5 分，不足一分按一分算。
  expect(quoted.lines.map(({ cents, simulated }) => [cents, simulated])).toEqual([
    [1, false],
    [1, false],
  ]);
  const { jobs } = await me.speak(shot.id);
  expect(jobs[0]).toMatchObject({ simulated: false, modelLabel: 'MiniMax speech-2.8-hd' });
  await start();
  for (const job of jobs) await wait(job, 'succeeded');

  expect(
    cn.spoken.map(({ body }) => body).toSorted((a, b) => b.text.length - a.text.length),
  ).toEqual(
    ['你说过会等我的。', '我来了。'].map((text) => ({
      model: 'speech-2.8-hd',
      text,
      stream: false,
      voice_setting: { voice_id: 'Chinese (Mandarin)_Gentleman' },
      audio_setting: { sample_rate: 44_100, format: 'wav', channel: 1 },
      output_format: 'hex',
      aigc_watermark: false,
    })),
  );
  const done = await me.shotJobs(shot.id);
  expect(done.spending).toEqual({
    real: { reservedCents: 0, settledCents: 2 },
    simulated: { reservedCents: 0, settledCents: 0 },
  });
  const [first] = done.lines;
  expect(first?.take).toMatchObject({ contentType: 'audio/wav', durationMs: 900 });
  expect(first?.takes[0]).toMatchObject({ voice: '温润男声', simulated: false, expired: false });
  expect((await me.readJob(jobs[0]?.id ?? '')).consoleUrl).toContain('platform.minimax.cn');
  await expectRecordsHaveFiles(studio);

  // 换了音色，旧的可能过期，不自动重做。
  await pickVoice(shot.lines[0]?.characterId ?? '', 'minimax:Chinese (Mandarin)_Radio_Host');
  const changed = (await me.shotJobs(shot.id)).lines[0];
  expect([changed?.take, changed?.takes[0]?.expired]).toEqual([null, true]);
  expect(cn.spoken).toHaveLength(2);
});

test('定了怎么念：只有这几句可能过期，重配时照着发；台词原文不变，改回自动又能用原来的', async () => {
  const shot = await newSpoken('你怎么在这里！', '我来了。', '走吧。');
  await start();
  for (const job of (await me.speak(shot.id)).jobs) await wait(job, 'succeeded');
  cn.reset();
  const agent = await connectAgent(studio);
  const [first, second] = shot.lines;
  const { items } = (
    await agent.use('read_episode', { episodeId: shot.episode.id, withLines: true })
  ).data;
  expect(items[0].lines[0]).toMatchObject({ text: '你怎么在这里！', delivery: '自动' });

  const at = (line: typeof first) => ({ shotId: shot.id, lineId: line?.id });
  const wrong = await agent.tryUse('set_delivery', {
    lines: [{ ...at(first), say: '【倒吸一口气】你在这里！' }],
  });
  expect([wrong.isError, wrong.text]).toEqual([true, expect.stringContaining('一字不差')]);
  await agent.use('set_delivery', {
    lines: [
      {
        ...at(first),
        ...{ emotion: 'surprised', speed: 1.15, pitch: 3, volume: 1.4 },
        say: '【倒吸一口气】你怎么在这里！',
      },
      { ...at(second), emotion: 'calm', speed: 0.85 },
    ],
  });
  const expired = await me.shotJobs(shot.id);
  expect(expired.lines.map(({ take }) => take === null)).toEqual([true, true, false]);
  expect(expired.lines[0]?.takes[0]?.changes).toEqual([
    {
      what: '怎么念改了',
      before: '全部自动',
      after: '惊讶，语速 1.15 倍，音高 +3，音量 1.4 倍，开头倒吸一口气',
    },
  ]);

  // 先报价，只有这两句；批准页上写明各怎么念。
  const scope = { kind: 'episode', id: shot.episode.id };
  const batch = { scope, video: false, remakeExpired: true, owner_words: '重配吧' };
  await agent.use('quote', { scope, video: false, remakeExpired: true });
  const { approvalId } = (await agent.use('generate', batch)).data;
  const url = `/api/approvals/${approvalId}`;
  const approval = (await me.send('GET', url)).json<Approval>();
  expect(approval.items[0]?.how).toContain('2 句配音');
  const details = (await me.send('GET', `${url}/details`)).json();
  expect(JSON.stringify(details)).toContain('惊讶，语速 1.15 倍');
  const { fingerprint } = approval;
  const yes = await me.send('POST', `${url}/approve`, { body: { fingerprint } });
  expect(yes.statusCode, yes.body).toBeLessThan(300);
  await expect.poll(() => cn.spoken.length, { timeout: 20_000 }).toBe(2);
  const sent = new Map(cn.spoken.map(({ body }) => [body.text, body.voice_setting]));
  expect(Object.fromEntries(sent)).toEqual({
    '(gasps)你怎么在这里！': {
      voice_id: 'Chinese (Mandarin)_Gentleman',
      ...{ speed: 1.15, vol: 1.4, pitch: 3, emotion: 'surprised' },
    },
    '我来了。': { voice_id: 'Chinese (Mandarin)_Gentleman', speed: 0.85, emotion: 'calm' },
  });
  await expect
    .poll(async () => (await me.shotJobs(shot.id)).lines.every(({ take }) => take), {
      timeout: 20_000,
    })
    .toBe(true);
  const now = await me.readShot(shot.id);
  expect(now.lines.map(({ text }) => text)).toEqual(['你怎么在这里！', '我来了。', '走吧。']);
  // 视频的快照里只有原文，没有怎么念。
  const { request } = (await me.send('GET', `/api/segments/${shot.segment.id}/preview`)).json();
  expect(JSON.stringify(request)).toContain('你怎么在这里！');
  expect(JSON.stringify(request)).not.toMatch(/gasps|倒吸/);

  // 改回自动，原来的又能用了；改台词的字，插在里面的跟着挪。
  await me.saveShot(now, {
    lines: now.lines.map((line) => ({ ...line, delivery: AUTO_LINE })),
  });
  const back = await me.shotJobs(shot.id);
  expect(back.lines[0]?.takes.map(({ expired: is }) => is)).toEqual([true, false]);
});

test('角色平常怎么念：没有另外设的句子照它的，设过的以那一句为准', async () => {
  const shot = await newSpoken('你怎么在这里！', '我来了。');
  const url = `/api/characters/${shot.lines[0]?.characterId}`;
  const { version } = (await me.send('GET', url)).json<Character>();
  const body = change(version, { delivery: { speed: 110, pitch: 2, volume: null } });
  expect((await me.send('PATCH', url, { body })).json().delivery).toMatchObject({ speed: 110 });
  const slow = { ...AUTO_LINE, speed: 80 };
  await me.saveShot(shot, {
    lines: shot.lines.map((line, index) => (index === 1 ? { ...line, delivery: slow } : line)),
  });
  await start();
  for (const job of (await me.speak(shot.id)).jobs) await wait(job, 'succeeded');
  const settings = cn.spoken.map(({ body: { text, voice_setting } }) => [
    text,
    voice_setting.speed,
    voice_setting.pitch,
  ]);
  expect(settings.toSorted()).toEqual([
    ['你怎么在这里！', 1.1, 2],
    ['我来了。', 0.8, 2],
  ]);
});

test.each([
  [1026, 'failed', '内容审核不通过', 0, 'released'],
  [2054, 'failed', '没有这个音色', 0, 'released'],
  [2049, 'failed', '选错了站点', 0, 'released'],
  // 声音已经做出来了，官方没有写收不收费。
  [1027, 'failed', '没有通过做好的声音', 1, 'settled'],
  [1000, 'unknown', '供应商出错了', 1, 'reserved'],
  [2064, 'unknown', '供应商出错了', 1, 'reserved'],
  [987_654, 'unknown', '供应商出错了', 1, 'reserved'],
] as const)(
  '供应商说不行（%i）：%s，不自动再交',
  async (code, status, reason, costCents, costState) => {
    cn.next('speech', () => minimaxError(code));
    const { jobs } = await me.speak((await newSpoken('我来了。')).id);
    await start();
    const ended = await wait(jobs[0], status);
    expect(ended.problem).toContain(reason);
    expect(costOf(ended)).toEqual({ costCents, costState });
    expect(cn.spoken).toHaveLength(1);
  },
);

test.each([
  ['服务器出错', { status: 502, body: 'secret-in-page' }, 'unknown'],
  ['回答是网页', { status: 200, body: 'secret-in-page', type: 'text/html' }, 'unknown'],
  ['转到别处', { status: 302, body: '', location: 'http://127.0.0.1:9/' }, 'unknown'],
  ['说做好了但没有声音', { status: 200, body: { base_resp: { status_code: 0 } } }, 'failed'],
  [
    '声音不是音频',
    { status: 200, body: { data: { audio: 'ffff' }, base_resp: { status_code: 0 } } },
    'download_failed',
  ],
] as const)('%s：钱可能花了，留着给人处理', async (_what, answer, status) => {
  cn.next('speech', () => ({ ...answer }));
  const { jobs } = await me.speak((await newSpoken('我来了。')).id);
  await start();
  const ended = await wait(jobs[0], status);
  expect(ended.costCents).toBe(1);
  expect(ended.problem).not.toMatch(/redirect|web_page/);
  expect(cn.spoken).toHaveLength(1);
});

test('限流：回到排队自动再试，只算一次钱', async () => {
  cn.next('speech', () => minimaxError(1002), 2);
  const { jobs } = await me.speak((await newSpoken('我来了。')).id);
  await start();
  const done = await wait(jobs[0], 'succeeded');
  expect(messages(done)).toContain('过一会儿自动再试');
  expect(costOf(done)).toEqual({ costCents: 1, costState: 'settled' });
  expect(cn.spoken).toHaveLength(3);
});

test('余额不足：排着队的一起结束，不一个一个去试，说明没有扣费', async () => {
  cn.next('speech', () => minimaxError(1008), 10);
  const shot = await newSpoken(...Array.from({ length: 8 }, (_, index) => `第 ${index} 句。`));
  await me.speak(shot.id);
  await start();
  await expect
    .poll(async () => (await me.shotJobs(shot.id)).jobs.map(({ status }) => status))
    .toEqual(Array(8).fill('failed'));
  const { jobs, spending } = await me.shotJobs(shot.id);
  for (const job of jobs) expect(job.problem).toContain('充值之后请重新生成');
  expect(spending.real).toEqual({ reservedCents: 0, settledCents: 0 });
  // 同时交出去的最多 4 个，其余的没有再问。
  expect(cn.spoken.length).toBeLessThanOrEqual(4);
});

test('正在等回答时被强行结束：不知道有没有做，不自动重交；确认没有提交之后能重新生成', async () => {
  const shot = await newSpoken('我来了。');
  const reached = hold();
  const { jobs } = await me.speak(shot.id);
  await start();
  await reached;
  await stop('kill');
  await start();
  const lost = await wait(jobs[0], 'unknown');
  expect(costOf(lost)).toEqual({ costCents: 1, costState: 'reserved' });
  expect(cn.spoken).toHaveLength(1);
  expect((await me.shotJobs(shot.id)).lines[0]?.pending).toBe(true);
  const response = await me.send('POST', `/api/jobs/${lost.id}/resolve`, {
    body: { action: 'not_submitted' },
  });
  expect(response.statusCode, response.body).toBe(200);
  const again = await me.speak(shot.id);
  await wait(again.jobs[0], 'succeeded');
});

test('停止时等到结果再退出，声音不丢', async () => {
  const shot = await newSpoken('我来了。');
  const reached = Promise.withResolvers<void>();
  cn.next('speech', ({ response, proceed }) => {
    reached.resolve();
    setTimeout(() => {
      const { status, body } = proceed();
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    }, 1500);
    return undefined;
  });
  const { jobs } = await me.speak(shot.id);
  await start();
  await reached.promise;
  await stop();
  await start();
  await wait(jobs[0], 'succeeded');
  expect(cn.spoken).toHaveLength(1);
});

test('每分钟的次数满了就先等，不去撞限流', async () => {
  const shot = await newSpoken('一。', '二。', '三。');
  await me.speak(shot.id);
  await start({ MINIMAX_REQUESTS_PER_MINUTE: '2' });
  const counts = async () => {
    const { jobs } = await me.shotJobs(shot.id);
    return ['succeeded', 'queued'].map(
      (status) => jobs.filter((job) => job.status === status).length,
    );
  };
  await expect.poll(counts, { timeout: 15_000 }).toEqual([2, 1]);
  const { rows } = await studio.pool.query(
    `select extract(epoch from next_attempt_at - now())::int as wait, problem
     from jobs where status = 'queued'`,
  );
  expect(rows[0].wait).toBeGreaterThan(30);
  expect(rows[0].problem).toBe('');
  expect(cn.spoken).toHaveLength(2);
});

test('一段里有人用模拟的音色：各找各的，花费分开记', async () => {
  const shot = await newSpoken('我来了。');
  const other = (await me.newReadyShot({ texts: ['你好。'] })).shot;
  await start();
  const real = await me.speak(shot.id);
  const simulated = await me.speak(other.id);
  await wait(real.jobs[0], 'succeeded');
  await wait(simulated.jobs[0], 'succeeded');
  expect(cn.spoken.map(({ body }) => body.text)).toEqual(['我来了。']);
  const spent = (jobs: ShotJobs) => [jobs.spending.real, jobs.spending.simulated];
  const nothing = { reservedCents: 0, settledCents: 0 };
  const one = { reservedCents: 0, settledCents: 1 };
  expect(spent(await me.shotJobs(shot.id))).toEqual([one, nothing]);
  expect(spent(await me.shotJobs(other.id))).toEqual([nothing, one]);
});

test('排队时换了站点：价格不一样，不交；重新报价之后用新的站点', async () => {
  // 100 个汉字加句号是 201 个字符：国内站 7.04 分，国际站 2.01 美分。
  const shot = await newSpoken(`${'等'.repeat(100)}。`);
  const { jobs } = await me.speak(shot.id);
  expect(jobs[0]?.estimatedCents).toBe(8);
  const changes = { region: 'intl', key: intl.key };
  const moved = await me.send('PATCH', `/api/providers/${provider.id}`, {
    body: change(provider.version, changes),
  });
  expect(moved.statusCode, moved.body).toBe(200);
  await start();
  const refused = await wait(jobs[0], 'failed');
  expect(refused.problem).toContain('换成了国际站');
  expect(costOf(refused)).toEqual({ costCents: 0, costState: 'released' });

  const again = await me.speak(shot.id);
  expect(again.jobs[0]?.estimatedCents).toBe(17);
  const done = await wait(again.jobs[0], 'succeeded');
  expect(costOf(done)).toEqual({ costCents: 17, costState: 'settled' });
  expect(done.consoleUrl).toContain('platform.minimax.io');
  expect([cn.spoken.length, intl.spoken.length]).toEqual([0, 1]);
});

test('试听：做一次全部作品共用，同时点两次只做一次', async () => {
  const { work } = await me.newReadyShot();
  const { work: other } = await me.newReadyShot();
  const find = (voices: Voice[]) => voices.find(({ id }) => id === VOICE)?.sample;
  const read = async () => find((await me.send('GET', '/api/voices')).json<Voice[]>());
  const before = await read();
  expect(before).toMatchObject({ result: null, pending: null });
  const ask = (workId: string, fingerprint = before?.fingerprint) =>
    me.send('POST', `/api/works/${workId}/voice-samples`, {
      body: { requestId: crypto.randomUUID(), voiceId: VOICE, fingerprint },
    });
  const both = await Promise.all([ask(work.id), ask(other.id)]);
  expect(both.map(({ statusCode }) => statusCode).toSorted()).toEqual([201, 409]);
  await start();
  await expect.poll(async () => (await read())?.result, { timeout: 15_000 }).not.toBeNull();
  const made = await read();
  expect(made).toMatchObject({ pending: null, fingerprint: null });
  const audio = await me.send('GET', `/api/media/${made?.result?.mediaId}`);
  expect(audio.headers['content-type']).toBe('audio/wav');
  expect((await ask(other.id)).json().message).toContain('已经有试听了');
  expect(cn.spoken).toHaveLength(1);

  // 花的是点的那部作品的预算，写在它的生成记录里。
  const { rows } = await studio.pool.query(
    `select cost_cents, cost_state, simulated from jobs where kind = 'voice_sample'`,
  );
  expect(rows).toEqual([{ cost_cents: made?.cents, cost_state: 'settled', simulated: false }]);
});
