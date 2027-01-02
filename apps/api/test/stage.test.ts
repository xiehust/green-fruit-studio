import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AgentOverview,
  type EpisodeProgress,
  englishSourceOf,
  type OpenedSegmentPreview,
  type SavedStage,
  type SegmentStanding,
  type Shot,
  STAGE_COLORS,
  STAGE_ITEMS,
  STAGE_POSES,
  type Stage,
} from '@green-fruit/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { completeJobs, settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let agent: AgentClient;
beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
  agent = await connectAgent(studio);
});
afterAll(() => studio.stop());
vi.setConfig({ testTimeout: 60_000 });

const urlOf = (sceneId: string) => `/api/scenes/${sceneId}/stage`;
const read = async (sceneId: string): Promise<Stage> =>
  (await me.send('GET', urlOf(sceneId))).json();
const patch = (sceneId: string, version: number, changes: object, saveId = crypto.randomUUID()) =>
  me.send('PATCH', urlOf(sceneId), { body: { version, saveId, ...changes } });
async function save(sceneId: string, version: number, changes: object): Promise<SavedStage> {
  const response = await patch(sceneId, version, changes);
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  return response.json();
}

/** 一场三个镜头，两个人：都在的，只有第一个人的，只有第二个人的。 */
async function tell() {
  const story = await me.newStory();
  const people: Shot['cast'] = [];
  for (const name of ['阿栀', '陆沉']) {
    const character = await me.newCharacter(story.work.id, name);
    people.push({ characterId: character.id, lookId: (await me.newLook(character.id)).id });
  }
  const [a, b] = people;
  if (!a || !b) throw new Error('要有两个人');
  const add = async (shot: Shot, cast: typeof people, changes = {}) =>
    me.saveShot(shot, { cast, ...changes });
  const shots = [
    await add(story.shot, people, { size: 'wide' }),
    await add(await me.newShot(story.scene.id), [a], { size: 'close' }),
    await add(await me.newShot(story.scene.id), [b], { size: 'close' }),
  ] as const;
  return { ...story, a: a.characterId, b: b.characterId, shots, cast: people };
}
const blockingOf = async (shot: Shot) => (await me.readShot(shot.id)).segment.blocking;

test('没有摆过的先排好；拖一个人只存他，开场站位跟着写好，别人写的和拍过的不动', async () => {
  const { scene, shots, a, b } = await tell();
  const [first, second, third] = shots;
  const before = await read(scene.id);
  expect(before).toMatchObject({
    ...{ arranged: false, version: 1, note: '', label: '第 1 场 · 旧站台 · 雨夜' },
    characters: [{ name: '阿栀' }, { name: '陆沉' }],
    infos: [{ number: 1, cast: [a, b] }, { cast: [a] }, { cast: [b] }],
  });
  // 看一眼不算摆过。
  expect((await read(scene.id)).arranged).toBe(false);
  expect(await blockingOf(first)).toBe('');

  // 主人自己写过的。
  const own = await me.send('PATCH', `/api/segments/${second.segment.id}`, {
    body: {
      ...{ version: second.segment.version, saveId: crypto.randomUUID() },
      blocking: '阿栀靠着栏杆',
    },
  });
  expect(own.statusCode).toBe(200);
  const [one, other] = before.people;
  if (!one || !other) throw new Error('要有两个人');
  const saved = await save(scene.id, 1, { people: [{ ...one, x: -1.5 }] });
  expect(saved).toMatchObject({ arranged: true, version: 2 });
  expect(saved.people).toEqual([{ ...one, x: -1.5 }, other]);
  expect(saved.wrote.map((written) => written.shots)).toEqual([[1], [3]]);
  expect(saved.kept).toEqual([{ shots: [2], why: 'written' }]);
  expect(await blockingOf(first)).toMatch(/^阿栀在.+，朝右；陆沉在.+，朝左。/);
  expect(await blockingOf(second)).toBe('阿栀靠着栏杆');
  expect(await blockingOf(third)).toContain('陆沉');

  // 只动一个镜头的机位，别的镜头的文字不变。
  const [camera] = saved.shots;
  if (!camera) throw new Error('要有镜头');
  const turned = { ...camera, camera: { ...camera.camera, angle: 180 } };
  const again = await save(scene.id, 2, { shots: [turned] });
  expect(again.wrote.map((written) => written.shots)).toEqual([[1]]);
  expect(await blockingOf(first)).toMatch(/^陆沉在/);
});

