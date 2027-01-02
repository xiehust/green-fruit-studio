import type { AgentOverview, EpisodeExports, FinalView, Music, Shot } from '@green-fruit/shared';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker, type Worker } from '../../../test/support/worker.ts';
import { settingsClient } from './support.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
let studio: Studio;
let worker: Worker | undefined;
let me: ReturnType<typeof settingsClient>;
let agent: AgentClient;
beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
  agent = await connectAgent(studio);
});
beforeEach(async () => {
  worker ??= await startWorker(studio, { stepMs: 20 });
});
afterAll(async () => {
  await agent.leave();
  await worker?.stop();
  await studio.stop();
});

const WORDS = { owner_words: '就这样，可以导出' };
const SLOW = { timeout: 60_000 };
const view = async (episodeId: string): Promise<FinalView> =>
  (await me.send('GET', `/api/episodes/${episodeId}/final`)).json();
const exportsOf = async (episodeId: string): Promise<EpisodeExports> =>
  (await me.send('GET', `/api/episodes/${episodeId}/exports`)).json();
const last = async (workId: string) => {
  const response = await me.send('GET', `/api/agent?workId=${workId}`);
  const [activity] = response.json<AgentOverview>().activities;
  if (!activity) throw new Error('没有记录');
  return activity;
};
const undo = (id: string) => me.send('POST', `/api/agent/activities/${id}/undo`, { body: {} });
async function uploadMusic(workId: string): Promise<Music> {
  const query = new URLSearchParams({ requestId: crypto.randomUUID(), name: '雨夜' });
  const response = await me.send('POST', `/api/works/${workId}/musics?${query}`, {
    body: await makeRecording({ seconds: 3 }),
    headers: { 'content-type': 'application/octet-stream' },
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json();
}

/** 一集一个镜头，配音和视频都做好，还没有选用。 */
async function film() {
  const { episode, shot } = await me.newReadyShot({ texts: ['末班车，还有七分钟。'] });
  await me.speak(shot.id);
  const jobsOf = () => me.shotJobs(shot.id);
  await expect.poll(async () => (await jobsOf()).lines[0]?.take ?? null, SLOW).not.toBeNull();
  await me.submitVideo(await me.readShot(shot.id));
  await expect.poll(async () => (await jobsOf()).candidates.length, SLOW).toBe(1);
  return { episode, shot };
}
async function select(shot: Shot) {
  const { candidates } = await me.shotJobs(shot.id);
  const body = { jobId: candidates[0]?.jobId, replaces: null };
  await me.send('POST', `/api/segments/${shot.segment.id}/selection`, { body });
}

test('读：还差什么、能裁多少；改：裁切、字幕、音乐，一步一步能改回去；主人之后改过的不动', async () => {
  const { episode, shot } = await film();
  const seen = await agent.use('read_final', { episodeId: episode.id });
  expect(seen.text).toContain('要告诉主人：1 个镜头还没有选用');
  const [one] = seen.data.shots;
  expect(one).toMatchObject({ number: shot.number, start: 0, length: 5, head: 0, tail: 0 });
  expect(one.headMax).toBeLessThan(1);
  expect(one.tailMax).toBeGreaterThan(1);
  expect(seen.data).toMatchObject({ version: 1, seconds: 5, labeled: true, music: null });
  // 台词和音乐的名字只放在数据里。
  const music = await uploadMusic(shot.work.id);

  const trim = { shotId: shot.id, jobId: one.jobId };
  const edit = { episodeId: episode.id, version: 1 };
  const tooMuch = await agent.tryUse('edit_final', { ...edit, shots: [{ ...trim, head: 4 }] });
  expect([tooMuch.isError, tooMuch.text]).toEqual([
    true,
    expect.stringContaining(`开头最多 ${one.headMax} 秒`),
  ]);
  const other = { ...trim, jobId: crypto.randomUUID() };
  const stale = await agent.tryUse('edit_final', { ...edit, shots: [{ ...other, tail: 1 }] });
  expect(stale.text).toContain('重新读一遍最新的');
  expect((await view(episode.id)).cut.version).toBe(1);

  await agent.use('edit_final', { ...edit, shots: [{ ...trim, tail: 1 }] });
  expect((await view(episode.id)).cut).toMatchObject({
    version: 2,
    shots: [{ shotId: shot.id, headMs: 0, tailMs: 1000, ownSound: null }],
  });
  const first = await last(shot.work.id);
  expect(first).toMatchObject({
    ...{ summary: '改了成片的裁切', undo: 'yes' },
    target: { page: 'final', episodeId: episode.id },
    changes: [{ label: '裁切', before: '没有', after: expect.stringContaining('结尾 1 秒') }],
  });
  await agent.use('edit_final', {
    ...{ episodeId: episode.id, version: 2, fadesIn: true },
    captions: { size: 'large' },
    music: { musicId: music.id, fromSeconds: 1.5, volume: 30 },
  });
  expect((await view(episode.id)).cut).toMatchObject({
    captions: { shown: true, size: 'large', place: 'low' },
    music: { musicId: music.id, fromMs: 1500, volume: 30, ducks: true, fadesOut: true },
    fadesIn: true,
    shots: [{ tailMs: 1000 }],
  });
  const after = await agent.use('read_final', { episodeId: episode.id });
  expect(after.data).toMatchObject({ version: 3, seconds: 4, musics: [{ name: '雨夜' }] });
  expect(after.text).not.toContain('雨夜');
  const second = await last(shot.work.id);
  expect(second.summary).toBe('改了成片的字幕、音乐、开头渐入');

  // 要从后往前改回去；全部改回去就和没有配过一样。
  expect((await undo(first.id)).statusCode).toBe(409);
  expect((await undo(second.id)).statusCode).toBe(200);
  expect((await undo(first.id)).statusCode).toBe(200);
  const back = await view(episode.id);
  expect(back.cut).toMatchObject({ music: null, fadesIn: false, shots: [], saveId: episode.id });

  // 主人之后改过的，不硬改回去。
  await agent.use('edit_final', {
    ...{ episodeId: episode.id, version: back.cut.version, captions: { shown: false } },
  });
  const third = await last(shot.work.id);
  const { version } = (await view(episode.id)).cut;
  const body = { version, saveId: crypto.randomUUID(), fadesOut: true };
  await me.send('PATCH', `/api/episodes/${episode.id}/final-cut`, { body });
  const refused = await undo(third.id);
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    '成片的设置之后又改过了，没有改回去',
  ]);
  expect((await view(episode.id)).cut).toMatchObject({ fadesOut: true });
});

