import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ACTIVE_STATUSES,
  type AgentOverview,
  type Approval,
  type ApprovalList,
  type Episode,
  type Reference,
  type Shot,
  type ShotJobs,
} from '@green-fruit/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { chooseImages, MANUAL } from '../../../test/support/image-settings.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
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

/** 机器忙的时候，模拟的视频也要十几秒。 */
const SLOW = { timeout: 40_000 };
vi.setConfig({ testTimeout: 100_000 });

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
    expect((await agent.use('quote', { images: [target] })).data.images).toMatchObject([
      { simulated: true },
    ]);
    const { data } = await agent.use('generate', { images: [{ ...target, count: 2 }] });
    const done = await agent.use('check_jobs', { jobIds: data.jobIds, waitSeconds: 30 });
    expect(done.text).toContain('都做好了');
    const seen = await agent.use('view_candidates', target);
    expect(seen.text).toContain(data.jobIds[0]);
    expect((await sharp(seen.image ?? Buffer.alloc(0)).metadata()).format).toBe('jpeg');
    await agent.use('use_image', { ...target, jobId: data.jobIds[0], number: 1 });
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
  const videos = [{ shotId: shot.id, jobId: candidate?.jobId, number: 1 }];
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
  const { data } = await agent.use('generate', { images: [{ ...target, count: 2 }] });
  await agent.use('check_jobs', { jobIds: data.jobIds, waitSeconds: 30 });
  await agent.use('use_image', { ...target, jobId: data.jobIds[0], number: 1 });
  const first = await last(work.id);
  await agent.use('use_image', { ...target, jobId: data.jobIds[1], number: 2 });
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

test('agent 写的英文提到没有出场的角色：存的时候就说，是谁只放在数据里；加进 cast 就不提', async () => {
  const { work, character, look, shot } = await me.newReadyShot();
  const other = await me.newCharacter(work.id, '周野');
  await me.send('PATCH', `/api/characters/${other.id}`, { body: change(1, { aliases: ['老周'] }) });
  const coat = await me.approve(await me.readyLook(other.id, '风衣'));
  const edit = async (changes: object) =>
    agent.use('edit_shot', {
      ...{ shotId: shot.id, version: (await shotOf(shot.id)).version },
      ...changes,
    });
  const text = 'Over 老周 and his shoulder, 阿栀 turns; 周野 laughs.';
  const told = await edit({ english: { text, sound: 'rain' } });
  expect(told.text).toContain('见 notInCast');
  expect(told.text).not.toMatch(/老周|周野/);
  expect(told.data.notInCast).toEqual(['老周', '周野']);
  const cast = [
    { characterId: character.id, lookId: look.id },
    { characterId: other.id, lookId: coat.id },
  ];
  const added = await edit({ cast });
  expect(added.data).not.toHaveProperty('notInCast');
  expect((await edit({ cast: cast.slice(0, 1) })).data.notInCast).toEqual(['老周', '周野']);
  // 在这个镜头里有画外音的，提他是对的。
  const said = { characterId: other.id, text: '是我。', offscreen: true };
  const heard = await edit({ lines: [said], owner_words: '让周野在画外说：是我' });
  expect(heard.data).not.toHaveProperty('notInCast');
});

test('agent 写了英文之后只改运镜：说英文对不上了；一起重写就对得上', async () => {
  const { shot } = await me.newReadyShot();
  const edit = async (changes: object) =>
    agent.use('edit_shot', {
      ...{ shotId: shot.id, version: (await shotOf(shot.id)).version },
      ...changes,
    });
  const english = { text: '阿栀 spins round.', sound: 'rain' };
  const written = await edit({ cameraMove: 'static', english });
  expect(written.text).not.toContain('对不上');
  const moved = await edit({ cameraMove: 'tracking' });
  expect(moved.text).toContain('英文的拍摄说明和现在的中文对不上了');
  const { data } = await agent.use('read_shot', { shotId: shot.id });
  expect(data.englishStale).toContain('运镜');
  const again = await edit({ cameraMove: 'push_in', size: 'close', english });
  expect(again.text).not.toContain('对不上');

  // 只补写声音：原来写的画面不动，不用重写一遍。
  const only = await edit({ english: { sound: 'steady rain, a door creaking' } });
  expect(only.text).toContain('可能过期');
  expect((await shotOf(shot.id)).english).toMatchObject({
    ...{ text: english.text, sound: 'steady rain, a door creaking' },
  });
});