/** 开场站位写成这样，和在镜头页保存一样。 */
async function write(shot: Shot, blocking: string) {
  const { segment } = await me.readShot(shot.id);
  const response = await me.send('PATCH', `/api/segments/${segment.id}`, {
    body: { version: segment.version, saveId: crypto.randomUUID(), blocking },
  });
  expect(response.statusCode).toBe(200);
}
const nudge = ({ people }: Stage, x = 0.05) => {
  const [one] = people;
  if (!one) throw new Error('要有人');
  return { people: [{ ...one, x: one.x + x }] };
};

test('只写出场里有的人：拍得到的别人不写，本来能生成的不会变成不能生成', async () => {
  const { scene, shots, a } = await tell();
  const before = await read(scene.id);
  // 从一个人的肩后拍另一个，两个人都看得到，出场只写了一个。
  const third = before.shots[2];
  if (!third) throw new Error('要有镜头');
  const saved = await save(scene.id, 1, {
    ...nudge(before),
    shots: [{ ...third, camera: { ...third.camera, angle: 70, distance: 3, lens: 35, aims: [a] } }],
  });
  expect(saved.wrote.map((one) => one.shots)).toEqual([[1], [2], [3]]);
  expect(await blockingOf(shots[1])).toMatch(/^阿栀在[^；]+。$/);
  expect(await blockingOf(shots[2])).toMatch(/^陆沉在[^；]+。$/);
  for (const shot of shots) {
    const { segment } = await me.readShot(shot.id);
    const { body } = await me.send('GET', `/api/segments/${segment.id}/preview`);
    expect(body).not.toContain('没有出场的角色');
  }
});

test('在镜头页的图上拖好的、照同样写法写的，都不换；清空之后又跟着舞台走', async () => {
  const { scene, shots } = await tell();
  const own = '阿栀在最右边，面向镜头。';
  await write(shots[1], own);
  const first = await save(scene.id, 1, nudge(await read(scene.id)));
  expect(first.kept).toEqual([{ shots: [2], why: 'written' }]);
  // 舞台写过的，主人又在图上拖过，也算主人的。
  await write(shots[2], '陆沉在最左边，朝右。');
  await save(scene.id, 2, nudge(first, -1.5));
  expect(await blockingOf(shots[1])).toBe(own);
  expect(await blockingOf(shots[2])).toBe('陆沉在最左边，朝右。');
  await write(shots[1], '');
  expect((await read(scene.id)).unwritten).toEqual([2]);
  await save(scene.id, 3, {});
  expect(await blockingOf(shots[1])).toMatch(/^阿栀在/);
});

test('标成都不在的、空镜头，舞台写过的旧站位清掉，主人写的留着', async () => {
  const { scene, shots, a } = await tell();
  const saved = await save(scene.id, 1, nudge(await read(scene.id)));
  expect(await blockingOf(shots[1])).toContain('阿栀');
  const second = saved.shots[1];
  const away = { ...second, actors: [{ characterId: a, pose: 'stand', away: true }] };
  const after = await save(scene.id, 2, { shots: [away] });
  expect(after.wrote).toMatchObject([{ shots: [2], after: '' }]);
  expect(await blockingOf(shots[1])).toBe('');
});

test('摆过之后新加的镜头：看得出还没有写，再存一次就写好', async () => {
  const { scene, cast } = await tell();
  await save(scene.id, 1, nudge(await read(scene.id)));
  expect((await read(scene.id)).unwritten).toEqual([]);
  const added = await me.saveShot(await me.newShot(scene.id), { cast });
  expect((await read(scene.id)).unwritten).toEqual([4]);
  const saved = await save(scene.id, 2, {});
  expect(saved).toMatchObject({ unwritten: [], wrote: [{ shots: [4] }] });
  expect(await blockingOf(added)).toMatch(/^阿栀在.+；陆沉在/);
});

