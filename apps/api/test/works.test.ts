import type { NewWorkInput, Work, WorkSummary } from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { settingsClient } from './support.ts';

let studio: Studio;
let admin: Awaited<ReturnType<Studio['signedIn']>>;
let member: Awaited<ReturnType<Studio['signedIn']>>;

beforeAll(async () => {
  studio = await startStudio();
  admin = await studio.signedIn('admin', 'admin');
  member = await studio.signedIn('member', 'member');
});
afterAll(() => studio.stop());

const content: Omit<NewWorkInput, 'requestId'> = {
  name: '青果',
  aspectRatio: '9:16',
  styleType: 'anime',
  styleDescription: '清爽的赛璐璐上色',
};

/** 每次调用都是一次新的新建请求。 */
const newInput = (overrides: object = {}) => ({
  requestId: crypto.randomUUID(),
  ...content,
  ...overrides,
});

async function newWork(overrides: Partial<NewWorkInput> = {}): Promise<Work> {
  const response = await admin.send('POST', '/api/works', { body: newInput(overrides) });
  expect(response.statusCode).toBe(201);
  return response.json();
}
/** 每次调用都是一次新的保存。 */
const change = (version: number, changes: object) => ({
  version,
  saveId: crypto.randomUUID(),
  ...changes,
});
const read = async (id: string): Promise<Work> =>
  (await member.send('GET', `/api/works/${id}`)).json();

test('成员可以新建、查看、列出和修改作品', async () => {
  const created = await member.send('POST', '/api/works', { body: newInput() });
  expect(created.statusCode).toBe(201);
  const work: Work = created.json();
  expect(work).toMatchObject({ ...content, budgetLimitCents: null, version: 1 });
  expect(await read(work.id)).toEqual(work);
  expect((await member.send('GET', '/api/works')).json()).toContainEqual(work);

  const changed = await member.send('PATCH', `/api/works/${work.id}`, {
    body: change(1, { name: '青果 第二稿' }),
  });
  expect(changed.json()).toMatchObject({ ...content, name: '青果 第二稿', version: 2 });
  expect(await read(work.id)).toEqual(changed.json());
});

test('画风类型能选三维动画，建好之后也能换；以前的动漫还是动漫', async () => {
  const work = await newWork({ styleType: 'anime_3d' });
  expect((await read(work.id)).styleType).toBe('anime_3d');
  const old = await newWork();
  const changed = await admin.send('PATCH', `/api/works/${old.id}`, {
    body: change(1, { styleType: 'anime_3d' }),
  });
  expect(changed.json()).toMatchObject({ styleType: 'anime_3d', version: 2 });
  expect((await newWork()).styleType).toBe('anime');
});

test('两人同时修改同一版本，只有一个成功，另一个得到冲突和最新内容', async () => {
  const work = await newWork();
  const responses = await Promise.all([
    admin.send('PATCH', `/api/works/${work.id}`, { body: change(1, { name: '甲的名称' }) }),
    member.send('PATCH', `/api/works/${work.id}`, { body: change(1, { name: '乙的名称' }) }),
  ]);
  expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
  const saved = responses.find((response) => response.statusCode === 200)?.json();
  const conflict = responses.find((response) => response.statusCode === 409)?.json();
  expect(conflict).toMatchObject({ error: 'version_conflict', latest: saved });
  expect(await read(work.id)).toEqual(saved);
});

test('返回产生当前版本的保存编号；同一次保存重复送到时，冲突里也能认出来', async () => {
  const requestId = crypto.randomUUID();
  const created = await admin.send('POST', '/api/works', { body: newInput({ requestId }) });
  const work: Work = created.json();
  expect(work.saveId).toBe(requestId);

  const mine = change(1, { name: '我的' });
  const url = `/api/works/${work.id}`;
  expect((await admin.send('PATCH', url, { body: mine })).json().saveId).toBe(mine.saveId);
  const repeated = await admin.send('PATCH', url, { body: mine });
  expect(repeated.statusCode).toBe(409);
  expect(repeated.json().latest).toMatchObject({ version: 2, saveId: mine.saveId });

  const theirs = change(2, { styleType: 'realistic' });
  await member.send('PATCH', url, { body: theirs });
  const later = await admin.send('PATCH', url, { body: mine });
  expect(later.json().latest).toMatchObject({ version: 3, saveId: theirs.saveId });
});