test('agent 只给有台词的镜头写声音：不用写英文的画面，也说清视频不会过期', async () => {
  const { shot } = await me.newReadyShot({ texts: ['走吧。'] });
  const { version } = await shotOf(shot.id);
  const written = await agent.use('edit_shot', {
    ...{ shotId: shot.id, version, english: { sound: 'steady rain' } },
  });
  expect(written.text).toContain('拍好的视频没有因此过期');
  expect((await shotOf(shot.id)).english).toMatchObject({ text: '', sound: 'steady rain' });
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
  // 说之前停多久也不用；没有填的不变。
  const pauseAt = async (pause: number | undefined, tone = '') => {
    const { version } = await shotOf(shot.id);
    const second = { ...lines[1], tone, ...(pause === undefined ? {} : { pause }) };
    await agent.use('edit_shot', { shotId: shot.id, version, lines: [lines[0], second] });
    return (await shotOf(shot.id)).lines.map(({ pauseMs }) => pauseMs);
  };
  expect(await pauseAt(1.2)).toEqual([300, 1200]);
  const paused = await last(work.id);
  expect(await pauseAt(undefined, '低声')).toEqual([300, 1200]);
  expect((await agent.use('read_shot', { shotId: shot.id })).data.lines).toMatchObject([
    { pause: 0.3 },
    { pause: 1.2 },
  ]);
  await undoLast(work.id);
  expect((await undo(paused.id)).statusCode).toBe(200);
  expect((await shotOf(shot.id)).lines).toEqual(shot.lines);

  await me.speak(shot.id);
  await expect
    .poll(async () => (await jobsOf(shot.id)).lines.every(({ take }) => take !== null), SLOW)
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
  await expect.poll(async () => (await jobsOf(shot.id)).candidates.length, SLOW).toBe(1);
  const { version } = await shotOf(shot.id);
  await agent.use('edit_shot', { shotId: shot.id, version, action: '低头' });
  const [candidate] = (await jobsOf(shot.id)).candidates;
  expect(candidate?.expired).toBe(true);
  const chosen = { shotId: shot.id, jobId: candidate?.jobId };
  await agent.use('choose_candidate', {
    videos: [{ ...chosen, number: 1 }],
    keep: [chosen],
    ...WORDS,
  });
  const after = await jobsOf(shot.id);
  expect([after.candidates[0]?.expired, after.selection?.jobId]).toEqual([false, candidate?.jobId]);
  await undoLast(work.id);
  const undone = await jobsOf(shot.id);
  expect([undone.candidates[0]?.expired, undone.selection]).toEqual([false, null]);
});

// ---- 改回去之前，先看主人有没有在上面加过东西 ----

test('加的台词，主人录了音或者配了音就不能改回去；没有配音的能', async () => {
  const { work, shot, character } = await me.newReadyShot();
  const addLine = async (text: string) => {
    const now = await shotOf(shot.id);
    const lines = [
      ...now.lines.map((line) => ({
        lineId: line.id,
        characterId: line.characterId,
        text: line.text,
      })),
      { characterId: character.id, text },
    ];
    await agent.use('edit_shot', { shotId: shot.id, version: now.version, lines, ...WORDS });
  };
  await addLine('走吧。');
  await undoLast(work.id);
  expect((await shotOf(shot.id)).lines).toEqual([]);

  await addLine('走吧。');
  const step = await last(work.id);
  await me.speak(shot.id);
  // 正在生成时也不行。
  for (const wait of [false, true]) {
    if (wait) {
      await expect
        .poll(async () => (await jobsOf(shot.id)).lines.every(({ take }) => take !== null), SLOW)
        .toBe(true);
    }
    const refused = await undo(step.id);
    expect([refused.statusCode, refused.json().message]).toEqual([
      409,
      expect.stringContaining('配音就接不回来'),
    ]);
  }
  expect((await jobsOf(shot.id)).lines[0]?.takes).toHaveLength(1);
});