test('只存摆过的：没有碰过的镜头跟着景别变；暂时去掉的人回来还在原来的地方；改了名字照样跟着换', async () => {
  const { scene, shots, cast, a, b } = await tell();
  const before = await read(scene.id);
  const [, person] = before.people;
  const saved = await save(scene.id, 1, {
    people: [{ ...person, x: 2.2, height: 1.9, color: 'red' }],
    shots: [{ ...before.shots[0], actors: [{ characterId: b, pose: 'sit' }] }],
  });
  expect(saved.placed).toEqual([shots[0].id]);
  await me.saveShot(await me.readShot(shots[1].id), { size: 'extreme_wide' });
  expect((await read(scene.id)).shots[1]?.camera.distance).toBeGreaterThan(
    saved.shots[1]?.camera.distance ?? 0,
  );

  // 陆沉先从这一场去掉，别人又存了一次，再加回来。
  for (const [index, own] of [cast.slice(0, 1), [], []].entries()) {
    if (index === 1) continue;
    const shot = shots[index];
    if (shot) await me.saveShot(await me.readShot(shot.id), { cast: own });
  }
  expect((await read(scene.id)).people).toHaveLength(1);
  await save(scene.id, 2, { note: '换个想法' });
  await me.saveShot(await me.readShot(shots[0].id), { cast });
  const back = await read(scene.id);
  expect(back.people.find((one) => one.characterId === b)).toMatchObject({
    ...{ x: 2.2, height: 1.9, color: 'red' },
  });
  expect(back.shots[0]?.actors).toEqual([{ characterId: b, pose: 'sit' }]);

  const { version } = (await me.send('GET', `/api/characters/${a}`)).json();
  const renamed = await me.send('PATCH', `/api/characters/${a}`, {
    body: { version, saveId: crypto.randomUUID(), name: '小栀' },
  });
  expect(renamed.statusCode).toBe(200);
  const next = await save(scene.id, 3, nudge(back));
  expect(next.kept).toEqual([]);
  expect(await blockingOf(shots[0])).toMatch(/^小栀在/);
});

test('合成一段之前拍过的也不换：以后拆开，原来的候选不会过期', async () => {
  const ready = await me.newReadyShot({ texts: [] });
  const second = await me.saveShot(await me.newShot(ready.scene.id), { cast: ready.shot.cast });
  await me.submitVideo(ready.shot);
  await completeJobs(studio);
  const { segment } = await me.readShot(ready.shot.id);
  const merged = await me.send('POST', '/api/segments/regroup', {
    body: { segments: [segment.id, second.segment.id], groups: [[ready.shot.id, second.id]] },
  });
  expect([merged.statusCode, merged.body]).toEqual([200, expect.anything()]);
  const saved = await save(ready.scene.id, 1, nudge(await read(ready.scene.id)));
  expect([saved.wrote, saved.kept]).toEqual([[], [{ shots: [1, 2], why: 'filmed' }]]);
});

test('合成一段再拆开，舞台写的站位还认得；主人写成和别的镜头一样的，不当成舞台写的', async () => {
  const { scene, shots, cast } = await tell();
  const saved = await save(scene.id, 1, nudge(await read(scene.id)));
  const ids = async (list: readonly Shot[]) =>
    Promise.all(list.map(async (shot) => (await me.readShot(shot.id)).segment.id));
  const regroup = async (groups: string[][]) => {
    const own = groups.flat().map((id) => shots.find((shot) => shot.id === id) as Shot);
    const segments = [...new Set(await ids(own))];
    const response = await me.send('POST', '/api/segments/regroup', { body: { segments, groups } });
    expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  };
  const [first, second] = shots;
  await regroup([[first.id, second.id]]);
  const merged = await save(scene.id, 2, nudge(saved, -1.8));
  expect(merged.kept).toEqual([]);
  await regroup([[first.id], [second.id]]);
  const apart = await save(scene.id, 3, nudge(merged, 1.2));
  expect(apart.kept).toEqual([]);

  // 新加的镜头，主人写成和镜头 2 一字不差。
  const added = await me.saveShot(await me.newShot(scene.id), { cast: cast.slice(0, 1) });
  const same = await blockingOf(second);
  await write(added, same);
  const [, , , fourth] = (await read(scene.id)).shots;
  const turned = { ...fourth, camera: { ...fourth?.camera, angle: 170 } };
  const last = await save(scene.id, 4, { shots: [turned] });
  expect(last.kept).toEqual([{ shots: [4], why: 'written' }]);
  expect(await blockingOf(added)).toBe(same);
});