test('台词的声音：主人听过说对，agent 换成只放视频自己的，能调每一句的时间；不合适的写明为什么；能改回去', async () => {
  const { episode, shot } = await film();
  const [candidate] = (await me.shotJobs(shot.id)).candidates;
  const [line] = shot.lines;
  if (!candidate || !line) throw new Error('没有做好');
  const base = { shotId: shot.id, jobId: candidate.jobId };
  const edit = async (fields: object) =>
    agent.tryUse('edit_final', {
      ...{ episodeId: episode.id, version: (await view(episode.id)).cut.version },
      shots: [{ ...base, ...fields }],
    });
  expect((await edit({ voice: 'video' })).text).toContain('没有自己的声音');
  // 模拟的视频没有自己的声音，也不会比，照后台记下的样子写。
  const place = { startMs: 900, endMs: 3400, recordedMs: 2500, distance: 0.8, stuckMs: 0 };
  const heard = { mediaId: null, startMs: 0, endMs: 0, alike: 0.3, missedMs: 900 };
  await studio.db
    .insertInto('heard_voices')
    .values({
      ...{ job_id: candidate.jobId, work_id: shot.work.id, version: 3 },
      ...{ sound_id: candidate.result.mediaId, extra_ms: 0, problem: '' },
      lines: JSON.stringify([{ ...heard, lineId: line.id, respoken: { ...place, isApart: true } }]),
    })
    .execute();
  const read = async () => (await agent.use('read_final', { episodeId: episode.id })).data.shots[0];
  expect(await read()).toMatchObject({ voice: 'auto', plays: 'files' });

  expect((await edit({ voice: 'video' })).isError).toBe(false);
  expect(await read()).toMatchObject({
    ...{ voice: 'video', plays: 'video', headMax: 0.9 },
    lines: [{ lineId: line.id, start: 0.9, end: 3.4 }],
  });
  const done = await last(shot.work.id);
  expect(done).toMatchObject({
    ...{ summary: '改了成片的台词的声音', undo: 'yes' },
    changes: [{ before: '自动', after: expect.stringContaining('0.9–3.4 秒') }],
  });
  // 只调时间，不用再说一遍 voice。
  await edit({ lines: [{ lineId: line.id, start: 1.05, end: 3.62 }] });
  expect((await view(episode.id)).cut.voices[0]?.lines).toMatchObject([
    { startMs: 1050, endMs: 3620 },
  ]);
  const tuned = await last(shot.work.id);
  for (const [fields, why] of [
    [{ lines: [{ lineId: line.id, start: 3, end: 2 }] }, '先开口再说完'],
    [{ lines: [{ lineId: line.id, start: 3, end: 60 }] }, '不超过视频的'],
    [{ lines: [{ lineId: crypto.randomUUID(), start: 1, end: 2 }] }, '没有这句台词'],
    [{ voice: 'files', lines: [{ lineId: line.id, start: 1, end: 2 }] }, 'voice 要是 video'],
    [{ ownSound: true }, '本来就在放自己的声音'],
  ] as const) {
    const refused = await edit(fields);
    expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining(why)]);
  }
  expect((await undo(tuned.id)).statusCode).toBe(200);
  expect((await undo(done.id)).statusCode).toBe(200);
  expect((await view(episode.id)).cut.voices).toEqual([]);
  // 台词是作品里的内容，不写进说明。
  expect((await edit({ voice: 'files' })).text).not.toContain(line.text);
  expect(await read()).toMatchObject({ voice: 'files', plays: 'files' });
});

