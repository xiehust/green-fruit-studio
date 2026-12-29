import type { AgentOverview, Episode, Reference, Shot, ShotJobs } from '@green-fruit/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { chooseImages, MANUAL } from '../../../test/support/image-settings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker, type Worker } from '../../../test/support/worker.ts';
import { callAs } from '../src/agent/gate.ts';
import { change, settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let ownerId: string;
let agent: AgentClient;
let worker: Worker | undefined;
beforeAll(async () => {
  studio = await startStudio();
  const owner = await studio.signedIn('owner', 'admin');
  ownerId = owner.account.id;
  me = settingsClient(owner);
  agent = await connectAgent(studio);
});
// 等它启动好要用 expect.poll，只能在用例里。几条共用一个。
beforeEach(async () => {
  worker ??= await startWorker(studio);
});
afterAll(async () => {
  await worker?.stop();
  await studio.stop();
});

const WORDS = { owner_words: '可以，就这样' };
const overview = async (workId: string): Promise<AgentOverview> =>
  (await me.send('GET', `/api/agent?workId=${workId}`)).json();
const undo = (id: string) => me.send('POST', `/api/agent/activities/${id}/undo`);
const last = async (workId: string) => {
  const [first] = (await overview(workId)).activities;
  if (!first) throw new Error('没有记录');
  return first;
};
const undoLast = async (workId: string) => {
  const response = await undo((await last(workId)).id);
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
};
const shotOf = (id: string): Promise<Shot> => me.readShot(id);
const jobsOf = (id: string): Promise<ShotJobs> => me.shotJobs(id);
/** 每个镜头的编号，按段分组。 */
const layoutOf = async (episodeId: string): Promise<number[][]> => {
  const episode: Episode = await me.readEpisode(episodeId);
  return episode.scenes.flatMap(({ shots }) =>
    [...Map.groupBy(shots, (shot) => shot.segmentId).values()].map((own) =>
      own.map(({ number }) => number),
    ),
  );
};

test('从出图、定稿、改镜头，到生成、看候选、选用，全程都是模拟的，不花钱', async () => {
  const { work, episode, shot, location } = await me.newStory();
  await me.setBudget(work.id, 100_000);
  const saved = await agent.use('save_character', {
    workId: work.id,
    name: '阿栀',
    appearance: '十八岁，黑色短发',
    voiceId: 'simulated:young-woman-calm',
    look: { name: '大衣', description: '米色长大衣' },
  });
  const { characterId, lookId } = saved.data;

  // 出图，看，放进图位，定稿。
  for (const target of [{ lookId }, { locationId: location.id }]) {
    expect((await agent.use('quote', target)).data).toMatchObject({ simulated: true });
    const { data } = await agent.use('generate', { ...target, count: 2 });
    const done = await agent.use('check_jobs', { jobIds: data.jobIds, waitSeconds: 30 });
    expect(done.text).toContain('都做好了');
    const seen = await agent.use('view_candidates', target);
    expect(seen.text).toContain(data.jobIds[0]);
    expect((await sharp(seen.image ?? Buffer.alloc(0)).metadata()).format).toBe('jpeg');
    await agent.use('use_image', { ...target, jobId: data.jobIds[0] });
  }
  const items = [{ lookId }, { locationId: location.id }];
  const unsaid = await agent.tryUse('approve_reference', { items });
  expect([unsaid.isError, unsaid.text]).toEqual([true, expect.stringContaining('owner_words')]);
  await agent.use('approve_reference', { items, ...WORDS });

  const seen = await agent.use('read_shot', { shotId: shot.id });
  await agent.use('edit_shot', {
    shotId: shot.id,
    version: seen.data.version,
    action: '阿栀抬起头，看向远处',
    size: 'medium_close',
    cast: [{ characterId, lookId }],
    lines: [{ characterId, text: '末班车，还有七分钟。' }],
    blocking: { version: seen.data.segment.version, text: '阿栀在画面中间' },
    owner_words: '让阿栀说：末班车，还有七分钟',
  });
  expect(await last(work.id)).toMatchObject({
    target: { page: 'shot', shotId: shot.id },
    changes: expect.arrayContaining([
      { label: '景别', before: '', after: '近景' },
      { label: '台词', before: '', after: '阿栀：末班车，还有七分钟。' },
      { label: '开场站位', before: '', after: '阿栀在画面中间' },
    ]),
  });

  // 台词要先有配音，所以分两次。
  const scope = { kind: 'episode', id: episode.id };
  for (const expected of ['1 句配音', '1 个视频']) {
    const quote = await agent.use('quote', { scope });
    expect(quote.data.real.jobs).toBe(0);
    const { text, data } = await agent.use('generate', { scope });
    expect(text).toContain(expected);
    const done = await agent.use('check_jobs', { batchId: data.batchId, waitSeconds: 40 });
    expect(done.data).toMatchObject({ succeeded: 1, failed: 0 });
  }
  const list = await agent.use('read_episode', { episodeId: episode.id });
  expect(list.text).toContain('view_candidates');
  const sheet = await agent.use('view_candidates', { shotId: shot.id });
  expect(sheet.text).toContain('定稿，从左到右');
  const size = await sharp(sheet.image ?? Buffer.alloc(0)).metadata();
  expect(size.width).toBeGreaterThan(600);

  const [candidate] = (await jobsOf(shot.id)).candidates;
  const videos = [{ shotId: shot.id, jobId: candidate?.jobId }];
  await agent.use('choose_candidate', { videos, owner_words: '就用第一个' });
  expect((await jobsOf(shot.id)).selection?.jobId).toBe(candidate?.jobId);
  expect((await last(work.id)).summary).toBe(`选用了镜头 ${shot.number} 的候选 1`);
  const { spending } = (await jobsOf(shot.id)).budget;
  expect(spending.real).toEqual({ reservedCents: 0, settledCents: 0 });
  // 任务记着是 agent 的哪一步提交的。
  const jobs = await studio.db
    .selectFrom('jobs')
    .select('agent_activity_id')
    .where('work_id', '=', work.id)
    .execute();
  expect(jobs.length).toBe(6);
  expect(jobs.every((job) => job.agent_activity_id !== null)).toBe(true);

  // 选用能改回去；已经用它生成过的定稿不能撤回。
  await undoLast(work.id);
  expect((await jobsOf(shot.id)).selection).toBeNull();
  const approved = (await overview(work.id)).activities.find(
    ({ tool }) => tool === 'approve_reference',
  );
  const refused = await undo(approved?.id ?? '');
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    expect.stringContaining('不能撤回'),
  ]);
});

