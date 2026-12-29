import type { Character, Reference, Voice } from '@green-fruit/shared';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { change, settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;

beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('member', 'member'));
});
afterAll(() => studio.stop());

test('新建、查看和修改角色、造型、地点', async () => {
  const work = await me.newWork();
  const character = await me.newCharacter(work.id, '阿栀');
  expect(character).toMatchObject({ name: '阿栀', voiceId: null, version: 1, looks: [] });
  const look = await me.newLook(character.id, '校服');
  const location = await me.newLocation(work.id, '旧站台');

  const changed = await me.send('PATCH', `/api/characters/${character.id}`, {
    body: change(1, { appearance: '短发' }),
  });
  expect(changed.json()).toMatchObject({ name: '阿栀', appearance: '短发', version: 2 });
  await me.send('PATCH', `/api/looks/${look.id}`, { body: change(1, { name: '雨衣' }) });
  await me.send('PATCH', `/api/locations/${location.id}`, {
    body: change(1, { description: '夜晚' }),
  });
  expect(await me.read(look)).toMatchObject({
    name: '雨衣',
    description: '白衬衫',
    characterName: '阿栀',
    characterAppearance: '短发',
    version: 2,
  });
  expect(await me.overview(work.id)).toMatchObject({
    work: { id: work.id, name: '青果' },
    characters: [{ name: '阿栀', appearance: '短发', looks: [{ name: '雨衣', status: 'none' }] }],
    locations: [{ name: '旧站台', status: 'none', missing: ['wide'], imageId: null }],
  });
  // 列表里的图：造型优先用脸部特写，还没有时用已有的。
  const imageOf = async () => (await me.overview(work.id)).characters[0]?.looks[0]?.imageId;
  const front = await me.upload(look, 'front');
  expect(await imageOf()).toBe(front.images[0]?.id);
  const face = await me.upload(look, 'face');
  expect(await imageOf()).toBe(face.images.find(({ purpose }) => purpose === 'face')?.id);
  expect(await me.read(location)).toMatchObject({ description: '夜晚', version: 2 });
});

test('名称在同一范围内不能重复，不同范围可以', async () => {
  const [work, other] = [await me.newWork(), await me.newWork()];
  const character = await me.newCharacter(work.id, '陆沉');
  const second = await me.newCharacter(work.id, '林晚');
  await me.newLook(character.id, '西装');
  await me.newLocation(work.id, '天台');

  const attempts: [string, object][] = [
    [`/api/works/${work.id}/characters`, { name: ' 陆沉 ', appearance: '' }],
    [`/api/characters/${character.id}/looks`, { name: '西装', description: '' }],
    [`/api/works/${work.id}/locations`, { name: '天台', description: '' }],
  ];
  for (const [url, input] of attempts) {
    const body = { requestId: crypto.randomUUID(), ...input };
    const response = await me.send('POST', url, { body });
    expect([response.statusCode, response.json().error]).toEqual([409, 'name_taken']);
  }
  const renamed = await me.send('PATCH', `/api/characters/${second.id}`, {
    body: change(1, { name: '陆沉' }),
  });
  expect([renamed.statusCode, renamed.json().error]).toEqual([409, 'name_taken']);

  await me.newCharacter(other.id, '陆沉');
  await me.newLocation(other.id, '天台');
  await me.newLook(second.id, '西装');
});

test('别名和别的角色的称呼、别名都不能重复，提示撞上了谁的哪一个；不同作品可以', async () => {
  const [work, other] = [await me.newWork(), await me.newWork()];
  const rain = await me.newCharacter(work.id, '林小雨');
  const calm = await me.newCharacter(work.id, '陆沉');
  const save = (id: string, version: number, changes: object) =>
    me.send('PATCH', `/api/characters/${id}`, { body: change(version, changes) });
  expect((await save(rain.id, 1, { aliases: ['小雨', '小林'] })).json()).toMatchObject({
    aliases: ['小雨', '小林'],
    version: 2,
  });

  const newOne = { requestId: crypto.randomUUID(), name: '小雨', appearance: '' };
  const attempts = [
    [await save(calm.id, 1, { aliases: ['阿沉', '小雨'] }), '“小雨”已经是角色“林小雨”的别名'],
    [await save(calm.id, 1, { aliases: ['林小雨'] }), '“林小雨”已经是角色“林小雨”的称呼'],
    [await save(calm.id, 1, { name: '小林' }), '“小林”已经是角色“林小雨”的别名'],
    [await save(rain.id, 2, { aliases: ['陆沉'] }), '“陆沉”已经是角色“陆沉”的称呼'],
    [
      await me.send('POST', `/api/works/${work.id}/characters`, { body: newOne }),
      '“小雨”已经是角色“林小雨”的别名',
    ],
  ] as const;
  for (const [response, reason] of attempts) {
    expect([response.statusCode, response.json().error]).toEqual([409, 'name_taken']);
    expect(response.json().message).toContain(reason);
  }
  // 失败的修改没有留下一半。
  expect((await me.overview(work.id)).characters).toMatchObject([
    { name: '林小雨', aliases: ['小雨', '小林'], version: 2 },
    { name: '陆沉', aliases: [], version: 1 },
  ]);

  await me.newCharacter(other.id, '小雨');
  // 不再用的别名可以给别人；自己的别名可以改成称呼。
  expect((await save(rain.id, 2, { aliases: ['小雨'] })).statusCode).toBe(200);
  expect((await save(calm.id, 1, { aliases: ['小林'] })).statusCode).toBe(200);
  expect((await save(rain.id, 3, { name: '小雨' })).json()).toMatchObject({ name: '小雨' });
  await me.send('DELETE', `/api/characters/${rain.id}`);
  await me.newCharacter(work.id, '小雨');
});

