import type { Ears, HeardWord } from '@green-fruit/media';
import {
  type BatchProgress,
  type EpisodeTimeline,
  englishSourceOf,
  type FinalView,
  type ReferenceVoices,
  type Shot,
  type SoundOptions,
  type SoundQuote,
  type TimelinePicture,
} from '@green-fruit/shared';
import { beforeEach, expect, test } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { FULL_H3 } from '../../../test/support/vllm-omni.ts';
import { change } from '../../api/test/support.ts';
import { createVoiceChecks } from '../src/voices.ts';
import { selfHostedForEachTest } from './self-hosted-support.ts';

const { context, start, stop, choose, wait } = selfHostedForEachTest({
  serves: 'h3',
  protocol: 'self_hosted_h3',
  model: 'self-hosted-h3',
});
const FIRST = '末班车还有七分钟。';
const SECOND = '你怎么现在才来？';
let speakers: { first: string; second: string };

/** 一个镜头里两个人各说一句：第一句在画面里，第二句是画外音。 */
beforeEach(async () => {
  const { me, omni } = context;
  omni.state.models = [FULL_H3];
  const { shot, work, character } = await me.newReadyShot({ texts: [FIRST] });
  const other = await me.newCharacter(work.id, '陈屿');
  const [line] = shot.lines;
  if (!line) throw new Error('没有台词');
  context.shot = await me.saveShot(shot, {
    durationMs: 9000,
    lines: [
      line,
      { ...line, id: crypto.randomUUID(), characterId: other.id, text: SECOND, offscreen: true },
    ],
  });
  speakers = { first: character.id, second: other.id };
  await choose(context.shot);
});

