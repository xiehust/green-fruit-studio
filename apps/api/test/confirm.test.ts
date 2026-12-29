import {
  type Breakdown,
  groupSegments,
  linesOf,
  SAMPLE_SCRIPT,
  shotsOf,
} from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  runBreakdowns,
  type ScriptClient,
  scriptClient,
} from '../../../test/support/script-client.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { change, settingsClient } from './support.ts';

let studio: Studio;
let me: ScriptClient;
let settings: ReturnType<typeof settingsClient>;
beforeAll(async () => {
  studio = await startStudio();
  const client = await studio.signedIn('owner', 'admin');
  me = scriptClient(client);
  settings = settingsClient(client);
});
afterAll(() => studio.stop());

async function draftOf(workId: string, text: string = SAMPLE_SCRIPT.text) {
  const { episodes } = await me.paste(workId, text);
  const ids = episodes.map((episode) => episode.id);
  await me.submit(workId, ids);
  await runBreakdowns(studio);
  return me.latest(ids[0] ?? '');
}

/** 作品的全部正式数据，用来确认什么都没有写，或者原来的都没有变。 */
async function formalData(workId: string) {
  const read = async (
    table:
      | 'episodes'
      | 'scenes'
      | 'segments'
      | 'shots'
      | 'lines'
      | 'characters'
      | 'looks'
      | 'locations',
  ) =>
    studio.db.selectFrom(table).selectAll().where('work_id', '=', workId).orderBy('id').execute();
  const cast = await studio.db
    .selectFrom('shot_cast')
    .selectAll()
    .where('work_id', '=', workId)
    .orderBy('shot_id')
    .orderBy('position')
    .execute();
  const { last_shot_number } = await studio.db
    .selectFrom('works')
    .select('last_shot_number')
    .where('id', '=', workId)
    .executeTakeFirstOrThrow();
  return {
    episodes: await read('episodes'),
    scenes: await read('scenes'),
    segments: await read('segments'),
    shots: await read('shots'),
    lines: await read('lines'),
    characters: await read('characters'),
    looks: await read('looks'),
    locations: await read('locations'),
    cast,
    last_shot_number,
  };
}
const countsOf = async (workId: string) =>
  Object.fromEntries(
    Object.entries(await formalData(workId)).map(([key, rows]) => [
      key,
      Array.isArray(rows) ? rows.length : rows,
    ]),
  );
const NOTHING = {
  episodes: 0,
  scenes: 0,
  segments: 0,
  shots: 0,
  lines: 0,
  characters: 0,
  looks: 0,
  locations: 0,
  cast: 0,
  last_shot_number: 0,
};