test('放主人电脑上的音乐：要他说过；和他自己上传的一样；同一个文件不重复存；没做成时什么都不留', async () => {
  const { episode, work } = await me.newReadyShot({ texts: ['走吧。'] });
  const file = { name: '雨夜.flac', content: await makeRecording({ format: 'flac', seconds: 3 }) };
  const put = async (music: object, { words = '用这段，可以放', given = file, more = {} } = {}) =>
    agent.tryUse(
      'edit_final',
      {
        ...{ episodeId: episode.id, version: (await view(episode.id)).cut.version },
        ...{ owner_words: words, music: { file: given.name, ...music }, ...more },
      },
      crypto.randomUUID(),
      given,
    );
  const refuse = async (said: ReturnType<typeof put>, why: string) => {
    const { isError, text } = await said;
    expect([isError, text]).toEqual([true, expect.stringContaining(why)]);
    expect((await view(episode.id)).musics).toEqual([]);
    expect((await view(episode.id)).cut.version).toBe(1);
  };
  await refuse(put({}, { words: '' }), '先问他');
  await refuse(put({}, { words: '……' }), '先问他');
  await refuse(put({ musicId: crypto.randomUUID() }), '只能填一个');
  await refuse(put({}, { more: { version: 7 } }), '重新读一遍最新的');
  // 不是声音的、太短的，和网页上传时一样不收；存进去之后才发现不行的，也退回去。
  const bad = { name: 'a.mp3', content: Buffer.from('ID3 不是音乐') };
  await refuse(put({}, { given: bad }), '不是能识别的音乐。请上传 WAV、MP3、M4A 或 FLAC');
  const short = { name: 'a.wav', content: await makeRecording({ seconds: 0.4 }) };
  await refuse(put({}, { given: short }), '音乐太短');
  await refuse(put({ fromSeconds: 30 }), '这段音乐只有 3 秒');
  // 旧的插件不会读文件。
  const plain = {
    episodeId: episode.id,
    version: 1,
    owner_words: '可以',
    music: { file: '/a.mp3' },
  };
  await refuse(agent.tryUse('edit_final', plain), '没有收到音乐文件');

  const done = await put({ volume: 25 });
  expect([done.isError, done.text]).toEqual([false, expect.stringContaining('从哪里来')]);
  const [music, ...others] = (await view(episode.id)).musics;
  expect([music, others]).toMatchObject([{ name: '雨夜', durationMs: 3000 }, []]);
  expect((await view(episode.id)).cut.music).toEqual({
    ...{ musicId: music?.id, fromMs: 0, volume: 25, ducks: true, fadesOut: true },
  });
  const step = await last(work.id);
  expect(step).toMatchObject({
    ...{ summary: '改了成片的音乐，放进了你电脑上的“雨夜”', undo: 'yes', quote: '用这段，可以放' },
  });
  const sound = await me.send('GET', `/api/media/${music?.mediaId}`);
  expect([sound.statusCode, sound.headers['content-type']]).toEqual([200, 'audio/wav']);

  // 换个名字再交一次，还是那一段。换到别的集也是。
  const renamed = await put({ volume: 60, ducks: false }, { given: { ...file, name: 'b.flac' } });
  expect(renamed.isError).toBe(false);
  expect((await view(episode.id)).musics).toEqual([music]);
  expect((await view(episode.id)).cut.music).toMatchObject({ musicId: music?.id, ducks: false });
  const latest = await last(work.id);
  expect((await undo(latest.id)).statusCode).toBe(200);
  expect((await undo(step.id)).statusCode).toBe(200);
  expect((await view(episode.id)).cut.music).toBeNull();
  // 和主人自己上传的一样能删，删了之后还能再放。
  expect((await me.send('DELETE', `/api/musics/${music?.id}`)).statusCode).toBe(204);
  expect((await put({})).isError).toBe(false);
  expect((await view(episode.id)).musics).toHaveLength(1);
});