test('两人同时把同一个别名给不同的角色，只有一个成功', async () => {
  const work = await me.newWork();
  for (const alias of ['甲', '乙', '丙', '丁']) {
    const pair = [
      await me.newCharacter(work.id, `${alias}一`),
      await me.newCharacter(work.id, `${alias}二`),
    ];
    const responses = await Promise.all(
      pair.map(({ id }) =>
        me.send('PATCH', `/api/characters/${id}`, { body: change(1, { aliases: [alias] }) }),
      ),
    );
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
  }
});

test('改别名不影响定稿', async () => {
  const character = await me.newCharacter((await me.newWork()).id);
  const look = await me.approve(await me.readyLook(character.id));
  await me.send('PATCH', `/api/characters/${character.id}`, {
    body: change(1, { aliases: ['小栀'] }),
  });
  expect(await me.read(look)).toMatchObject({ status: 'approved', approved: look.approved });
});

test.each([
  ['空的', ['']],
  ['重复', ['小雨', ' 小雨 ']],
  ['含有分隔符', ['小雨、小林']],
  ['太多', Array.from({ length: 11 }, (_, index) => `别名${index}`)],
  ['太长', ['长'.repeat(51)]],
])('拒绝无效的别名：%s', async (_name, aliases) => {
  const character = await me.newCharacter((await me.newWork()).id);
  const response = await me.send('PATCH', `/api/characters/${character.id}`, {
    body: change(1, { aliases }),
  });
  expect([response.statusCode, response.json().error]).toEqual([400, 'invalid_input']);
});

test('同一个请求编号只建一个，同时重试也一样', async () => {
  const work = await me.newWork();
  const character = await me.newCharacter(work.id);
  const attempts: [string, object][] = [
    [`/api/works/${work.id}/characters`, { name: '只此一人', appearance: '' }],
    [`/api/characters/${character.id}/looks`, { name: '只此一套', description: '' }],
    [`/api/works/${work.id}/locations`, { name: '只此一处', description: '' }],
  ];
  for (const [url, input] of attempts) {
    const body = { requestId: crypto.randomUUID(), ...input };
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => me.send('POST', url, { body })),
    );
    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 200, 200, 200, 201,
    ]);
    expect(new Set(responses.map((response) => response.json().id)).size).toBe(1);
  }
});

test('两人同时改同一版本，只有一个成功，另一个得到最新内容', async () => {
  const work = await me.newWork();
  const character = await me.newCharacter(work.id);
  const look = await me.newLook(character.id);
  for (const url of [`/api/characters/${character.id}`, `/api/looks/${look.id}`]) {
    const responses = await Promise.all(
      ['甲', '乙'].map((name) => me.send('PATCH', url, { body: change(1, { name }) })),
    );
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    const saved = responses.find((response) => response.statusCode === 200)?.json();
    const conflict = responses.find((response) => response.statusCode === 409)?.json();
    expect(conflict).toMatchObject({ error: 'version_conflict', latest: saved });
  }
});

test('返回产生当前版本的保存编号；停用、换图和定稿不改版本和编号', async () => {
  const work = await me.newWork();
  const character = await me.newCharacter(work.id);
  const look = await me.newLook(character.id);
  const location = await me.newLocation(work.id);
  for (const url of [
    `/api/characters/${character.id}`,
    `/api/looks/${look.id}`,
    `/api/locations/${location.id}`,
  ]) {
    const mine = change(1, { name: '我的' });
    expect((await me.send('PATCH', url, { body: mine })).json().saveId).toBe(mine.saveId);
    // 没收到回答后重试：冲突里能认出是自己存的。
    const repeated = await me.send('PATCH', url, { body: mine });
    expect(repeated.json().latest).toMatchObject({ version: 2, saveId: mine.saveId });

    await me.send('POST', `${url}/disable`);
    const restored = (await me.send('POST', `${url}/restore`)).json();
    expect(restored).toMatchObject({ version: 2, saveId: mine.saveId });
    const missing = { ...change(2, { name: '缺编号' }), saveId: undefined };
    expect((await me.send('PATCH', url, { body: missing })).statusCode).toBe(400);
  }
  const before = await me.read(location);
  const { version, saveId } = await me.approve(await me.upload(location, 'wide'));
  expect({ version, saveId }).toEqual({ version: before.version, saveId: before.saveId });
});