test('确认之后建好集、场、镜头、台词、角色、默认造型和地点，并记下对应的原文', async () => {
  const work = await me.newWork();
  const seen = await draftOf(work.id);
  const maybe = seen.issues.find((issue) => issue.code === 'maybe_alias')?.options[0];
  if (!maybe || !('operations' in maybe)) throw new Error('没有问“小栀”');
  const draft = await me.edit(seen, ...maybe.operations);
  expect(await countsOf(work.id)).toEqual(NOTHING);

  const episode = await me.confirm(draft);
  expect(episode).toMatchObject({ title: '重逢', order: 1 });
  expect(episode.scenes.map((scene) => [scene.location.name, scene.time])).toEqual([
    ['旧站台', '夜，外景'],
    ['末班车厢', '夜，内景'],
    ['医院天台', '清晨，外景'],
  ]);
  const shots = shotsOf(draft.content);
  const formal = episode.scenes.flatMap((scene) => scene.shots);
  expect(
    formal.map(({ number, durationMs, size, action }) => ({ number, durationMs, size, action })),
  ).toEqual(
    shots.map(({ durationMs, size, action }, index) => ({
      number: index + 1,
      durationMs,
      size,
      action,
    })),
  );

  const { characters, locations } = await settings.overview(work.id);
  expect(characters.map(({ name, aliases, looks }) => [name, aliases, looks])).toMatchObject([
    ['阿栀', ['小栀'], [{ name: '默认造型', status: 'none' }]],
    ['陆沉', [], [{ name: '默认造型', status: 'none' }]],
  ]);
  expect(locations.map(({ name, status }) => [name, status])).toEqual([
    ['旧站台', 'none'],
    ['末班车厢', 'none'],
    ['医院天台', 'none'],
  ]);

  // 每个镜头、每句台词都能找回原文。
  for (const [index, shot] of shots.entries()) {
    const { id = '' } = formal[index] ?? {};
    const source = await studio.db
      .selectFrom('shot_sources')
      .selectAll()
      .where('shot_id', '=', id)
      .executeTakeFirstOrThrow();
    expect(source).toMatchObject({ breakdown_id: draft.id, paragraphs: shot.paragraphs });
    const { lines, cast } = await settings.readShot(id);
    expect(cast).toHaveLength(shot.cast.length);
    expect(source.lines.map((line) => line.lineId)).toEqual(lines.map((line) => line.id));
    for (const [at, { paragraph, start, end }] of source.lines.entries()) {
      expect(draft.paragraphs[paragraph - 1]?.slice(start, end)).toBe(lines[at]?.text);
    }
  }
  // 够长的镜头各自一段，太短的和相邻的合成一段，每段至少 4 秒。
  const data = await formalData(work.id);
  for (const segment of data.segments) {
    const own = data.shots.filter((shot) => shot.segment_id === segment.id);
    expect(own.reduce((sum, shot) => sum + shot.duration_ms, 0)).toBeGreaterThanOrEqual(4000);
  }
  expect(data.segments.length).toBeLessThan(data.shots.length);

  // 确认之后拆分稿不能再改。
  const confirmed = await me.readBreakdown(draft.id);
  expect(confirmed.confirmed).toMatchObject({ episodeId: episode.id, by: 'owner' });
  expect(confirmed.issues).toEqual([]);
  const edit = await me.tryEdit(confirmed, { type: 'edit_title', title: '再改' });
  expect([edit.statusCode, edit.json().error]).toEqual([409, 'already_confirmed']);
});

test('重复提交和同时提交，都只建一集', async () => {
  const work = await me.newWork();
  const draft = await draftOf(work.id);
  const requestId = crypto.randomUUID();
  const responses = await Promise.all([
    me.tryConfirm(draft, { requestId }),
    me.tryConfirm(draft, { requestId }),
    me.tryConfirm(draft),
    me.tryConfirm(draft),
    me.tryConfirm(draft, { again: true }),
  ]);
  expect(responses.map((response) => response.statusCode).sort()).toEqual([
    200, 200, 200, 200, 201,
  ]);
  expect(new Set(responses.map((response) => response.json().id)).size).toBe(1);
  const counts = await countsOf(work.id);
  expect(counts).toMatchObject({ episodes: 1, scenes: 3, shots: shotsOf(draft.content).length });
  expect((await me.tryConfirm(draft, { requestId })).statusCode).toBe(200);
  expect(await countsOf(work.id)).toEqual(counts);
});

test('两集同时确认：角色和地点不重复，镜头编号不重复', async () => {
  const work = await me.newWork();
  const drafts = [];
  for (const line of ['你来了。', '走吧。', '再见。']) {
    drafts.push(await draftOf(work.id, `1-1 站台 夜 外\n陆沉：${line}`));
  }
  const responses = await Promise.all(drafts.map((draft) => me.tryConfirm(draft)));
  expect(responses.map((response) => response.statusCode)).toEqual([201, 201, 201]);
  const data = await formalData(work.id);
  expect(data.characters.map(({ name }) => name)).toEqual(['陆沉']);
  expect(data.locations.map(({ name }) => name)).toEqual(['站台']);
  expect(data.looks).toHaveLength(1);
  expect(data.shots.map((shot) => shot.number).sort()).toEqual([1, 2, 3]);
});

