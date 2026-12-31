import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AgentOverview,
  type SavedStage,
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
  const { work, scene, shots, b } = await tell();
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
    '镜头 1 里阿栀在陆沉左边，镜头 3 里反了：机位过了轴线',
    expect.stringMatching(/^镜头 3 会拍到阿栀，出场里没有写/),
  ]);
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
  const { scene } = await tell();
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