/** 给两句都上传录音，用原版 H3 拍一条。 */
async function film() {
  const { me, shot } = context;
  for (const { lineId, fingerprint } of (await me.shotJobs(shot.id)).lines) {
    const query = new URLSearchParams({ requestId: crypto.randomUUID(), fingerprint });
    const response = await me.send('POST', `/api/lines/${lineId}/recordings?${query}`, {
      body: await makeRecording({ seconds: 3.7 }),
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(response.statusCode, response.body).toBe(204);
  }
  await start();
  const video = await wait(await me.submitVideo(await me.readShot(shot.id)), 'succeeded');
  // 等它的声音也听过：台词几时说这时才定下来，不然报价之后又变。
  await expect
    .poll(
      async () => {
        const text = 'select from heard_voices where job_id = $1';
        return (await context.studio.pool.query(text, [video.id])).rowCount;
      },
      { timeout: 20_000 },
    )
    .toBe(1);
  return video;
}
const voiceUrl = (characterId: string) => `/api/characters/${characterId}/reference-voice`;
const readVoice = async (characterId: string) =>
  (await context.me.send('GET', voiceUrl(characterId))).json<ReferenceVoices>();
/** 用这个角色配好的那一句做标准音，听过定稿。 */
async function giveVoice(characterId: string) {
  const { takes } = await readVoice(characterId);
  const source = { kind: 'takes', jobIds: [takes[0]?.jobId] };
  const made = await context.me.post<ReferenceVoices>(`${voiceUrl(characterId)}s`, {
    ...{ requestId: crypto.randomUUID(), source },
  });
  return context.me.post<ReferenceVoices>(
    `${voiceUrl(characterId)}s/${made.draft?.id}/approve`,
    {},
  );
}
const optionsOf = (options: Partial<SoundOptions> = {}) => ({
  scope: { kind: 'segments' as const, ids: [context.shot.segment.id] },
  ...{ fields: false, beds: false, voices: true, ...options },
});
const quote = (options: Partial<SoundOptions> = {}) =>
  context.me.post<SoundQuote>('/api/sounds/quote', optionsOf(options));
async function submit(options: Partial<SoundOptions> = {}) {
  const { fingerprint } = await quote(options);
  return context.me.post<BatchProgress>('/api/sounds', {
    ...{ ...optionsOf(options), requestId: crypto.randomUUID(), fingerprint },
  });
}
const readItem = async () => (await quote()).items[0];
const becomes = (state: string) =>
  expect.poll(async () => (await readItem())?.state, { timeout: 40_000 }).toBe(state);
const readTimeline = async () =>
  (
    await context.me.send('GET', `/api/episodes/${context.shot.episode.id}/timeline`)
  ).json<EpisodeTimeline>();
const pictureOf = ({ shots }: EpisodeTimeline) =>
  shots[0]?.picture as Extract<TimelinePicture, { kind: 'video' }>;
async function saveFinal(changes: object) {
  const url = `/api/episodes/${context.shot.episode.id}`;
  const { cut } = (await context.me.send('GET', `${url}/final`)).json<FinalView>();
  const response = await context.me.send('PATCH', `${url}/final-cut`, {
    body: change(cut.version, changes),
  });
  expect(response.statusCode, response.body).toBe(200);
}
const voiceRequests = () =>
  [...context.omni.jobs.values()].flatMap(({ request }) => (request.voice ? [request] : []));

/** 每个字隔 0.2 秒，从 atMs 开始说。 */
const words = (text: string, atMs: number): HeardWord[] =>
  [...text.replace(/[，。？！]/g, '')].map((char, index) => ({
    ...{ text: char, atMs: atMs + index * 200 },
  }));
/** 用假的听写核对一遍：说的正是台词，也像本人。 */
async function check(ears: Ears) {
  const { db, media } = context.studio;
  const checks = createVoiceChecks({
    ...{ db, media, signal: new AbortController().signal, openEars: () => ears },
  });
  for (let round = 0; round < 6; round += 1) {
    checks.next();
    await checks.finished();
  }
}
const good: Ears = async () => ({
  words: [...words(FIRST, 600), ...words(SECOND, 4600)],
  alike: 0.78,
});
/** 漏了字，又不像。 */
const bad: Ears = async (request) => ({
  ...(await good(request)),
  words: [...words('末班车还有', 600), ...words(SECOND, 4600)],
  alike: 0.4,
});
/** 主人听过现在这一条，说就用它。 */
async function keep() {
  const { jobId, revoiced } = pictureOf(await readTimeline());
  const soundId = revoiced?.soundId ?? '';
  await saveFinal({ voices: [{ jobId, use: 'revoiced', soundId, lines: [] }] });
  return soundId;
}
/** 现在用着的就是这一条，没有在另外做。 */
async function expectUsed(soundId: string) {
  expect(await readItem()).toMatchObject({ state: 'done', included: false, mediaId: soundId });
  const { shots } = await readTimeline();
  expect(shots[0]).toMatchObject({ voice: 'revoiced', picture: { soundId } });
}

test('先要有定稿的标准音：用配音接成，太短的说清；听过定稿才算，再做一段的先不用', async () => {
  await film();
  const { me } = context;
  expect(await readItem()).toMatchObject({
    ...{ kind: 'voice', state: 'blocked', included: false },
    problem: expect.stringContaining('镜头 1 第 1 句说话的人还没有定稿的标准音'),
    place: { kind: 'voice', id: context.shot.work.id },
  });
  const before = await readVoice(speakers.first);
  expect(before).toMatchObject({ approved: null, draft: null, sample: null });
  expect(before.sampleProblem).toContain('模拟的提示音');
  expect(before.takes).toMatchObject([{ text: FIRST, shotNumber: 1 }]);
  const url = `${voiceUrl(speakers.first)}s`;
  const [take] = before.takes;
  const requestId = crypto.randomUUID();
  const body = { requestId, source: { kind: 'takes', jobIds: [take?.jobId] } };
  const made = await me.post<ReferenceVoices>(url, body);
  expect(made).toMatchObject({ approved: null, draft: { source: 'takes' } });
  expect(made.draft?.durationMs).toBeGreaterThan(4000);
  // 重复的请求不会再做一段。
  expect((await me.post<ReferenceVoices>(url, body)).draft?.id).toBe(made.draft?.id);
  // 还没有定稿的不能用。
  expect((await readItem())?.problem).toContain('镜头 1 第 1 句说话的人还没有定稿');
  const approve = (id?: string) => me.send('POST', `${url}/${id}/approve`, { body: {} });
  expect((await approve(made.draft?.id)).json()).toMatchObject({
    ...{ draft: null, approved: { id: made.draft?.id } },
  });
  // 别人的那一句不能用。
  const theirs = await me.send('POST', url, {
    body: {
      requestId: crypto.randomUUID(),
      source: { kind: 'takes', jobIds: [(await readVoice(speakers.second)).takes[0]?.jobId] },
    },
  });
  expect([theirs.statusCode, theirs.json().message]).toEqual([
    409,
    expect.stringContaining('不是这个角色的'),
  ]);
  const long = await me.send('POST', url, {
    body: {
      requestId: crypto.randomUUID(),
      source: { kind: 'takes', jobIds: [take?.jobId, take?.jobId, take?.jobId] },
    },
  });
  expect(long.json().message).toContain('标准音要 4 秒到 10 秒');
  expect((await readItem())?.problem).toContain('镜头 1 第 2 句');
  // 归档的作品里不能再做，也不能定稿。
  const workIds = [context.shot.work.id];
  const next = await me.post<ReferenceVoices>(url, { ...body, requestId: crypto.randomUUID() });
  await me.post('/api/works/archive', { workIds });
  for (const refused of [
    await me.send('POST', url, { body: { ...body, requestId: crypto.randomUUID() } }),
    await approve(next.draft?.id),
  ]) {
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'work_archived']);
  }
  await me.post('/api/works/restore', { workIds });
  expect((await approve(next.draft?.id)).statusCode).toBe(200);
});