test('作品里已有内容：接在后面，同名角色用原来的，别名加上去，原来的集和镜头都不变', async () => {
  const { work, location, episode, scene, shot } = await settings.newStory();
  const character = await settings.newCharacter(work.id, '阿栀');
  const [school, casual] = [
    await settings.newLook(character.id, '校服'),
    await settings.newLook(character.id, '便装'),
  ];
  await settings.saveShot(shot, {
    action: '阿栀抬头',
    cast: [{ characterId: character.id, lookId: school.id }],
  });
  const before = await formalData(work.id);

  const seen = await draftOf(work.id);
  expect(seen.issues.map((issue) => issue.code)).toContain('known_character');
  const mine = seen.content.characters.find((one) => one.name === '阿栀')?.id ?? '';
  const draft = await me.edit(
    seen,
    { type: 'choose_look', characterId: mine, lookId: casual.id },
    { type: 'add_alias', characterId: mine, alias: '小栀' },
  );
  const added = await me.confirm(draft);
  expect(added.order).toBe(2);

  const after = await formalData(work.id);
  for (const table of [
    'episodes',
    'scenes',
    'segments',
    'shots',
    'lines',
    'cast',
    'looks',
  ] as const) {
    const [now, then]: object[][] = [after[table], before[table]];
    expect(now).toEqual(expect.arrayContaining(then ?? []));
  }
  expect(await settings.readEpisode(episode.id)).toMatchObject({
    order: 1,
    id: scene && episode.id,
  });
  // 旧站台已经有了，只新加另外两个。
  expect(after.locations).toHaveLength(3);
  expect(added.scenes[0]?.locationId).toBe(location.id);
  const { characters } = await settings.overview(work.id);
  expect(
    characters.map(({ name, aliases, looks, version }) => [name, aliases, looks.length, version]),
  ).toEqual([
    ['阿栀', ['小栀'], 2, 2],
    ['陆沉', [], 1, 1],
  ]);
  const cast = after.cast.filter(
    (one) => one.shot_id !== shot.id && one.character_id === character.id,
  );
  expect(new Set(cast.map((one) => one.look_id))).toEqual(new Set([casual.id]));
});

test('必须处理的问题没有解决，就不能确认，什么都不写', async () => {
  const work = await me.newWork();
  const draft = await draftOf(work.id, '“谁在那里？”黑暗里有人问。');
  const response = await me.tryConfirm(draft);
  expect([response.statusCode, response.json()]).toMatchObject([
    409,
    { error: 'not_ready', message: expect.stringContaining('第 1 场在哪里？') },
  ]);
  expect(await countsOf(work.id)).toEqual(NOTHING);
});

test('列表里写明还剩几个必须处理的问题，处理完和确认后都是 0', async () => {
  const work = await me.newWork();
  const draft = await draftOf(work.id, '“谁在那里？”黑暗里有人问。');
  const blocking = async () => {
    const { breakdowns } = await me.readEpisode(draft.scriptEpisode.id);
    return breakdowns[0]?.blocking;
  };
  expect(await blocking()).toBe(2);
  const settled = await me.settle(draft);
  expect(await blocking()).toBe(0);
  await me.confirm(settled);
  expect(await blocking()).toBe(0);
});

test('作品里已有的服务员是另一个人：改称呼之后，台词都记给新的，不会记给原来那个', async () => {
  const work = await me.newWork();
  const old = await settings.newCharacter(work.id, '服务员');
  const seen = await draftOf(
    work.id,
    '1-1 餐厅 日 内\n客人坐下。\n服务员：您吃点什么？\n客人：一碗面。\n服务员：好的，马上来。',
  );
  const mine = seen.content.characters.find((one) => one.name === '服务员')?.id ?? '';
  const renamed = await me.edit(seen, {
    type: 'rename_character',
    characterId: mine,
    name: '面馆服务员',
  });
  expect(renamed.issues.map((issue) => issue.code)).toEqual([]);
  const removed = await me.edit(renamed, {
    type: 'remove_line',
    lineId: linesOf(renamed.content)[0]?.id ?? '',
  });
  const add = removed.issues.find((issue) => issue.code === 'possible_line')?.options[0];
  if (!add || !('operations' in add)) throw new Error('没有提醒漏掉的台词');
  await me.confirm(await me.edit(removed, ...add.operations));
  const { characters, lines } = await formalData(work.id);
  expect(lines.filter((line) => 'character_id' in line && line.character_id === old.id)).toEqual(
    [],
  );
  expect(characters.map(({ name, aliases }) => [name, aliases]).sort()).toEqual([
    ['客人', []],
    ['服务员', []],
    ['面馆服务员', []],
  ]);
});