test('标识只能打开；没有音乐、版本对不上、没有要改的，都写明怎么办', async () => {
  const { episode } = await film();
  const edit = (fields: object, version = 1) =>
    agent.tryUse('edit_final', { episodeId: episode.id, version, ...fields });
  expect((await edit({ labeled: false })).isError).toBe(true);
  expect((await edit({ music: { volume: 20 } })).text).toContain('请主人在成片页上传一段');
  expect((await edit({ fadesIn: false })).text).toContain('没有要改的');
  const body = { version: 1, saveId: crypto.randomUUID(), labeled: false };
  await me.send('PATCH', `/api/episodes/${episode.id}/final-cut`, { body });
  expect((await edit({ fadesIn: true })).text).toContain('重新读一遍最新的');
  const seen = await agent.use('read_final', { episodeId: episode.id });
  expect(seen.text).toContain('主人关掉了“AI 生成”的标识');
  expect((await edit({ labeled: true }, 2)).isError).toBe(false);
  expect((await view(episode.id)).cut.labeled).toBe(true);
});

test('导出：要主人的原话；还差什么要先说；做好了读得到；一样的不再做；停下之后不能导出', async () => {
  const { episode, shot } = await film();
  const read = (waitSeconds = 0) => agent.use('read_final', { episodeId: episode.id, waitSeconds });
  const { data } = await read();
  const input = { episodeId: episode.id, fingerprint: data.fingerprint };
  expect((await agent.tryUse('export_final', input)).text).toContain('owner_words');
  const early = await agent.tryUse('export_final', { ...input, ...WORDS });
  expect([early.isError, early.text]).toEqual([true, expect.stringContaining('还没有选用')]);
  expect((await exportsOf(episode.id)).exports).toEqual([]);

  await select(shot);
  const { text } = await read();
  // 模拟的画面也要先说。
  expect(text).toContain('每个镜头都选好了。导出之前要告诉主人：1 个镜头是模拟的画面');
  expect(text).not.toContain('还没有选用');
  const changed = await agent.tryUse('export_final', {
    ...{ ...input, fingerprint: '旧的', withGaps: true, ...WORDS },
  });
  expect(changed.text).toContain('内容刚刚变了');

  await me.send('POST', '/api/agent/stop');
  const stopped = await agent.tryUse('export_final', { ...input, withGaps: true, ...WORDS });
  expect(stopped.text).toContain('让你停下了');
  expect((await exportsOf(episode.id)).exports).toEqual([]);
  await me.send('POST', '/api/agent/resume');

  const { fingerprint } = (await read()).data;
  const ready = { episodeId: episode.id, fingerprint, withGaps: true, ...WORDS };
  await agent.use('export_final', ready);
  expect(await last(shot.work.id)).toMatchObject({
    ...{ tool: 'export_final', quote: WORDS.owner_words, undo: 'no' },
    summary: expect.stringMatching(/^开始导出成片（MP4），你说照样导出：1 个镜头是模拟的画面/),
    target: { page: 'final', episodeId: episode.id },
  });
  let done = await read(50);
  for (let count = 0; count < 2 && done.data.exports[0].percent !== undefined; count += 1) {
    done = await read(50);
  }
  expect(done.data.exports).toMatchObject([
    { kind: 'video', state: expect.stringContaining('做好了') },
  ]);
  expect(done.text).toContain(
    `成片页的“导出”里，点“下载”就能存下来看（studio 的网址后面加 /episodes/${episode.id}/final）`,
  );
  const again = await agent.tryUse('export_final', ready);
  expect(again.text).toContain('已经导出过一样的一份');

  // 之后又改过的，不能再让主人去下载那一份，要写明哪里不一样。
  await agent.use('edit_final', {
    ...{ episodeId: episode.id, version: done.data.version, captions: { size: 'large' } },
  });
  const later = await read();
  expect(later.text).toContain('最近一次导出之后又改过，和现在的不一样：字幕的样子变了');
  expect(later.text).not.toContain('点“下载”');
  await agent.use('show_owner', {
    target: { page: 'final', episodeId: episode.id },
    message: '导出好了，请下载',
  });
});