test('修改时必须带版本号和保存编号', async () => {
  const work = await newWork();
  for (const missing of ['version', 'saveId']) {
    const response = await admin.send('PATCH', `/api/works/${work.id}`, {
      body: { ...change(1, { name: '缺一项' }), [missing]: undefined },
    });
    expect(response.statusCode).toBe(400);
  }
  expect(await read(work.id)).toEqual(work);
});

test('画幅建好后不能改，管理员也不行', async () => {
  const work = await newWork();
  const response = await admin.send('PATCH', `/api/works/${work.id}`, {
    body: change(1, { name: '改画幅', aspectRatio: '16:9' }),
  });
  expect(response.statusCode).toBe(400);
  expect(await read(work.id)).toEqual(work);
});

test('只有管理员能设置、修改和清除预算上限', async () => {
  const created = await member.send('POST', '/api/works', {
    body: newInput({ budgetLimitCents: 100 }),
  });
  expect(created.statusCode).toBe(403);

  const work = await newWork({ budgetLimitCents: 37_500 });
  expect(work.budgetLimitCents).toBe(37_500);
  for (const budgetLimitCents of [99_999, null]) {
    const response = await member.send('PATCH', `/api/works/${work.id}`, {
      body: change(1, { name: '顺便改名', budgetLimitCents }),
    });
    expect([response.statusCode, response.json().error]).toEqual([403, 'forbidden']);
  }
  expect(await read(work.id)).toEqual(work);

  const raised = await admin.send('PATCH', `/api/works/${work.id}`, {
    body: change(1, { budgetLimitCents: 40_000 }),
  });
  expect(raised.json()).toMatchObject({ budgetLimitCents: 40_000, version: 2 });
  const cleared = await admin.send('PATCH', `/api/works/${work.id}`, {
    body: change(2, { budgetLimitCents: null }),
  });
  expect(cleared.json()).toMatchObject({ budgetLimitCents: null, version: 3 });
});

test('成员改其他内容时，已有的预算上限不变', async () => {
  const work = await newWork({ budgetLimitCents: 37_500 });
  const response = await member.send('PATCH', `/api/works/${work.id}`, {
    body: change(1, { styleDescription: '厚涂' }),
  });
  expect(response.json()).toMatchObject({ styleDescription: '厚涂', budgetLimitCents: 37_500 });
});

test.each([
  ['没有请求编号', { requestId: undefined }],
  ['名称为空', { name: '  ' }],
  ['名称含空字符', { name: '青\0果' }],
  ['画风描述含空字符', { styleDescription: '\0' }],
  ['画幅不在范围内', { aspectRatio: '1:1' }],
  ['画风类型不在范围内', { styleType: 'pixel' }],
  ['预算不是整数', { budgetLimitCents: 10.5 }],
  ['预算为负', { budgetLimitCents: -1 }],
  ['预算超出数据库范围', { budgetLimitCents: 2 ** 31 }],
  ['多出未知字段', { version: 5 }],
])('新建时拒绝无效内容：%s', async (_name, change) => {
  const response = await admin.send('POST', '/api/works', { body: newInput(change) });
  expect([response.statusCode, response.json().error]).toEqual([400, 'invalid_input']);
});

test.each([
  ['没有要改的内容', change(1, {})],
  ['版本号超出数据库范围', change(2 ** 40, { name: '改名' })],
  ['名称含空字符', change(1, { name: '\0' })],
])('修改时拒绝无效内容，版本号不变：%s', async (_name, body) => {
  const work = await newWork();
  const response = await admin.send('PATCH', `/api/works/${work.id}`, { body });
  expect([response.statusCode, response.json().error]).toEqual([400, 'invalid_input']);
  expect(await read(work.id)).toEqual(work);
});