test('看到的不是最新一版时不确认', async () => {
  const work = await me.newWork();
  const draft = await draftOf(work.id);
  await me.edit(draft, { type: 'edit_title', title: '新的' });
  const response = await me.tryConfirm(draft);
  expect([response.statusCode, response.json()]).toMatchObject([
    409,
    { error: 'version_conflict', latest: { version: 2 } },
  ]);
  expect(await countsOf(work.id)).toEqual(NOTHING);
});

test('同一集的另一份拆分稿已经确认过：先提醒，确定要再加一集才加', async () => {
  const work = await me.newWork();
  const first = await draftOf(work.id);
  await me.submit(work.id, [first.scriptEpisode.id]);
  await runBreakdowns(studio);
  const second = await me.latest(first.scriptEpisode.id);
  const { id } = await me.confirm(first);
  expect((await me.readBreakdown(second.id)).otherEpisodeId).toBe(id);
  const warned = await me.tryConfirm(second);
  expect([warned.statusCode, warned.json()]).toMatchObject([
    409,
    { error: 'already_confirmed', episodeId: id },
  ]);
  expect((await me.confirm(second, { again: true })).order).toBe(2);
});

test('同一个请求编号确认两份不同的拆分稿：第二份不写入，说明原因', async () => {
  const work = await me.newWork();
  const requestId = crypto.randomUUID();
  const first = await draftOf(work.id, '1-1 站台 夜 外\n陆沉：走吧。');
  const second = await draftOf(work.id, '1-1 码头 夜 外\n陆沉：再见。');
  await me.confirm(first, { requestId });
  const before = await countsOf(work.id);
  const response = await me.tryConfirm(second, { requestId });
  expect([response.statusCode, response.json().error]).toEqual([409, 'request_reused']);
  expect(await countsOf(work.id)).toEqual(before);
  await me.confirm(second);
});

test('建好的集删除之后，拆分稿可以改，也可以重新确认；迟到的重试不会又建一集', async () => {
  const work = await me.newWork();
  const draft = await draftOf(work.id, '1-1 站台 夜 外\n陆沉：走吧。');
  const requestId = crypto.randomUUID();
  const episode = await me.confirm(draft, { requestId });
  for (const scene of episode.scenes) {
    for (const shot of scene.shots) await me.send('DELETE', `/api/shots/${shot.id}`);
    await me.send('DELETE', `/api/scenes/${scene.id}`);
  }
  expect((await me.send('DELETE', `/api/episodes/${episode.id}`)).statusCode).toBe(204);
  expect((await me.tryConfirm(draft, { requestId })).statusCode).toBe(404);
  const edited = await me.edit(draft, { type: 'edit_title', title: '再来' });
  expect(edited.confirmed).toBeNull();
  expect((await me.confirm(edited)).title).toBe('再来');
});

/** 锁住一张表，正在写它的请求会停在那里。 */
async function lockTable(table: string) {
  const client = await studio.pool.connect();
  await client.query('begin');
  await client.query(`lock table ${table} in share mode`);
  return async () => {
    await client.query('rollback');
    client.release();
  };
}
const waiting = async (table: string) => {
  const { rows } = await studio.pool.query<{ pid: number }>(
    `select pid from pg_locks where not granted and relation = $1::regclass
       and database = (select oid from pg_database where datname = current_database())`,
    [table],
  );
  return rows.map((row) => row.pid);
};