test('定稿一次几个，一起成功或者一起不定；没有用过的能一起撤回，之后再定是新的一版', async () => {
  const work = await me.newWork();
  const character = await me.newCharacter(work.id);
  const look = await me.readyLook(character.id);
  const place = await me.upload(await me.newLocation(work.id), 'wide');
  const bare = await me.newLocation(work.id, '还没有图');
  const read = (one: Reference) => me.read(one);

  const items = [{ lookId: look.id }, { locationId: place.id }];
  const failed = await agent.tryUse('approve_reference', {
    items: [...items, { locationId: bare.id }],
    ...WORDS,
  });
  expect([failed.isError, failed.text]).toEqual([true, expect.stringContaining('“还没有图”')]);
  expect([(await read(look)).status, (await read(place)).status]).toEqual(['none', 'none']);

  await agent.use('approve_reference', { items, ...WORDS });
  expect([(await read(look)).status, (await read(place)).status]).toEqual(['approved', 'approved']);
  await undoLast(work.id);
  expect([(await read(look)).status, (await read(place)).status]).toEqual(['none', 'none']);
  expect((await read(look)).approved).toEqual([]);

  // 撤回的编号不再用。撤回第 3 版之后，用的是第 2 版。
  await agent.use('approve_reference', { items: [items[0]], ...WORDS });
  await me.send('PATCH', me.urlOf(look), {
    body: change((await read(look)).version, { description: '换了一件' }),
  });
  await agent.use('approve_reference', { items: [items[0]], ...WORDS });
  expect((await read(look)).approved.map(({ number }) => number)).toEqual([3, 2]);
  await undoLast(work.id);
  expect(await read(look)).toMatchObject({ status: 'changed', approved: [{ number: 2 }] });
});