test('加的镜头和场，主人写过站位、换过模型就不删；什么都没有加过的能删', async () => {
  const { work, scene, episode, location } = await me.newStory();
  const add = async (action: object) => {
    await agent.use('arrange_shots', { actions: [action] });
    const { scenes } = await me.readEpisode(episode.id);
    const id = scenes.at(-1)?.shots.at(-1)?.id;
    return { step: await last(work.id), shot: id ? await shotOf(id) : null };
  };
  const addShot = () => add({ do: 'add_shot', sceneId: scene.id });
  const writeBlocking = ({ segment }: Shot, blocking: string) =>
    me.send('PATCH', `/api/segments/${segment.id}`, {
      body: change(segment.version, { blocking }),
    });
  const touches: ((shot: Shot) => Promise<{ statusCode: number }>)[] = [
    (shot) => writeBlocking(shot, '阿栀在画面左侧'),
    (shot) =>
      me.send('POST', `/api/segments/${shot.segment.id}/video-model`, {
        body: { videoModel: 'simulated:magi-2', replaces: null },
      }),
  ];
  for (const touch of touches) {
    const { step, shot } = await addShot();
    if (!shot) throw new Error('没有加上');
    expect((await touch(shot)).statusCode).toBe(200);
    expect((await undo(step.id)).statusCode).toBe(409);
    expect((await me.send('GET', `/api/shots/${shot.id}`)).statusCode).toBe(200);
  }
  const { step, shot } = await addShot();
  expect((await undo(step.id)).statusCode).toBe(200);
  expect((await me.send('GET', `/api/shots/${shot?.id}`)).statusCode).toBe(404);

  const added = await add({
    do: 'add_scene',
    episodeId: episode.id,
    locationId: location.id,
    time: '清晨',
  });
  const own = (await me.readEpisode(episode.id)).scenes.at(-1);
  await me.newShot(own?.id ?? '');
  expect((await undo(added.step.id)).statusCode).toBe(409);
  expect((await me.readEpisode(episode.id)).scenes.at(-1)?.shots).toHaveLength(1);
});

test('加的造型，主人选过底图就不删；改回自动的能删', async () => {
  const { work } = await me.newStory();
  await agent.use('save_character', { workId: work.id, name: '老许', look: { name: '长衫' } });
  const { id } = await last(work.id);
  const { characters } = (await me.send('GET', `/api/works/${work.id}/settings`)).json();
  const [look] = characters.find(({ name }: { name: string }) => name === '老许').looks;
  const pick = (sheet: object | null) =>
    me.send('POST', `/api/looks/${look.id}/sheet`, { body: { sheet } });
  expect((await pick({ figure: 'man', outfit: 'coat', hair: 'short' })).statusCode).toBe(200);
  expect((await undo(id)).statusCode).toBe(409);
  await pick(null);
  expect((await undo(id)).statusCode).toBe(200);
});

test('合成一段之后写过站位的，不换回原来的分法', async () => {
  const { work, scene, shot, episode } = await me.newStory();
  const second = await me.newShot(scene.id);
  await agent.use('arrange_shots', { actions: [{ do: 'merge', shotIds: [shot.id, second.id] }] });
  const { id } = await last(work.id);
  const { segment } = await shotOf(shot.id);
  await me.send('PATCH', `/api/segments/${segment.id}`, {
    body: change(segment.version, { blocking: '两个人面对面' }),
  });
  const refused = await undo(id);
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    expect.stringContaining('写过站位'),
  ]);
  expect(await layoutOf(episode.id)).toEqual([[shot.number, second.number]]);
});

test('换下来的图已经清理掉时，写明没有了', async () => {
  const work = await me.newWork();
  const location = await me.upload(await me.newLocation(work.id), 'wide');
  await me.setBudget(work.id, 10_000);
  const target = { locationId: location.id };
  const { data } = await agent.use('generate', { images: [{ ...target, count: 1 }] });
  await agent.use('check_jobs', { jobIds: data.jobIds, waitSeconds: 30 });
  await agent.use('use_image', { ...target, jobId: data.jobIds[0], number: 1 });
  await studio.pool.query('delete from media_files where id = $1', [location.images[0]?.id]);
  const refused = await undo((await last(work.id)).id);
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    expect.stringContaining('已经清理掉了'),
  ]);
});