test.each(['episodes', 'shots', 'lines', 'shot_sources', 'breakdowns'])(
  '写到 %s 时断电：什么都没有写，再确认一次就好',
  async (table) => {
    const work = await me.newWork();
    const draft = await draftOf(work.id);
    const release = await lockTable(table);
    const requestId = crypto.randomUUID();
    const confirming = me.tryConfirm(draft, { requestId });
    await expect.poll(async () => (await waiting(table)).length).toBe(1);
    for (const pid of await waiting(table)) {
      await studio.pool.query('select pg_terminate_backend($1, 5000)', [pid]);
    }
    expect((await confirming).statusCode).toBe(500);
    await release();
    expect(await countsOf(work.id)).toEqual(NOTHING);
    expect((await me.readBreakdown(draft.id)).confirmed).toBeNull();
    await me.confirm(draft, { requestId });
    expect(await countsOf(work.id)).toMatchObject({
      episodes: 1,
      lines: linesOf(draft.content).length,
    });
  },
);

test('确认途中，别处刚好新建了同名角色：不写入，提示再看一次，之后用那个角色', async () => {
  const work = await me.newWork();
  const draft: Breakdown = await draftOf(work.id);
  const release = await lockTable('looks');
  const confirming = me.tryConfirm(draft);
  await expect.poll(async () => (await waiting('looks')).length).toBe(1);
  // 确认停在建第一个角色的造型，还没有轮到陆沉。
  const other = settings.send('POST', `/api/works/${work.id}/characters`, {
    body: { requestId: crypto.randomUUID(), name: '陆沉', appearance: '风衣' },
  });
  expect((await other).statusCode).toBe(201);
  await release();
  const response = await confirming;
  expect([response.statusCode, response.json().error]).toEqual([409, 'version_conflict']);
  expect(await countsOf(work.id)).toMatchObject({ episodes: 0, characters: 1, looks: 0 });
  await me.confirm(draft);
  const { characters } = await settings.overview(work.id);
  expect(characters.map(({ name, appearance }) => [name, appearance]).sort()).toEqual([
    ['阿栀', ''],
    ['陆沉', '风衣'],
  ]);
});

test.each([
  ['改名', 'PATCH', '', change(1, { name: '林栀' })],
  ['停用', 'POST', '/disable', undefined],
] as const)('确认途中，别处把对上的角色%s：等确认写完才改', async (_name, method, path, body) => {
  const work = await me.newWork();
  const character = await settings.newCharacter(work.id, '阿栀');
  const draft = await draftOf(work.id);
  // 停在建地点这一步：角色已经核对过，还没有用上。
  const release = await lockTable('locations');
  const confirming = me.tryConfirm(draft);
  await expect.poll(async () => (await waiting('locations')).length).toBe(1);
  let isChanged = false;
  const changing = settings
    .send(method, `/api/characters/${character.id}${path}`, { body })
    .then((response) => {
      isChanged = true;
      return response;
    });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(isChanged).toBe(false);
  await release();
  expect((await confirming).statusCode).toBe(201);
  expect((await changing).statusCode).toBe(200);
});

test('加别名的同时，别处改了这个角色：两边的修改都在', async () => {
  const work = await me.newWork();
  const character = await settings.newCharacter(work.id, '阿栀');
  const seen = await draftOf(work.id);
  const mine = seen.content.characters.find((one) => one.name === '阿栀')?.id ?? '';
  const draft = await me.edit(seen, { type: 'add_alias', characterId: mine, alias: '小栀' });
  const [saved, confirmed] = await Promise.all([
    settings.send('PATCH', `/api/characters/${character.id}`, {
      body: change(1, { aliases: ['栀栀'] }),
    }),
    me.tryConfirm(draft),
  ]);
  expect(confirmed.statusCode).toBe(201);
  const { characters } = await settings.overview(work.id);
  const aliases = characters.find((one) => one.id === character.id)?.aliases;
  // 先保存的那边成功；人的修改晚一步时会收到冲突，不会悄悄盖掉别名。
  expect(aliases).toEqual(saved.statusCode === 200 ? ['栀栀', '小栀'] : ['小栀']);
});