test('换图能改回去，自己上传的也换得回来；之后主人又换过的不动', async () => {
  const work = await me.newWork();
  const location = await me.upload(await me.newLocation(work.id), 'wide');
  await me.setBudget(work.id, 10_000);
  const uploaded = location.images[0]?.id;
  const target = { locationId: location.id };
  const { data } = await agent.use('generate', { ...target, count: 2 });
  await agent.use('check_jobs', { jobIds: data.jobIds, waitSeconds: 30 });
  await agent.use('use_image', { ...target, jobId: data.jobIds[0] });
  const first = await last(work.id);
  await agent.use('use_image', { ...target, jobId: data.jobIds[1] });
  expect((await undo(first.id)).statusCode).toBe(409);
  await undoLast(work.id);
  expect((await undo(first.id)).statusCode).toBe(200);
  expect((await me.read(location)).images.map(({ id }) => id)).toEqual([uploaded]);
});

test('加、挪、合、拆都能改回去；一次几件，有一件不行就都不做', async () => {
  const { work, episode, scene, shot, location } = await me.newStory();
  const second = await me.newShot(scene.id);
  const third = await me.newShot(scene.id);
  const before = await layoutOf(episode.id);
  const [a, b, c] = [shot, second, third].map(({ number }) => number) as [number, number, number];
  const arrange = (...actions: object[]) => agent.use('arrange_shots', { actions });

  await arrange({ do: 'move_shot', shotId: third.id, after: null });
  expect(await layoutOf(episode.id)).toEqual([[c], [a], [b]]);
  await arrange({ do: 'merge', shotIds: [shot.id, second.id] });
  expect(await layoutOf(episode.id)).toEqual([[c], [a, b]]);
  await arrange(
    { do: 'add_shot', sceneId: scene.id, after: third.id },
    { do: 'add_scene', episodeId: episode.id, locationId: location.id, time: '清晨', after: null },
  );
  expect((await me.readEpisode(episode.id)).scenes.map(({ time }) => time)).toEqual([
    '清晨',
    '雨夜',
  ]);
  expect((await last(work.id)).summary).toMatch(/加了镜头 \d+；在第 1 集加了一场“旧站台”/);

  const failed = await agent.tryUse('arrange_shots', {
    actions: [
      { do: 'split', shotId: shot.id },
      { do: 'move_shot', shotId: shot.id, after: crypto.randomUUID() },
    ],
  });
  expect(failed.isError).toBe(true);
  for (const step of (await overview(work.id)).activities.filter(({ undo }) => undo === 'yes')) {
    expect([step.summary, (await undo(step.id)).statusCode]).toEqual([step.summary, 200]);
  }
  expect(await layoutOf(episode.id)).toEqual(before);
  expect((await me.readEpisode(episode.id)).scenes).toHaveLength(1);
});

test('台词的字要主人说过才能改；有录音的台词不能去掉；改回去之后台词还是原来那几句', async () => {
  const { work, character, shot } = await me.newReadyShot({ texts: ['走吧。', '好。'] });
  const { data } = await agent.use('read_shot', { shotId: shot.id });
  const lines = data.lines.map(
    ({ lineId, characterId, text }: { lineId: string; characterId: string; text: string }) => ({
      lineId,
      characterId,
      text,
    }),
  );
  const base = { shotId: shot.id, version: data.version };
  const reworded = [{ ...lines[0], text: '我们走吧。' }, lines[1]];
  const unsaid = await agent.tryUse('edit_shot', { ...base, lines: reworded });
  expect([unsaid.isError, unsaid.text]).toEqual([true, expect.stringContaining('owner_words')]);
  // 只改语气不用。
  await agent.use('edit_shot', { ...base, lines: [{ ...lines[0], tone: '低声' }, lines[1]] });
  await undoLast(work.id);
  expect((await shotOf(shot.id)).lines).toEqual(shot.lines);

  await me.speak(shot.id);
  await expect
    .poll(async () => (await jobsOf(shot.id)).lines.every(({ take }) => take !== null))
    .toBe(true);
  const { version } = await shotOf(shot.id);
  const removed = await agent.tryUse('edit_shot', {
    shotId: shot.id,
    version,
    lines: [lines[0]],
    ...WORDS,
  });
  expect([removed.isError, removed.text]).toEqual([true, expect.stringContaining('已经有配音')]);
  expect(character.name).toBe('阿栀');
});