// 前后做五回，GitHub 上忙的时候要一分钟。
test('一个人一条，照各自的标准音说；接成一条，核对过才自动放进成片；换得回去，标准音换了标成过期', {
  timeout: 180_000,
}, async () => {
  const video = await film();
  await giveVoice(speakers.first);
  await giveVoice(speakers.second);
  expect(await readItem()).toMatchObject({ state: 'none', included: true });
  expect(await submit()).toMatchObject({ jobs: 2, free: true, costCents: 0 });
  await becomes('unchecked');

  const requests = voiceRequests();
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request).toMatchObject({ steps: '30', flowShift: '12', sourceAudio: null });
    expect(request.extra).toEqual({ task: 'ref2va', audio_flow_shift: 3 });
    expect(request.redo?.videoMask).toBe(0);
    // 传过去的画面压小过，声音还在。
    expect(request.redo?.video.length).toBeGreaterThan(1000);
    expect(request.references).toHaveLength(1);
    // 台词以外没有中文，不然会被念出来。
    expect(request.prompt.replace(/<d>.*?<\/d>/g, '')).not.toMatch(/\p{Script=Han}/u);
    expect(request.prompt).toContain(`<d>[Chinese] ${FIRST}</d>`);
    expect(request.prompt).toContain(`<d>[Chinese] ${SECOND}</d>`);
    expect(request.prompt.match(/using the voice timbre of <Audio 1>, <d>/g)).toHaveLength(1);
    expect(request.prompt).toContain('No music');
  }
  const own = (text: string) =>
    requests.filter(({ prompt }) =>
      prompt.includes(`using the voice timbre of <Audio 1>, <d>[Chinese] ${text}`),
    );
  expect([own(FIRST), own(SECOND)].map(({ length }) => length)).toEqual([1, 1]);

  // 这台机器上没有听写的模型：写明没有核对，不放进成片，主人听过能自己选。
  const unchecked = pictureOf(await readTimeline());
  expect(unchecked).toMatchObject({ jobId: video.id, revoiced: { verdict: 'unchecked' } });
  expect((await readTimeline()).shots[0]?.voice).not.toBe('revoiced');
  const soundId = unchecked.revoiced?.soundId;
  await saveFinal({ voices: [{ jobId: video.id, use: 'revoiced', soundId, lines: [] }] });
  const chosen = await readTimeline();
  expect(chosen.shots[0]).toMatchObject({ voice: 'revoiced', picture: { soundId } });
  // 听过、留下的不再自动重做，也不用再补现场声。
  expect(await readItem()).toMatchObject({ state: 'done', included: false, mediaId: soundId });
  const field = async () => (await quote({ fields: true, voices: false })).items[0]?.state;
  expect(await field()).toBe('covered');
  await saveFinal({ voices: [{ jobId: video.id, use: 'files', lines: [] }] });
  expect(await field()).toBe('blocked');
  await saveFinal({ voices: [] });
  expect((await readItem())?.state).toBe('unchecked');

  // 有了模型就补着核对。漏了字、又不像的标出来，不放。
  await stop();
  await check(bad);
  // 自动换个种子再做一次，每人一条。
  expect((await readItem())?.state).toBe('busy');
  await start();
  await becomes('unchecked');
  await stop();
  const seeds = voiceRequests().map(({ seed }) => seed);
  expect([seeds.length, new Set(seeds).size]).toEqual([4, 4]);
  await check(bad);
  // 还是不行，就不再自动做，等主人听。
  expect(await readItem()).toMatchObject({
    ...{ state: 'doubtful', included: true },
    problem: expect.stringContaining('不像标准音，相似度 0.40'),
  });
  expect(pictureOf(await readTimeline()).revoiced).toMatchObject({
    verdict: 'bad',
    problems: expect.arrayContaining([expect.stringContaining('镜头 1 第 1 句像是漏了字')]),
    details: expect.arrayContaining([expect.stringContaining('七分钟')]),
  });
  expect((await readTimeline()).shots[0]?.voice).not.toBe('revoiced');

  // 再说一遍，这次都对：自动放，字幕照实际说的时间，不叠现场声。
  await start();
  await submit();
  await becomes('unchecked');
  await stop();
  await check(good);
  expect(await readItem()).toMatchObject({ state: 'done', included: false, problem: '' });
  const [shot] = (await readTimeline()).shots;
  expect(shot).toMatchObject({ voice: 'revoiced', picture: { revoiced: { verdict: 'ok' } } });
  expect(shot?.lines[1]?.startMs).toBeGreaterThan(4000);
  expect(pictureOf(await readTimeline()).soundId).not.toBe(soundId);
  // 原来的都还在，随时换得回去。
  await saveFinal({ voices: [{ jobId: video.id, use: 'files', lines: [] }] });
  expect((await readTimeline()).shots[0]?.voice).not.toBe('revoiced');
  // 主人选了放录音，列表和 agent 都不能还说“用着”。
  expect(await readItem()).toMatchObject({ state: 'replaced', included: false, mediaId: null });
  await saveFinal({ voices: [] });
  const usedId = pictureOf(await readTimeline()).revoiced?.soundId;

  // 重做的更差，好的照样用着。
  await start();
  await submit({ remake: true });
  await expect.poll(async () => (await readItem())?.state, { timeout: 40_000 }).toBe('fallback');
  await stop();
  await check(bad);
  expect((await readItem())?.state).toBe('fallback');
  expect(pictureOf(await readTimeline())).toMatchObject({ soundId: usedId });

  // 已经有现场声，不用再补一条。
  expect((await quote({ fields: true, voices: false })).items).toMatchObject([
    { kind: 'field', state: 'covered', included: false },
  ]);
  await giveVoice(speakers.first);
  expect((await readItem())?.state).toBe('stale');
  const old = await readTimeline();
  expect(old.shots[0]).toMatchObject({ voice: 'revoiced', picture: { revoiced: { isOld: true } } });
});