test('整集的估价和一次最长多久，按作品默认的视频模型和生成方式算', async () => {
  const work = await me.newWork();
  const draft = await me.settle(await draftOf(work.id));
  const setDefaults = (video_model: string, video_mode: 'batch' | 'realtime') =>
    studio.db
      .updateTable('works')
      .set({ video_model, video_mode })
      .where('id', '=', work.id)
      .execute();
  const partsOf = ({ estimate }: Breakdown) =>
    Object.fromEntries(estimate.parts.map(({ label, cents }) => [label, cents]));
  const seconds = draft.content.scenes
    .flatMap(({ shots }) => groupSegments(shots, draft.limits))
    .map((shots) => shots.reduce((sum, shot) => sum + shot.durationMs, 0) / 1000)
    .reduce((sum, length) => sum + Math.max(4, Math.ceil(length)), 0);

  const h3 = partsOf(draft);
  expect(h3['视频候选，模拟 MiniMax H3（实时），平均每段 3 个']).toBe(seconds * 50 * 3);
  expect(h3['选用后的 2K 版']).toBe(seconds * 30);

  await setDefaults('magi-2', 'batch');
  const batch = await me.readBreakdown(draft.id);
  expect(partsOf(batch)['视频候选，MAGI-2（批量），平均每段 3 个']).toBe(seconds * 30 * 3);
  // 直接就是 1080p，不用再生成一次。
  expect(partsOf(batch)).not.toHaveProperty('选用后的 2K 版');
  expect(batch.estimate.cents).toBe(
    batch.estimate.parts.reduce((sum, { cents }) => sum + cents, 0),
  );
  await setDefaults('magi-2', 'realtime');
  const realtime = partsOf(await me.readBreakdown(draft.id));
  expect(realtime['视频候选，MAGI-2（实时），平均每段 3 个']).toBe(seconds * 50 * 3);

  // 20 秒的镜头，MAGI-2 能一次生成，H3 不行。
  const [shot] = shotsOf(batch.content);
  const long = await me.edit(batch, {
    type: 'edit_shot',
    shotId: shot?.id ?? '',
    changes: { durationMs: 20_000 },
  });
  const tooLong = ({ issues }: Breakdown) => issues.some(({ code }) => code === 'over_limit');
  expect([long.limits.maxMs, tooLong(long)]).toEqual([30_000, false]);
  // 再长就提醒，写的也是这个模型的上限。
  const longer = await me.edit(long, {
    type: 'edit_shot',
    shotId: shot?.id ?? '',
    changes: { durationMs: 40_000 },
  });
  expect(longer.issues.find(({ code }) => code === 'over_limit')?.detail).toContain(
    '视频模型一次最多 30 秒',
  );
  await me.edit(longer, {
    type: 'edit_shot',
    shotId: shot?.id ?? '',
    changes: { durationMs: 20_000 },
  });
  await setDefaults('simulated:MiniMax-H3', 'batch');
  const same = await me.readBreakdown(draft.id);
  expect([same.limits.maxMs, tooLong(same)]).toEqual([15_000, true]);
  expect(same.estimate.cents).toBeGreaterThan(long.estimate.cents);

  // 确认之后写的和确认时一样，建好的分段也正好是估价时的那几段。
  await setDefaults('magi-2', 'batch');
  const before = await me.readBreakdown(draft.id);
  const episode = await me.confirm(before);
  const after = await me.readBreakdown(draft.id);
  expect([after.estimate, after.limits]).toEqual([before.estimate, before.limits]);
  const segments = await studio.db
    .selectFrom('segments')
    .innerJoin('scenes', 'scenes.id', 'segments.scene_id')
    .select('segments.id')
    .where('scenes.episode_id', '=', episode.id)
    .execute();
  expect(segments.length).toBe(
    before.content.scenes.flatMap(({ shots }) => groupSegments(shots, before.limits)).length,
  );
});
