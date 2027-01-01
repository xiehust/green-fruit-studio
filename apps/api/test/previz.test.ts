import type { AgentOverview, SegmentPreviz, Shot } from '@green-fruit/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { type AgentClient, connectAgent } from '../../../test/support/agent.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { cleanMedia } from '../src/clean-media.ts';
import { settingsClient } from './support.ts';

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

const CODE = `const a = person('阿栀', { at: [-2, 0] })
a.run([0, 2], [1, 0])
a.jump([2, 3], [2, 0], { up: 0.8 })
camera(1, { look: a, height: 1.2 })
beat([0, 2], '阿栀往前跑')`;
const read = async (shot: Shot): Promise<SegmentPreviz> =>
  (await me.send('GET', `/api/segments/${shot.segment.id}/previz`)).json();
const save = (shot: Shot, code: string, replaces: string | null, requestId = crypto.randomUUID()) =>
  me.send('POST', `/api/segments/${shot.segment.id}/previz`, {
    body: { requestId, code, replaces },
  });
const choose = (shot: Shot, previzId: string | null, replaces: string | null) =>
  me.send('POST', `/api/segments/${shot.segment.id}/previz/choice`, {
    body: { previzId, replaces },
  });
const overview = async (workId: string): Promise<AgentOverview> =>
  (await me.send('GET', `/api/agent?workId=${workId}`)).json();

test('agent 写一份，看得到拼图，只改一个数就是新的一版；主人能换回去、去掉，也能改回去', async () => {
  const { work, shot } = await me.newStory();
  await me.newCharacter(work.id);
  const empty = await agent.use('view_previz', { shotId: shot.id });
  expect([empty.text, empty.data.seconds]).toEqual([expect.stringContaining('还没有白模'), 5]);

  const first = await agent.use('save_previz', { shotId: shot.id, code: CODE });
  expect(first.data).toMatchObject({ version: 1 });
  const { width = 0, height = 0 } = await sharp(first.image ?? Buffer.alloc(0)).metadata();
  // 每一行上面多出来的是写着几秒的那一条。
  expect(width).toBe(4 * 256 + 5 * 8);
  const strips = height - (3 * 448 + 2 * 8 + 2 * 24);
  expect(strips).toBeGreaterThan(3 * 30);
  expect(strips).toBeLessThan(3 * 60);
  // 拼图不留在记录里。
  const [row] = await studio.db
    .selectFrom('agent_activities')
    .select('answer')
    .where('tool', '=', 'save_previz')
    .execute();
  expect(row?.answer.length).toBeLessThan(3000);

  const edits = [{ from: 'up: 0.8', to: 'up: 1.6' }];
  expect((await agent.use('save_previz', { shotId: shot.id, edits })).data.version).toBe(2);
  const seen = await agent.use('view_previz', { shotId: shot.id, times: [2.5] });
  expect(seen.data).toMatchObject({
    version: 2,
    versions: [2, 1],
    code: CODE.replace('0.8', '1.6'),
  });
  expect(seen.text).toContain('第 1 行 2.5 秒');
  // 换个角度检查，不用改镜头。从外面看的总是横的。
  const above = await agent.use('view_previz', { shotId: shot.id, times: [1, 2], side: 'top' });
  expect(above.text).toContain('蓝色的盒子是镜头');
  expect(await sharp(above.image ?? Buffer.alloc(0)).metadata()).toMatchObject({
    width: 2 * 448 + 3 * 8,
  });

  // 主人换回第一版，再去掉。
  const { current, versions } = await read(shot);
  const old = versions[1]?.id ?? '';
  expect((await choose(shot, old, current?.id ?? '')).json()).toMatchObject({
    current: { number: 1, beats: [{ startMs: 0, endMs: 2000, text: '阿栀往前跑' }] },
  });
  // 看到的已经不是现在的，不动。
  expect((await choose(shot, null, current?.id ?? '')).statusCode).toBe(409);
  expect((await choose(shot, null, old)).json()).toMatchObject({ current: null });
  expect((await agent.use('save_previz', { shotId: shot.id, version: 2 })).data.version).toBe(2);

  const { activities } = await overview(work.id);
  expect(activities.slice(0, 3).map(({ summary }) => summary)).toEqual([
    '镜头 1 的白模换回第 2 版',
    '镜头 1 的白模改了一版',
    '镜头 1 写了白模',
  ]);
  expect(activities[0]?.target).toEqual({ page: 'previz', shotId: shot.id });
  const undone = await me.send('POST', `/api/agent/activities/${activities[0]?.id}/undo`);
  expect(undone.statusCode).toBe(200);
  expect((await read(shot)).current).toBeNull();
  // 之后又换过的，不硬改回去。
  const late = await me.send('POST', `/api/agent/activities/${activities[1]?.id}/undo`);
  expect([late.statusCode, late.body]).toEqual([409, expect.stringContaining('没有改回去')]);
});