test('语气用英文写在镜头里，不会让拍好的视频过期；写了中文的不让做；台词改过的要先重新拍', async () => {
  await film();
  await giveVoice(speakers.first);
  await giveVoice(speakers.second);
  const { me } = context;
  const write = async (tone: string) => {
    const latest = await me.readShot(context.shot.id);
    const source = englishSourceOf(latest, {
      ...{ time: latest.scene.time, blocking: latest.segment.blocking },
    });
    const tones = [{ lineId: latest.lines[0]?.id ?? '', tone }];
    return me.saveShot(latest, { english: { text: '', sound: '', tones, source } });
  };
  await write('着急');
  expect((await readItem())?.problem).toContain('会被念出来');
  await write('urgent, half whispering');
  expect((await me.shotJobs(context.shot.id)).candidates[0]).toMatchObject({ expired: false });
  await submit();
  await becomes('unchecked');
  expect(voiceRequests()[0]?.prompt).toContain('says (urgent, half whispering)');
  await write('calm');
  await stop();
  await check(good);
  expect((await readItem())?.state).toBe('stale');

  const latest: Shot = await me.readShot(context.shot.id);
  await me.saveShot(latest, {
    lines: latest.lines.map((line, at) => (at === 0 ? { ...line, text: '还有八分钟。' } : line)),
  });
  expect(await readItem()).toMatchObject({
    ...{ state: 'blocked', problem: expect.stringContaining('台词在拍好之后改过') },
  });
  expect((await readTimeline()).shots[0]?.voice).not.toBe('revoiced');
});