test('撤回定稿和提交视频同时来，只有一个成功', async () => {
  const { work, shot, look } = await me.newReadyShot();
  let withdrawn = 0;
  for (let round = 0; round < 12; round += 1) {
    const now = await me.read(look);
    await me.send('PATCH', me.urlOf(look), {
      body: change(now.version, { description: `第 ${round} 件` }),
    });
    await agent.use('approve_reference', { items: [{ lookId: look.id }], ...WORDS });
    const { id } = await last(work.id);
    const submitting = me.trySubmitVideo(shot);
    // 报价要一会儿，错开几毫秒，让两边正好碰上。
    await new Promise((resolve) => setTimeout(resolve, 6 + round * 3));
    const [submitted, undone] = await Promise.all([submitting, undo(id)]);
    const codes = [submitted.statusCode, undone.statusCode];
    expect(codes).not.toEqual([201, 200]);
    if (undone.statusCode === 200) withdrawn += 1;
  }
  expect(withdrawn).toBeLessThan(12);
  // 交上去的一串视频还在排队，后台一个一个做。不取消的话，后面的测试要等很久才轮到。
  const unfinished = async () =>
    (await jobsOf(shot.id)).jobs.filter(({ status }) => ACTIVE_STATUSES.includes(status));
  for (const { id } of await unfinished()) await me.send('POST', `/api/jobs/${id}/cancel`);
  await expect.poll(async () => (await unfinished()).length, SLOW).toBe(0);
});

// ---- 候选的编号 ----

test('候选的编号和网页一样，按生成的先后；编号和候选对不上时不选', async () => {
  const { shot } = await me.newReadyShot({ texts: ['末班车，还有七分钟。'] });
  await me.speak(shot.id);
  await expect
    .poll(async () => (await jobsOf(shot.id)).lines[0]?.take ?? null, SLOW)
    .not.toBeNull();
  await me.submitVideo(shot);
  await expect.poll(async () => (await jobsOf(shot.id)).candidates.length, SLOW).toBe(1);
  await me.submitVideo(shot);
  await expect.poll(async () => (await jobsOf(shot.id)).candidates.length, SLOW).toBe(2);
  const [newer, older] = (await jobsOf(shot.id)).candidates;
  const { data } = await agent.use('read_shot', { shotId: shot.id });
  expect(
    data.candidates.map((one: { number: number; jobId: string }) => [one.number, one.jobId]),
  ).toEqual([
    [1, older?.jobId],
    [2, newer?.jobId],
  ]);
  // 图里的先后和数据里的一样，倒着写也一样。
  const both = await agent.use('view_candidates', { shotId: shot.id, numbers: [2, 1] });
  expect(both.text).toMatch(
    new RegExp(`候选 1（jobId ${older?.jobId}）.*候选 2（jobId ${newer?.jobId}）`),
  );
  const one = await agent.use('view_candidates', { shotId: shot.id, numbers: [1] });
  expect(one.text).toContain(`候选 1（jobId ${older?.jobId}）`);
  expect(one.text).toContain('还有 1 个没有放进来：候选 2');
  // 没有说完的是哪一句，只写在数据里：台词的原文不进给 agent 的文字。
  const [line] = shot.lines;
  await studio.db
    .insertInto('heard_voices')
    .values({
      ...{ job_id: older?.jobId ?? '', work_id: shot.work.id, version: 2, problem: '' },
      ...{ sound_id: null, extra_ms: 0 },
      lines: JSON.stringify([
        {
          ...{ lineId: line?.id, mediaId: null, startMs: 0, endMs: 900 },
          ...{ alike: 0.6, missedMs: 900, foundAlike: 0.9 },
        },
      ]),
    })
    .execute();
  const heard = await agent.use('view_candidates', { shotId: shot.id, numbers: [1] });
  expect(heard.text).toContain('候选 1 的声音有要留意的');
  expect(heard.text).not.toContain(line?.text);
  const again = await agent.use('read_shot', { shotId: shot.id });
  expect(again.data.candidates[0].sound).toEqual([`视频里这句话没有说完：“${line?.text}”`]);

  const choose = (jobId: string | null | undefined, number: number) =>
    agent.tryUse('choose_candidate', { videos: [{ shotId: shot.id, jobId, number }], ...WORDS });
  const wrong = await choose(older?.jobId, 2);
  expect([wrong.isError, wrong.text]).toEqual([true, expect.stringContaining('现在是候选 1')]);
  // 照原来的编号改选会选到刚插进来的，所以要去问主人。
  expect(wrong.text).toContain('问他要哪一个，不要自己改选候选 2');
  expect((await choose(null, 2)).text).toContain('要么都填 null');
  expect((await jobsOf(shot.id)).selection).toBeNull();
  expect((await choose(newer?.jobId, 2)).isError).toBe(false);
  expect((await last(shot.work.id)).summary).toBe(`选用了镜头 ${shot.number} 的候选 2`);
});