test('代码有问题时带着行号说明，什么都不存；改的地方找不到或者不止一处也说明', async () => {
  const { shot } = await me.newStory();
  const broken = await agent.tryUse('save_previz', {
    shotId: shot.id,
    code: "const a = person('甲')\na.fly([0, 9], [1, 0])",
  });
  expect([broken.isError, broken.text]).toEqual([true, expect.stringContaining('第 2 行：fly')]);
  expect(await read(shot)).toMatchObject({ current: null, versions: [] });

  await agent.use('save_previz', { shotId: shot.id, code: CODE });
  for (const [from, why] of [
    ['up: 9', '里没有'],
    ['0', '写一点'],
  ]) {
    const { isError, text } = await agent.tryUse('save_previz', {
      shotId: shot.id,
      edits: [{ from, to: '1' }],
    });
    expect([isError, text]).toEqual([true, expect.stringContaining(why ?? '')]);
  }
  const both = await agent.tryUse('save_previz', { shotId: shot.id, code: CODE, version: 1 });
  expect(both.isError).toBe(true);
});

test('认得出小人是作品里的哪个角色，别名也认；认不出的告诉 agent', async () => {
  const { work, shot } = await me.newStory();
  const character = await me.newCharacter(work.id);
  await me.send('PATCH', `/api/characters/${character.id}`, {
    body: { version: 1, saveId: crypto.randomUUID(), aliases: ['小栀'] },
  });
  const code = `person('${character.name}'); person('小栀', { at: [1, 0] }); person('路人', { at: [2, 0] })
camera(1, { look: [1, 1, 0] })`;
  const said = await agent.use('save_previz', { shotId: shot.id, code });
  expect(said.data.unknown).toEqual(['路人']);
  expect((await read(shot)).current?.people).toEqual([
    { name: character.name, color: 'orange', characterId: character.id },
    { name: '小栀', color: 'white', characterId: character.id },
    { name: '路人', color: 'blue', characterId: null },
  ]);
});

test('做好之后改了时长、切镜或者分法，写明对不上；段拆开再合上，白模还在', async () => {
  const { scene, shot } = await me.newStory();
  const next = await me.newShot(scene.id);
  const regroup = (segments: string[], groups: string[][]) =>
    me.send('POST', '/api/segments/regroup', { body: { segments, groups } });
  await regroup([shot.segment.id, next.segment.id], [[shot.id, next.id]]);
  const merged = await me.readShot(shot.id);
  const two = `${CODE}\ncamera(2, { look: [2, 1, 0] })`;
  expect((await save(merged, two, null)).json()).toMatchObject({
    current: { number: 1, shots: [{ endMs: 5000 }, { startMs: 5000, endMs: 10_000 }] },
    mismatch: '',
  });
  const longer = await me.saveShot(merged, { durationMs: 4000 });
  expect((await read(longer)).mismatch).toBe('白模是 10 秒，这一段现在是 9 秒');
  await me.saveShot(await me.readShot(next.id), { durationMs: 6000 });
  expect((await read(longer)).mismatch).toContain('切镜的时间变过');

  await regroup([merged.segment.id], [[shot.id], [next.id]]);
  const alone = await me.readShot(shot.id);
  expect((await read(alone)).current).toBeNull();
  // 不再用的段，不能再往上写。
  expect((await save(merged, two, null)).statusCode).toBe(409);
  const parts = [alone.segment.id, (await me.readShot(next.id)).segment.id];
  await regroup(parts, [[shot.id, next.id]]);
  expect((await read(await me.readShot(shot.id))).current?.number).toBe(1);
});