test('有一份没做完时不能再导；让它停下，排着的一起取消，主人自己的不动，正在做的写明', async () => {
  const [one, two] = [await film(), await film()];
  await worker?.stop();
  worker = undefined;
  const ask = async (episodeId: string, kind = 'video') => {
    const { data } = await agent.use('read_final', { episodeId });
    const { fingerprint } = data;
    return agent.tryUse('export_final', {
      ...{ episodeId, kind, fingerprint, withGaps: true, ...WORDS },
    });
  };
  // 同时来两次，也只有一份。
  const both = await Promise.all([ask(one.episode.id), ask(one.episode.id, 'pack')]);
  expect(both.filter(({ isError }) => isError)).toHaveLength(1);
  const refused = await ask(one.episode.id, 'pack');
  expect([refused.isError, refused.text]).toEqual([
    true,
    expect.stringContaining('还有一份导出没有做完'),
  ]);
  expect((await ask(two.episode.id)).isError).toBe(false);
  await studio.db
    .updateTable('exports')
    .set({ status: 'running' })
    .where('episode_id', '=', two.episode.id)
    .execute();
  const body = {
    ...{ requestId: crypto.randomUUID(), kind: 'pack' },
    fingerprint: (await view(one.episode.id)).fingerprint,
  };
  const own = await me.send('POST', `/api/episodes/${one.episode.id}/exports`, { body });
  expect(own.statusCode, own.body).toBe(201);

  await me.send('POST', '/api/agent/stop');
  const states = async ({ episode }: typeof one) =>
    (await exportsOf(episode.id)).exports.map(({ id, status }) => [
      id === own.json().id ? '主人' : 'agent',
      status,
    ]);
  expect(await states(one)).toEqual([
    ['主人', 'queued'],
    ['agent', 'cancelled'],
  ]);
  expect(await states(two)).toEqual([['agent', 'running']]);
  const after = await me.send('GET', '/api/agent/stopped-exports');
  expect(after.json()).toEqual({
    cancelled: 1,
    running: [{ episodeId: two.episode.id, name: expect.stringMatching(/^《.+》第 1 集$/) }],
  });
  const stopped = await ask(one.episode.id);
  expect(stopped.text).toContain('你排着还没开始的 1 份导出也一起取消了');
  expect(stopped.text).toContain('还有 1 份正在做，会做完，不花钱；主人不要的话，可以在成片页取消');
  await me.send('POST', '/api/agent/resume');
  expect((await me.send('GET', '/api/agent/stopped-exports')).json()).toEqual({
    ...{ cancelled: 0, running: [] },
  });
});

test('音乐很多时，写明还有几段没有列', async () => {
  const { episode, work } = await me.newReadyShot();
  for (let count = 0; count < 12; count += 1) await uploadMusic(work.id);
  const { text, data } = await agent.use('read_final', { episodeId: episode.id });
  expect(data.musics).toHaveLength(10);
  expect(text).toContain('音乐还有 2 段没有列');
});