test('有一个候选的文件坏了，别的照样看得到，并写明是哪一个', async () => {
  const work = await me.newWork();
  await me.setBudget(work.id, 10_000);
  const location = await me.newLocation(work.id);
  const target = { locationId: location.id };
  const { data } = await agent.use('generate', { images: [{ ...target, count: 2 }] });
  await agent.use('check_jobs', { jobIds: data.jobIds, waitSeconds: 30 });
  const { candidates } = (
    await me.send('GET', `/api/locations/${location.id}/image-generation`)
  ).json();
  await writeFile(join(studio.mediaDirectory, candidates[0].image.id), '坏了');
  const seen = await agent.use('view_candidates', target);
  expect(seen.text).toContain('候选 2 的画面读不出来');
  expect(seen.text).toContain(`候选 1（jobId ${candidates[1].jobId}）`);
  expect(seen.image).not.toBeNull();
});

test('自己部署的视频模型不收钱，也不是模拟的：照样要主人批准，写明不另外收费', async () => {
  await me.post('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: '我的机器', protocol: 'self_hosted_magi' },
    ...{ auth: 'none', baseUrl: 'http://127.0.0.1:9' },
  });
  const { shot } = await me.newReadyShot({ texts: ['末班车，还有七分钟。'] });
  const chosen = await me.send('POST', `/api/segments/${shot.segment.id}/video-model`, {
    body: { videoModel: 'self-hosted-magi-2', replaces: null },
  });
  expect(chosen.statusCode).toBe(200);
  const [line] = (await jobsOf(shot.id)).lines;
  const query = new URLSearchParams({
    requestId: crypto.randomUUID(),
    fingerprint: line?.fingerprint ?? '',
  });
  const recorded = await me.send('POST', `/api/lines/${line?.lineId}/recordings?${query}`, {
    body: await makeRecording({ seconds: 4.4 }),
    headers: { 'content-type': 'application/octet-stream' },
  });
  expect(recorded.statusCode, recorded.body).toBe(204);
  const scope = { kind: 'segments', ids: [shot.segment.id] };
  const quote = await agent.use('quote', { scope });
  expect(quote.data.real.jobs).toBe(1);
  // 录音推迟之后装不下的，看镜头、报价和给主人批准的那一份里都写着。
  const late = expect.stringMatching(/晚 1 秒左右才开口.*建议把时长改成 6/);
  expect(quote.data.canDo[0].warnings).toEqual([late]);
  expect((await agent.use('read_shot', { shotId: shot.id })).data.notes).toContainEqual(late);
  expect(quote.text).not.toContain('花钱，共');
  const asked = await agent.use('generate', { scope, ...WORDS });
  expect(asked.text).toContain('用自己的机器，不另外收费');
  expect(asked.text).toContain('现在什么都没有提交');
  const { jobs } = await jobsOf(shot.id);
  expect(jobs.filter(({ kind }) => kind === 'video')).toEqual([]);
  const { pending } = (await me.send('GET', '/api/approvals')).json<ApprovalList>();
  const asking = pending.find(({ work }) => work.id === shot.work.id);
  const own = (await me.send('GET', `/api/approvals/${asking?.id}`)).json<Approval>();
  expect(own.items.map(({ warnings }) => warnings)).toEqual([[late]]);
});