test('同一个请求发两次只存一版；两边同时存，后到的不会悄悄盖掉', async () => {
  const { shot } = await me.newStory();
  const requestId = crypto.randomUUID();
  const twice = [await save(shot, CODE, null, requestId), await save(shot, CODE, null, requestId)];
  expect(twice.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
  expect((await read(shot)).versions).toHaveLength(1);
  const id = (await read(shot)).current?.id ?? '';
  const both = await Promise.all([save(shot, CODE, id), save(shot, `${CODE}\n`, id)]);
  expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
  expect((await read(shot)).versions).toHaveLength(2);
});

test('让它停下时，正在算的和排着的白模马上停，什么都没有存；别的页面照常能用', async () => {
  const stuck = 'Array.prototype.indexOf.call({ length: 2 ** 53 - 1 }, 1)';
  const stories = await Promise.all(Array.from({ length: 12 }, () => me.newStory()));
  const saving = stories.map(({ shot }) =>
    agent.tryUse('save_previz', { shotId: shot.id, code: stuck }),
  );
  // 排不下的马上退回，不占着数据库的连接。
  const isBusy = ({ text }: { text: string }) => text.includes('太多了');
  expect((await Promise.race(saving)).text).toContain('太多了');
  const started = performance.now();
  const home = await me.send('GET', '/api/home?monthStart=2026-12-01T00:00:00.000Z');
  expect(home.statusCode).toBe(200);
  expect((await me.send('POST', '/api/agent/stop')).statusCode).toBeLessThan(300);
  expect(performance.now() - started).toBeLessThan(5000);
  const said = await Promise.all(saving);
  // 机器忙时，有的还没有轮到排队就已经停下了。
  expect(said.filter(isBusy).length).toBeLessThanOrEqual(7);
  for (const { isError, text } of said.filter((one) => !isBusy(one))) {
    expect([isError, text]).toEqual([true, expect.stringContaining('让你停下了')]);
  }
  const [story] = stories;
  if (!story) throw new Error('没有作品');
  expect(await read(story.shot)).toMatchObject({ current: null, versions: [] });
  await me.send('POST', '/api/agent/resume');
  await agent.use('save_previz', { shotId: story.shot.id, code: CODE });
});

test('清理文件时不碰白模；首页知道刚做过它', async () => {
  const { work, shot } = await me.newStory();
  await save(shot, CODE, null);
  const later = new Date(Date.now() + 48 * 60 * 60 * 1000);
  await cleanMedia(studio.db, studio.media, { remove: true, now: later });
  const { current } = await read(shot);
  const file = await me.send('GET', `/api/media/${current?.trackId}`);
  expect([file.statusCode, file.headers['content-type']]).toEqual([200, 'application/x-previz']);
  const home = await me.send('GET', '/api/home?monthStart=2026-12-01T00:00:00.000Z');
  expect(home.json().works[0].id).toBe(work.id);
  // 视频还没有画好时说明。
  const video = await me.send('GET', `/api/previzes/${current?.id}/video`);
  expect([video.statusCode, video.json().message]).toEqual([
    409,
    expect.stringContaining('还在画'),
  ]);
});