test('可能过期的，主人说继续用才算；选用和继续用一起说，只有选用能改回去', async () => {
  const { work, shot } = await me.newReadyShot();
  await me.submitVideo(shot);
  await expect.poll(async () => (await jobsOf(shot.id)).candidates.length).toBe(1);
  const { version } = await shotOf(shot.id);
  await agent.use('edit_shot', { shotId: shot.id, version, action: '低头' });
  const [candidate] = (await jobsOf(shot.id)).candidates;
  expect(candidate?.expired).toBe(true);
  const chosen = { shotId: shot.id, jobId: candidate?.jobId };
  await agent.use('choose_candidate', { videos: [chosen], keep: [chosen], ...WORDS });
  const after = await jobsOf(shot.id);
  expect([after.candidates[0]?.expired, after.selection?.jobId]).toEqual([false, candidate?.jobId]);
  await undoLast(work.id);
  const undone = await jobsOf(shot.id);
  expect([undone.candidates[0]?.expired, undone.selection]).toEqual([false, null]);
});

test('真实的一律拒绝：工具、绕过工具直接调用、取消别人的，都不行', async () => {
  await chooseImages(me);
  const work = await me.newWork();
  await me.setBudget(work.id, 100_000);
  const character = await me.newCharacter(work.id);
  const look = await me.newLook(character.id);
  const quote = await agent.use('quote', { lookId: look.id });
  expect(quote.data.simulated).toBe(false);
  expect(quote.text).toContain('请主人在网页上点');
  const refused = await agent.tryUse('generate', { lookId: look.id });
  expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining('请主人')]);

  const url = `/api/looks/${look.id}`;
  const state = (await me.send('GET', `${url}/image-generation`)).json();
  const submission = {
    fingerprint: state.targets[0].fingerprint,
    target: 'sheet',
    manual: MANUAL,
    revise: null,
    carry: null,
    sheet: null,
    count: 1,
  };
  const { id: activityId } = await last(work.id);
  const asAgent = (path: string, body: object) =>
    callAs(
      {
        kind: 'agent',
        user: { id: ownerId, username: 'owner', role: 'admin' },
        activityId,
        client: 'claude-code',
      },
      () => studio.app.agentApp.inject({ method: 'POST', url: path, payload: body }),
    );
  const direct = await asAgent(`${url}/generated-images`, {
    ...submission,
    requestId: crypto.randomUUID(),
  });
  expect([direct.statusCode, direct.json().message]).toEqual([
    409,
    expect.stringContaining('请主人在网页上点'),
  ]);

  // 主人自己交的，它也取消不了。先停下后台，免得真的去联系供应商。
  await worker?.stop();
  try {
    const response = await me.send('POST', `${url}/generated-images`, {
      body: { ...submission, requestId: crypto.randomUUID() },
    });
    expect(response.statusCode).toBe(201);
    const [job] = response.json().jobs;
    const cancelled = await agent.tryUse('generate', { cancelJobId: job.id });
    expect([cancelled.isError, cancelled.text]).toEqual([
      true,
      expect.stringContaining('真实的任务你碰不了'),
    ]);
    expect((await me.readJob(job.id)).status).toBe('queued');
    await me.post(`/api/jobs/${job.id}/cancel`);
  } finally {
    worker = await startWorker(studio);
  }
});