test('一个人的没有做成，另一个的留着，再点只补他的；agent 只能提，主人批准才做', async () => {
  await film();
  await giveVoice(speakers.first);
  await giveVoice(speakers.second);
  context.omni.next('create', () => ({ status: 400, body: { detail: 'secret-in-message' } }));
  await submit();
  await becomes('failed');
  const agent = await connectAgent(context.studio);
  const input = {
    ...{ scope: { kind: 'episode', id: context.shot.episode.id }, sound: 'revoice' },
  };
  const seen = await agent.use('quote', input);
  expect(seen.text).toContain('能把 1 段的台词照角色的标准音重说');
  expect(seen.text).not.toContain('七分钟');
  const sent = await agent.use('generate', { ...input, owner_words: '重说一遍' });
  expect(sent.text).toContain('等主人批准');
  const url = `/api/approvals/${sent.data.approvalId}`;
  const approval = (await context.me.send('GET', url)).json();
  expect(approval).toMatchObject({ free: true, cents: 0, changes: [] });
  await context.me.post(`${url}/approve`, { fingerprint: approval.fingerprint });
  await becomes('unchecked');
  expect(voiceRequests()).toHaveLength(2);

  // 主人听过说对，agent 替他换上；也换得回去。
  const again = await agent.use('quote', input);
  expect(again.text).toContain('有 1 段说好了还没有用');
  const episodeId = context.shot.episode.id;
  const change = async (voice: string) => {
    const { data } = await agent.use('read_final', { episodeId });
    const [{ shotId, jobId }] = data.shots;
    const shots = [{ shotId, jobId, voice }];
    await agent.use('edit_final', {
      ...{ episodeId, version: data.version, shots },
      owner_words: '听过了，就用它',
    });
    return (await agent.use('read_final', { episodeId })).data.shots[0];
  };
  // 没有核对的，要主人听过说对。
  const { data: now } = await agent.use('read_final', { episodeId });
  const refused = await agent.tryUse('edit_final', {
    ...{ episodeId, version: now.version },
    shots: [{ shotId: now.shots[0].shotId, jobId: now.shots[0].jobId, voice: 'revoiced' }],
  });
  expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining('owner_words')]);
  expect(await change('revoiced')).toMatchObject({
    ...{ voice: 'revoiced', plays: 'revoiced', revoiced: '没有核对，要主人听' },
  });
  expect((await readTimeline()).shots[0]?.voice).toBe('revoiced');
  expect((await change('files')).plays).not.toBe('revoiced');
  const settings = await agent.use('read_settings', { characterId: speakers.first });
  expect(settings.data.standardVoice).toBe('标准音定稿了');
  await agent.leave();
  // 照他的声音重说过的角色不能删。
  const gone = await context.me.send('DELETE', `/api/characters/${speakers.second}`);
  expect(gone.statusCode).toBe(409);
});

test('主人听过、选定的，自动重做的合格了也不换掉它；他自己再点重做的，合格了才换', async () => {
  await film();
  await giveVoice(speakers.first);
  await giveVoice(speakers.second);
  await submit();
  await becomes('unchecked');
  await stop();
  await check(bad);
  // 正在自动重做的时候，主人听了现在这条，觉得对。
  expect((await readItem())?.state).toBe('busy');
  const kept = await keep();
  await start();
  await becomes('done');
  await stop();
  await check(good);
  expect(voiceRequests()).toHaveLength(4);
  await expectUsed(kept);
  // 不选了，才用自动重做的那条。
  await saveFinal({ voices: [] });
  expect((await readItem())?.mediaId).not.toBe(kept);
  await saveFinal({
    voices: [
      { jobId: pictureOf(await readTimeline()).jobId, use: 'revoiced', soundId: kept, lines: [] },
    ],
  });
  await expectUsed(kept);

  await start();
  await submit({ remake: true });
  await becomes('fallback');
  await stop();
  await check(good);
  const { mediaId } = (await readItem()) ?? {};
  expect(mediaId).not.toBe(kept);
  await expectUsed(mediaId ?? '');
});

test('没有模型时选定的，后来补着核对没有过，不自动重做；以前那条核对合格了，也不换掉它', async () => {
  await film();
  await giveVoice(speakers.first);
  await giveVoice(speakers.second);
  await submit();
  await becomes('unchecked');
  await submit({ remake: true });
  await becomes('unchecked');
  await stop();
  const kept = await keep();
  // 新做好的先核对：选定的两条不好，以前的两条都好。
  let asked = 0;
  await check((request) => {
    asked += 1;
    return (asked <= 2 ? bad : good)(request);
  });
  expect([asked, voiceRequests().length]).toEqual([4, 4]);
  await expectUsed(kept);
});

test('轻得像耳语的，字对、音色也像也不放；台词已经改过的，不再自动重做', async () => {
  await film();
  await giveVoice(speakers.first);
  await giveVoice(speakers.second);
  context.omni.state.replaceSound = await makeRecording({
    ...{ seconds: 10, options: ['-af', 'volume=-25dB'] },
  });
  await submit();
  await becomes('unchecked');
  await stop();
  const { me } = context;
  const { lines } = await me.readShot(context.shot.id);
  await me.saveShot(await me.readShot(context.shot.id), {
    lines: lines.map((line, at) => (at === 0 ? { ...line, text: '还有八分钟。' } : line)),
  });
  await check(good);
  await me.saveShot(await me.readShot(context.shot.id), { lines });
  expect(await readItem()).toMatchObject({
    ...{ state: 'doubtful', problem: expect.stringContaining('声音太轻，像耳语') },
  });
  expect((await readTimeline()).shots[0]?.voice).not.toBe('revoiced');
});