test('同一个请求编号只建一部作品，同时重试也一样', async () => {
  const body = newInput({ name: '只建一部' });
  const responses = await Promise.all(
    Array.from({ length: 5 }, () => member.send('POST', '/api/works', { body })),
  );
  expect(responses.map((response) => response.statusCode).sort()).toEqual([
    200, 200, 200, 200, 201,
  ]);
  expect(new Set(responses.map((response) => response.json().id)).size).toBe(1);

  // 重试时返回已经建好的那一部，不用后来的内容覆盖它。
  const retried = await member.send('POST', '/api/works', { body: { ...body, name: '后来改的' } });
  expect([retried.statusCode, retried.json().name]).toEqual([200, '只建一部']);
  const works: Work[] = (await member.send('GET', '/api/works')).json();
  expect(works.filter(({ name }) => name === '只建一部' || name === '后来改的')).toHaveLength(1);
});

test('作品不存在时返回 404', async () => {
  const url = `/api/works/${crypto.randomUUID()}`;
  expect((await admin.send('GET', url)).statusCode).toBe(404);
  const response = await admin.send('PATCH', url, { body: change(1, { name: '没有' }) });
  expect(response.statusCode).toBe(404);
});

test('顶栏的摘要：集的先后、定稿进度和预算；停用的不算，没有造型的角色也算没做好', async () => {
  const me = settingsClient(member);
  const work = await newWork({ name: '摘要', budgetLimitCents: 30_000 });
  const summary = async (): Promise<WorkSummary> =>
    (await member.send('GET', `/api/works/${work.id}/summary`)).json();
  const none = { reservedCents: 0, settledCents: 0 };
  expect(await summary()).toEqual({
    work: { id: work.id, name: '摘要', kind: 'series' },
    archived: null,
    episodes: [],
    references: { approved: 0, total: 0 },
    voices: { missing: 0, shots: 0 },
    scripts: [],
    budget: { limitCents: 30_000, spending: { simulated: none, real: none } },
    active: null,
  });

  const first = await me.newEpisode(work.id, '重逢');
  const second = await me.newEpisode(work.id);
  const character = await me.newCharacter(work.id);
  expect((await summary()).references).toEqual({ approved: 0, total: 1 });
  await me.approve(await me.readyLook(character.id));
  const location = await me.newLocation(work.id);
  expect(await summary()).toMatchObject({
    episodes: [
      { id: first.id, title: '重逢' },
      { id: second.id, title: '' },
    ],
    references: { approved: 1, total: 2 },
  });
  await member.send('POST', `/api/locations/${location.id}/disable`);
  expect((await summary()).references).toEqual({ approved: 1, total: 1 });
  await member.send('POST', `/api/characters/${character.id}/disable`);
  expect((await summary()).references).toEqual({ approved: 0, total: 0 });

  const unknown = await member.send('GET', `/api/works/${crypto.randomUUID()}/summary`);
  expect(unknown.statusCode).toBe(404);
});

test('更新之前打开的页面少发或多发了字段，提示刷新；填错的照样说明错在哪里', async () => {
  const send = async (body: object) => {
    const response = await admin.send('POST', '/api/works', { body });
    return [response.statusCode, response.json().message];
  };
  const old = [400, 'studio 更新过，这个页面还是旧的，这次没有执行。请刷新页面再试'];
  expect(await send(newInput({ title: '以前的字段' }))).toEqual(old);
  expect(await send(newInput({ requestId: undefined }))).toEqual(old);

  for (const wrong of [{ name: '' }, { styleType: undefined }]) {
    const [status, message] = await send(newInput(wrong));
    expect(status).toBe(400);
    expect(message).not.toContain('刷新');
  }
});