test('一集的进度里有每一场的舞台：摆没摆、有没有人、选了几张开场图；只写“想怎么站”不算', async () => {
  const { scene, shots, episode, location, a } = await tell();
  const next = await me.newScene(episode.id, location.id, '清晨');
  const scenes = async () =>
    (await me.send('GET', `/api/episodes/${episode.id}/progress`)).json<EpisodeProgress>().scenes;
  const first = { sceneId: scene.id, number: 1, place: '旧站台', time: '雨夜', hasPeople: true };
  const second = { sceneId: next.id, number: 2, time: '清晨', hasPeople: false, shotIds: [] };
  expect(await scenes()).toMatchObject([
    { ...first, shotIds: shots.map(({ id }) => id), arranged: false, openings: 0 },
    { ...second, arranged: false, openings: 0 },
  ]);
  const { version } = await save(scene.id, 1, { note: '隔着长椅' });
  expect((await scenes())[0]?.arranged).toBe(false);
  const { people } = await read(scene.id);
  const own = people.find(({ characterId }) => characterId === a);
  await save(scene.id, version, { people: [{ ...own, x: -1 }] });
  expect((await scenes())[0]?.arranged).toBe(true);

  // 选过的才算；选了又不用的不算，换一张还是一个。造型要先定稿，这里只看个数，直接记。
  const { id: userId } = await studio.db.selectFrom('users').select('id').executeTakeFirstOrThrow();
  const [jobId, other] = [crypto.randomUUID(), crypto.randomUUID()];
  for (const id of [jobId, other]) {
    await studio.pool.query(
      `insert into jobs (id, request_id, request_item, work_id, kind, model, model_label, simulated,
          image_target, opening_shot_id, input, estimated_cents, cost_cents, cost_state, status,
          created_by)
        values ($1, $1, '', $2, 'image', 'x', '', true, 'opening', $3, '{}', 0, 0, 'settled',
          'succeeded', $4)`,
      [id, shots[0].work.id, shots[0].id, userId],
    );
  }
  const pick = (id: string | null) =>
    studio.db
      .insertInto('picture_choices')
      .values({
        ...{ work_id: shots[0].work.id, shot_id: shots[0].id, job_id: id, chosen_by: userId },
        basis: id && '{}',
      })
      .execute();
  for (const [id, count] of [
    [jobId, 1],
    [other, 1],
    [null, 0],
    [jobId, 1],
  ] as const) {
    await pick(id);
    expect((await scenes())[0]?.openings).toBe(count);
  }
});

test('只写“想怎么站”不算摆过，也不写开场站位', async () => {
  const { scene, shots } = await tell();
  const saved = await save(scene.id, 1, { note: '面对面站着' });
  expect(saved).toMatchObject({ ...{ arranged: false, note: '面对面站着' }, wrote: [], kept: [] });
  expect(saved.people).toHaveLength(2);
  expect(await blockingOf(shots[0])).toBe('');
  const next = await save(scene.id, 2, { people: saved.people.slice(0, 1) });
  expect(next).toMatchObject({ arranged: true, note: '面对面站着' });
});

test('已经拍过的、写了英文说明的，站位不换，写明为什么', async () => {
  const ready = await me.newReadyShot({ texts: [] });
  await me.submitVideo(ready.shot);
  await completeJobs(studio);
  const before = await read(ready.scene.id);
  const [person] = before.people;
  if (!person) throw new Error('要有人');
  const saved = await save(ready.scene.id, 1, { people: [{ ...person, facing: 0 }] });
  expect([saved.wrote, saved.kept]).toEqual([[], [{ shots: [1], why: 'filmed' }]]);
  expect(await blockingOf(ready.shot)).toBe('');
});

test('拍过、写了英文说明的，就算站位是自己写的，也说是这两样：清空了反而会过期', async () => {
  const ready = await me.newReadyShot({ texts: [] });
  await write(ready.shot, '阿栀靠着栏杆');
  await me.submitVideo(await me.readShot(ready.shot.id));
  await completeJobs(studio);
  const second = await me.saveShot(await me.newShot(ready.scene.id), {
    ...{ cast: ready.shot.cast, action: '转身', size: 'close', cameraMove: null },
  });
  await write(second, '阿栀在门边');
  const written = await me.readShot(second.id);
  const source = englishSourceOf(written, {
    ...{ time: ready.scene.time, blocking: written.segment.blocking },
  });
  await me.saveShot(written, { english: { text: 'She turns around.', sound: '', source } });
  const { wrote, kept } = await save(ready.scene.id, 1, nudge(await read(ready.scene.id)));
  expect(wrote).toEqual([]);
  expect(kept).toEqual([
    { shots: [1], why: 'filmed' },
    { shots: [2], why: 'english' },
  ]);
  expect(await blockingOf(ready.shot)).toBe('阿栀靠着栏杆');
});