test('音色从列表里选，也可以不选；列表标明是模拟的', async () => {
  const voices: Voice[] = (await me.send('GET', '/api/voices')).json();
  expect(voices.length).toBeGreaterThan(1);
  expect(voices.every((voice) => voice.simulated)).toBe(true);

  const character = await me.newCharacter((await me.newWork()).id);
  const url = `/api/characters/${character.id}`;
  const voiceId = voices[0]?.id;
  const chosen = await me.send('PATCH', url, { body: change(1, { voiceId }) });
  expect(chosen.json()).toMatchObject({ voiceId, name: '阿栀' });
  const unknown = await me.send('PATCH', url, { body: change(2, { voiceId: 'no-such-voice' }) });
  expect(unknown.statusCode).toBe(400);
  const cleared = await me.send('PATCH', url, { body: change(2, { voiceId: null }) });
  expect(cleared.json()).toMatchObject({ voiceId: null, version: 3 });
});

test('没有定稿的可以删除，造型和参考图一起删掉', async () => {
  const work = await me.newWork();
  const character = await me.newCharacter(work.id);
  await me.readyLook(character.id);
  const location = await me.newLocation(work.id);

  const url = `/api/characters/${character.id}`;
  expect((await me.send('DELETE', url)).statusCode).toBe(204);
  expect((await me.send('DELETE', url)).statusCode).toBe(404);
  expect((await me.send('DELETE', `/api/locations/${location.id}`)).statusCode).toBe(204);
  expect(await me.overview(work.id)).toMatchObject({ characters: [], locations: [] });
});

test('有定稿的造型、地点和所属角色都不能删除，只能停用；停用后定稿还在，可以恢复', async () => {
  const work = await me.newWork();
  const character = await me.newCharacter(work.id);
  const look = await me.approve(await me.readyLook(character.id));
  const location = await me.newLocation(work.id);
  const approvedLocation = await me.approve(await me.upload(location, 'wide'));

  for (const url of [
    `/api/characters/${character.id}`,
    `/api/looks/${look.id}`,
    `/api/locations/${location.id}`,
  ]) {
    const deleted = await me.send('DELETE', url);
    expect([deleted.statusCode, deleted.json().error]).toEqual([409, 'has_approved']);
    const disabled: Character | Reference = (await me.send('POST', `${url}/disable`)).json();
    expect(disabled.disabledAt).not.toBeNull();
    const again: Character | Reference = (await me.send('POST', `${url}/disable`)).json();
    expect(again.disabledAt).toBe(disabled.disabledAt);
  }
  expect(await me.read(look)).toMatchObject({ status: 'approved', approved: look.approved });

  for (const url of [
    `/api/characters/${character.id}`,
    `/api/looks/${look.id}`,
    `/api/locations/${location.id}`,
  ]) {
    expect((await me.send('POST', `${url}/restore`)).json().disabledAt).toBeNull();
  }
  expect(await me.read(look)).toEqual(look);
  expect(await me.read(location)).toEqual(approvedLocation);
});

test.each([
  ['名称为空', { name: ' ', appearance: '' }],
  ['名称含空字符', { name: '\0', appearance: '' }],
  ['没有外貌字段', { name: '甲' }],
  ['外貌太长', { name: '甲', appearance: '长'.repeat(2001) }],
  ['指定别的作品', { name: '甲', appearance: '', workId: crypto.randomUUID() }],
])('新建角色时拒绝无效内容：%s', async (_name, input) => {
  const work = await me.newWork();
  const response = await me.send('POST', `/api/works/${work.id}/characters`, {
    body: { requestId: crypto.randomUUID(), ...input },
  });
  expect([response.statusCode, response.json().error]).toEqual([400, 'invalid_input']);
});

test('新建造型时角色刚好被删掉，返回 404', async () => {
  const character = await me.newCharacter((await me.newWork()).id);
  const body = { requestId: crypto.randomUUID(), name: '校服', description: '' };
  const response = await studio.db.transaction().execute(async (trx) => {
    // 已经删除但还没提交：这时读得到角色，写造型则要等这个事务结束。
    await trx.deleteFrom('characters').where('id', '=', character.id).execute();
    const pending = me.send('POST', `/api/characters/${character.id}/looks`, { body });
    await expect
      .poll(async () => {
        const waiting = await sql`select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`.execute(studio.db);
        return waiting.rows.length;
      })
      .toBe(1);
    return { pending };
  });
  const created = await response.pending;
  expect([created.statusCode, created.json().error]).toEqual([404, 'not_found']);
});

test('不存在时返回 404', async () => {
  const id = crypto.randomUUID();
  const body = { requestId: crypto.randomUUID(), name: '甲', description: '' };
  const { statusCode } = await me.send('POST', `/api/characters/${id}/looks`, { body });
  expect(statusCode).toBe(404);
  for (const table of ['characters', 'looks', 'locations']) {
    const url = `/api/${table}/${id}`;
    const changes = change(1, { name: '甲' });
    expect((await me.send('GET', url)).statusCode).toBe(404);
    expect((await me.send('PATCH', url, { body: changes })).statusCode).toBe(404);
    expect((await me.send('POST', `${url}/disable`)).statusCode).toBe(404);
  }
});