// ---- 真实的。这里换了整个 studio 的图片模型，所以放在最后 ----

test('真实的一律拒绝：工具、绕过工具直接调用、没有批准就取消主人的，都不行', async () => {
  await chooseImages(me);
  const work = await me.newWork();
  await me.setBudget(work.id, 100_000);
  const character = await me.newCharacter(work.id);
  const look = await me.newLook(character.id);
  const quote = await agent.use('quote', { images: [{ lookId: look.id }] });
  expect(quote.data.images[0].simulated).toBe(false);
  expect(quote.text).toContain('由他在网页上批准');
  // 底图是自动选的，报价时就让它看得到。
  expect(quote.text).toContain('用的是底图：女，上衣和长裤，长发（自动选的）');
  expect(quote.data.images[0].sheet).toBe('底图：女，上衣和长裤，长发（自动选的）');
  const refused = await agent.tryUse('generate', { images: [{ lookId: look.id }] });
  expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining('要主人先说')]);

  const url = `/api/looks/${look.id}`;
  const state = (await me.send('GET', `${url}/image-generation`)).json();
  const submission = {
    fingerprint: state.targets[0].fingerprint,
    target: 'sheet',
    manual: MANUAL,
    revise: null,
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
    expect.stringContaining('要主人在网页上批准'),
  ]);

  // 主人自己交的，它也取消不了。先停下后台，免得真的去联系供应商。
  await worker?.stop();
  try {
    const response = await me.send('POST', `${url}/generated-images`, {
      body: { ...submission, requestId: crypto.randomUUID() },
    });
    expect(response.statusCode).toBe(201);
    const [job] = response.json().jobs;
    const cancelled = await asAgent(`/api/jobs/${job.id}/cancel`, {});
    expect([cancelled.statusCode, cancelled.json().message]).toEqual([
      403,
      expect.stringContaining('要主人批准'),
    ]);
    // 用工具取消，只是提一份等主人批准。
    const asked = await agent.use('change_jobs', { do: 'cancel', jobIds: [job.id], ...WORDS });
    expect(asked.text).toContain('不花钱');
    expect((await me.readJob(job.id)).status).toBe('queued');
    await me.post(`/api/jobs/${job.id}/cancel`);
  } finally {
    worker = await startWorker(studio);
  }
});

test('以前写的英文没有记景别和运镜：读镜头时提醒看看写了没有；重写一遍就不提', async () => {
  await me.post('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: 'H3', protocol: 'self_hosted_h3' },
    ...{ auth: 'none', baseUrl: 'http://127.0.0.1:9' },
  });
  const { shot } = await me.newReadyShot();
  await me.post(`/api/segments/${shot.segment.id}/video-model`, {
    ...{ videoModel: 'self-hosted-fasth3', replaces: null },
  });
  const { action, cameraPosition, lens, composition, eyeline, focus } = shot;
  const source = { action, cameraPosition, lens, composition, eyeline, focus };
  const english = { text: '阿栀 turns.', sound: 'rain' };
  await me.saveShot(await shotOf(shot.id), {
    size: 'close',
    english: { ...english, source: { ...source, time: shot.scene.time, blocking: '' } },
  });
  const read = async () => (await agent.use('read_shot', { shotId: shot.id })).data;
  const old = await read();
  expect(old.englishCheck).toContain('看看 english 里写了没有');
  expect(old).not.toHaveProperty('englishStale');
  // 只选了运镜的也要看；换成不看英文的模型就不用。
  const { version } = await me.saveShot(await shotOf(shot.id), {
    size: null,
    cameraMove: 'push_in',
  });
  expect((await read()).englishCheck).toContain('看看 english 里写了没有');
  const pick = (videoModel: string | null, replaces: string | null) =>
    me.post(`/api/segments/${shot.segment.id}/video-model`, { videoModel, replaces });
  await pick(null, 'self-hosted-fasth3');
  expect(await read()).not.toHaveProperty('englishCheck');
  await pick('self-hosted-fasth3', null);
  await agent.use('edit_shot', { shotId: shot.id, version, english });
  expect(await read()).not.toHaveProperty('englishCheck');
});