test('两个窗口先后存：后一个说明被改过，带着最新的；没收到回答再发一次不算冲突', async () => {
  const { scene } = await tell();
  const { people } = await read(scene.id);
  const saveId = crypto.randomUUID();
  const sent = { people: people.slice(0, 1) };
  expect((await patch(scene.id, 1, sent, saveId)).statusCode).toBe(200);
  expect((await patch(scene.id, 1, sent, saveId)).json()).toMatchObject({ version: 2, saveId });
  const late = await patch(scene.id, 1, { note: '晚了' });
  expect([late.statusCode, late.json()]).toMatchObject([
    409,
    { error: 'version_conflict', latest: { version: 2, saveId, note: '' } },
  ]);
});

test('写错的都不存：不出场的人、别的场的镜头、关节写错、机位太远、同一个人两次', async () => {
  const { scene, a } = await tell();
  const other = await tell();
  const { people, shots } = await read(scene.id);
  const [person] = people;
  const [shot] = shots;
  if (!person || !shot) throw new Error('要有人和镜头');
  const actor = { characterId: a, pose: 'stand' };
  const wrong: [object, string][] = [
    [{ people: [{ ...person, characterId: other.a }] }, '只能有这一场出场的人'],
    [{ people: [person, person] }, '写了两次'],
    [{ people: [{ ...person, x: 21 }] }, ''],
    [{ shots: [{ ...shot, shotId: other.shots[0].id }] }, '不在这一场里'],
    [{ shots: [{ ...shot, camera: { ...shot.camera, aims: [other.b] } }] }, '出场的人'],
    [{ shots: [{ ...shot, camera: { ...shot.camera, distance: 99 } }] }, ''],
    [{ shots: [{ ...shot, actors: [{ ...actor, joints: { tail: { raise: 1 } } }] }] }, 'tail'],
    [{ shots: [{ ...shot, actors: [actor, actor] }] }, '写了两次'],
  ];
  for (const [changes, why] of wrong) {
    const response = await patch(scene.id, 1, changes);
    expect([response.statusCode, response.body]).toEqual([400, expect.stringContaining(why)]);
  }
  expect((await read(scene.id)).arranged).toBe(false);
  expect((await me.send('GET', urlOf(crypto.randomUUID()))).statusCode).toBe(404);
});

test('同时存同一场，只有一个成功；加了人之后照样能存', async () => {
  const { scene, a } = await tell();
  const { people } = await read(scene.id);
  const all = await Promise.all(
    [-3, -2, -1].map((x) => patch(scene.id, 1, { people: [{ ...people[0], x }] })),
  );
  expect(all.map(({ statusCode }) => statusCode).toSorted()).toEqual([200, 409, 409]);
  const now = await read(scene.id);
  expect(now.version).toBe(2);
  expect(now.people.find(({ characterId }) => characterId === a)?.x).toBeLessThan(0);
});

const overview = async (workId: string): Promise<AgentOverview> =>
  (await me.send('GET', `/api/agent?workId=${workId}`)).json();

test('agent 用名字和镜头编号摆：看得到拼图和要留意的，主人能改回去，之后又摆过的不硬改', async () => {
  const { work, scene, shots, b, cast } = await tell();
  await save(scene.id, 1, { note: '陆沉坐着，阿栀站着看他' });
  const seen = await agent.use('view_previz', { sceneId: scene.id });
  expect(seen.text).toContain('程序先排的');
  expect(seen.data).toMatchObject({
    ...{ version: 2, ownerWants: '陆沉坐着，阿栀站着看他', next: null },
    people: [{ who: '阿栀' }, { who: '陆沉' }],
    shots: [{ number: 1, sees: ['阿栀', '陆沉'] }, { number: 2 }, { number: 3 }],
  });
  expect((await sharp(seen.image ?? Buffer.alloc(0)).metadata()).width).toBeGreaterThan(500);

  const done = await agent.use('save_previz', {
    stage: {
      ...{ sceneId: scene.id, version: 2, people: [{ who: '陆沉', x: 1.2 }] },
      shots: [
        { number: 1, actors: [{ who: '陆沉', pose: 'sit' }] },
        { number: 3, camera: { aims: ['阿栀', '陆沉'], angle: 175, distance: 4 } },
      ],
    },
  });
  expect(done.text).toContain('开场站位也跟着写了');
  expect(done.data).toMatchObject({ version: 3 });
  expect(done.data.notes).toEqual([
    expect.stringMatching(/^镜头 3 照得到阿栀站的地方，出场里没有写，所以图上没画/),
  ]);
  // 图上和 sees 是同样的人。加进出场之后，才说他和别的镜头左右反了。
  const third = ({ data }: typeof done) =>
    data.shots.find(({ number }: { number: number }) => number === 3);
  expect(third(done).sees).toEqual(['陆沉']);
  await me.saveShot(await me.readShot(shots[2].id), { cast });
  const listed = await agent.use('view_previz', { sceneId: scene.id });
  expect(third(listed).sees).toEqual(['陆沉', '阿栀']);
  expect(listed.data.notes).toEqual(['镜头 1 里阿栀在陆沉左边，镜头 3 里反了：机位过了轴线']);

  const now = await read(scene.id);
  // 只写了要改的，别的不变。
  expect(now.people[1]).toMatchObject({ characterId: b, x: 1.2, facing: 180 });
  expect(now.shots[0]?.actors).toEqual([{ characterId: b, pose: 'sit' }]);
  expect(now.shots[2]?.camera).toMatchObject({ angle: 175, distance: 4, lens: 50 });
  expect(await blockingOf(shots[0])).not.toBe('');

  const { activities } = await overview(work.id);
  expect(activities[0]).toMatchObject({
    summary: '摆了“第 1 场 · 旧站台 · 雨夜”的舞台',
    target: { page: 'stage', id: scene.id },
  });
  const undone = await me.send('POST', `/api/agent/activities/${activities[0]?.id}/undo`);
  expect([undone.statusCode, undone.body]).toEqual([200, expect.anything()]);
  expect(await blockingOf(shots[0])).toBe('');
  const back = await read(scene.id);
  expect(back).toMatchObject({ version: 4, note: '陆沉坐着，阿栀站着看他' });
  expect(back.shots[0]?.actors).toEqual([]);
  // 原来只写了“想怎么站”，改回去也还是没有摆过。
  expect(back.arranged).toBe(false);

  await agent.use('save_previz', {
    stage: { sceneId: scene.id, version: 4, people: [{ who: '阿栀', facing: 90 }] },
  });
  await save(scene.id, 5, { note: '算了，都站着' });
  const [latest] = (await overview(work.id)).activities;
  const late = await me.send('POST', `/api/agent/activities/${latest?.id}/undo`);
  expect([late.statusCode, late.body]).toEqual([409, expect.stringContaining('之后又摆过')]);
});

test('agent 写错了说明怎么办，什么都不存', async () => {
  const { scene, shots } = await tell();
  const stage = { sceneId: scene.id, version: 1 };
  const wrong: [object, string][] = [
    [{ stage: { ...stage, people: [{ who: '黑衣人' }] } }, '有：阿栀、陆沉'],
    [{ stage: { ...stage, shots: [{ number: 9 }] } }, '没有镜头 9，有：1、2、3'],
    [{ stage: { ...stage, version: 7 } }, '刚在别处改过'],
    [{ stage, shotId: shots[0].id }, '摆舞台只填 stage'],
    [{ code: 'x' }, '写白模填 shotId'],
  ];
  for (const [input, why] of wrong) {
    const { isError, text } = await agent.tryUse('save_previz', input);
    expect([isError, text]).toEqual([true, expect.stringContaining(why)]);
  }
  const both = await agent.tryUse('view_previz', { sceneId: scene.id, shotId: shots[0].id });
  expect(both.isError).toBe(true);
  expect((await read(scene.id)).version).toBe(1);
});

test('说明里的例子真的能用，能用的词都写在里面', async () => {
  const skill = '../../../plugins/green-fruit/skills/green-fruit-studio/references/stage.md';
  const guide = readFileSync(join(import.meta.dirname, skill), 'utf8');
  const { scene, shots, cast } = await tell();
  // 过肩的镜头，近处的人也要写进出场。
  await me.saveShot(shots[1], { cast });
  const [, example = ''] = /```json\n([\s\S]*?)```/.exec(guide) ?? [];
  const stage = { ...JSON.parse(example), sceneId: scene.id };
  const { data } = await agent.use('save_previz', { stage });
  expect(data.shots.map(({ sees }: { sees: string[] }) => sees)).toEqual([
    ['阿栀', '陆沉'],
    expect.arrayContaining(['阿栀', '陆沉']),
    ['陆沉'],
  ]);
  const words = [...STAGE_COLORS, ...STAGE_POSES, ...STAGE_ITEMS, 'joints'];
  expect(words.filter((word) => !new RegExp(`\\b${word}\\b`).test(guide))).toEqual([]);
});

const standingOf = async (sceneId: string): Promise<SegmentStanding[]> =>
  (await me.send('GET', `${urlOf(sceneId)}/standing`)).json();

test('站位靠什么告诉模型，照真的会发的说：空的、写了的、合成一段的、只发英文的、照白模的', async () => {
  const { scene, shots } = await tell();
  const [one, two, three] = shots;
  const plain = { blocking: '', opening: null, inEnglish: [] };
  expect(await standingOf(scene.id)).toEqual(
    shots.map(({ id }) => ({ ...plain, shotIds: [id], source: 'empty' })),
  );
  // 存一次舞台就写上了，和提示词里的是同一句。
  await save(scene.id, 1, nudge(await read(scene.id)));
  const blocking = await blockingOf(one);
  expect(blocking).not.toBe('');
  expect((await standingOf(scene.id))[0]).toEqual({
    ...{ shotIds: [one.id], source: 'text', inEnglish: [], blocking, opening: null },
  });

  // 合成一段的只说第一个镜头。
  const ids = [two, three].map(({ segment }) => segment.id);
  await me.post('/api/segments/regroup', { segments: ids, groups: [[two.id, three.id]] });
  expect((await standingOf(scene.id)).map(({ shotIds }) => shotIds)).toEqual([
    [one.id],
    [two.id, three.id],
  ]);

  for (const protocol of ['self_hosted_h3', 'self_hosted_magi']) {
    await me.post('/api/providers', {
      ...{ requestId: crypto.randomUUID(), name: protocol, protocol },
      ...{ auth: 'none', baseUrl: 'http://127.0.0.1:9' },
    });
  }
  // 看英文的模型，写齐了英文，中文的那一句就不发了。
  const pick = (videoModel: string, replaces: string | null) =>
    me.post(`/api/segments/${one.segment.id}/video-model`, { videoModel, replaces });
  const sourceOf = async () => {
    const { standing } = (
      await me.send('GET', `/api/segments/${one.segment.id}/preview`)
    ).json<OpenedSegmentPreview>();
    const [first] = await standingOf(scene.id);
    expect(standing).toBe(first?.source);
    return standing;
  };
  await pick('self-hosted-h3', null);
  expect(await sourceOf()).toBe('text');
  const writeEnglish = async () => {
    const now = await me.readShot(one.id);
    await me.saveShot(now, {
      english: {
        ...{ text: 'They look at each other.', sound: 'rain' },
        source: englishSourceOf(now, { time: now.scene.time, blocking: now.segment.blocking }),
      },
    });
  };
  await writeEnglish();
  expect(await sourceOf()).toBe('english');

  // 先写英文、站位空着：照英文，不是没有告诉。舞台再存也不补，补了英文就对不上，变回只发那一句中文。
  await write(one, '');
  expect(await sourceOf()).toBe('empty');
  await writeEnglish();
  expect(await sourceOf()).toBe('englishOnly');
  const before = await read(scene.id);
  const { kept } = await save(scene.id, before.version, nudge(before, 0.8));
  expect(kept).toContainEqual({ shots: [1], why: 'english' });
  expect(await sourceOf()).toBe('englishOnly');
  await write(one, '阿栀在左侧，朝右。');
  expect(await sourceOf()).toBe('text');

  // 有白模的：能照着拍的照白模，不能的仍然发那一句。
  await me.post(`/api/segments/${one.segment.id}/previz`, {
    ...{ requestId: crypto.randomUUID(), replaces: null },
    code: "person('阿栀', { at: [0, 0] }); camera(1, { look: [0, 1, 0], distance: 4 })",
  });
  expect(await sourceOf()).toBe('previz');
  await pick('self-hosted-magi-2', 'self-hosted-h3');
  expect(await sourceOf()).toBe('text');

  const missing = await me.send('GET', `${urlOf(crypto.randomUUID())}/standing`);
  expect(missing.statusCode).toBe(404);
});
