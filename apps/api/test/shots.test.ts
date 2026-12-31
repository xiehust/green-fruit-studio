import {
  AUTO_LINE,
  type Episode,
  type Line,
  type Shot,
  type WorkEpisodes,
} from '@green-fruit/shared';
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

const lineOf = (characterId: string, changes: Partial<Line> = {}): Line => ({
  id: crypto.randomUUID(),
  characterId,
  text: '你说过会等我的。',
  tone: '',
  offscreen: false,
  pauseMs: 300,
  delivery: AUTO_LINE,
  ...changes,
});
const numbersOf = (episode: Episode) =>
  episode.scenes.map((scene) => scene.shots.map((shot) => shot.number));
/** 除了前后是哪个镜头以外的内容。调序和增删镜头会改变前后，不改变镜头自己。 */
const contentOf = ({ previous, next, neighbors, ...content }: Shot) => content;
const move = (table: string, id: string, after: string | null) =>
  me.send('POST', `/api/${table}/${id}/move`, { body: { after } });
const remove = (table: string, id: string) => me.send('DELETE', `/api/${table}/${id}`);

test('新建集、场和空镜头，填写内容后能完整读回来', async () => {
  const { work, episode, scene, shot } = await me.newStory();
  expect(shot).toMatchObject({
    number: 1,
    version: 1,
    durationMs: 5000,
    size: null,
    cameraMove: null,
    cast: [],
    lines: [],
    episode: { id: episode.id, label: '第 1 集 · 重逢' },
    scene: { id: scene.id, label: '第 1 场 · 旧站台 · 雨夜', time: '雨夜' },
    segment: { blocking: '', version: 1 },
  });

  const character = await me.newCharacter(work.id);
  const look = await me.newLook(character.id);
  const changes = {
    durationMs: 4500,
    size: 'close',
    cameraMove: 'push_in',
    action: '她微抬伞沿',
    cameraPosition: '平视，正对她',
    lens: '85mm，浅景深',
    composition: '三分法',
    eyeline: '画面右侧',
    focus: '她的眼睛',
    cast: [{ characterId: character.id, lookId: look.id }],
    lines: [
      lineOf(character.id, { tone: '克制' }),
      lineOf(character.id, { text: '我没有走。', offscreen: true, pauseMs: 1200 }),
    ],
  };
  const saved = await me.saveShot(shot, changes);
  expect(saved).toMatchObject({ ...changes, version: 2, number: 1 });
  expect(await me.readShot(shot.id)).toEqual(saved);
  expect((await me.readEpisode(episode.id)).scenes[0]?.shots).toEqual([
    {
      id: shot.id,
      number: 1,
      durationMs: 4500,
      size: 'close',
      action: '她微抬伞沿',
      segmentId: shot.segment.id,
      cast: ['阿栀'],
      lookIds: [look.id],
      lineCount: 2,
      spending: {
        simulated: { reservedCents: 0, settledCents: 0 },
        real: { reservedCents: 0, settledCents: 0 },
      },
      segmentSpending: {
        simulated: { reservedCents: 0, settledCents: 0 },
        real: { reservedCents: 0, settledCents: 0 },
      },
    },
  ]);
  const overview = (await me.send('GET', `/api/works/${work.id}/episodes`)).json<WorkEpisodes>();
  expect(overview.episodes).toEqual([
    { id: episode.id, title: '重逢', scenes: 1, shots: 1, durationMs: 4500 },
  ]);
});

test('英文的拍摄说明：存下来原样读回，去掉就是没有写；空的和多写的不收', async () => {
  const { shot } = await me.newStory();
  expect(shot.english).toBeNull();
  const empty = {
    action: '',
    cameraPosition: '',
    lens: '',
    composition: '',
    eyeline: '',
    focus: '',
  };
  const english = {
    ...{ text: '阿栀 turns around.', sound: 'soft rain' },
    source: { ...empty, action: shot.action, time: shot.scene.time, blocking: '' },
  };
  const saved = await me.saveShot(shot, { english });
  expect(saved.english).toEqual(english);
  // 字段的先后也一样，页面比较时才不会以为改过。
  expect(JSON.stringify((await me.readShot(shot.id)).english)).toBe(JSON.stringify(english));
  // 只改别的时不动它。
  expect((await me.saveShot(saved, { action: '抬头' })).english).toEqual(english);
  for (const wrong of [
    { ...english, text: ' ', sound: '' },
    { ...english, source: { action: '' } },
    { ...english, by: '主人' },
  ]) {
    const { version } = await me.readShot(shot.id);
    const body = change(version, { english: wrong });
    expect((await me.send('PATCH', `/api/shots/${shot.id}`, { body })).statusCode).toBe(400);
  }
  expect((await me.saveShot(await me.readShot(shot.id), { english: null })).english).toBeNull();
});

test('同一个请求重复新建，只有一个镜头，也不多占编号', async () => {
  const { scene, episode } = await me.newStory();
  const body = { requestId: crypto.randomUUID() };
  const url = `/api/scenes/${scene.id}/shots`;
  const responses = await Promise.all([1, 2, 3].map(() => me.send('POST', url, { body })));
  expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 200, 201]);
  expect(new Set(responses.map((response) => response.json().id)).size).toBe(1);
  expect((await me.newShot(scene.id)).number).toBe(3);
  expect(numbersOf(await me.readEpisode(episode.id))).toEqual([[1, 2, 3]]);
});

test('同时新建多个镜头，编号和位置都不重复', async () => {
  const { scene, episode } = await me.newStory();
  const added = await Promise.all(Array.from({ length: 8 }, () => me.newShot(scene.id)));
  expect(added.map((shot) => shot.number).sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  expect(numbersOf(await me.readEpisode(episode.id))[0]).toHaveLength(9);
});

test('调序和删除后，编号不变也不再用，内容和版本不受影响', async () => {
  const { scene, episode, shot: first } = await me.newStory();
  const second = await me.newShot(scene.id);
  const third = await me.saveShot(await me.newShot(scene.id), { action: '转身离开' });

  expect((await move('shots', third.id, null)).statusCode).toBe(204);
  expect(numbersOf(await me.readEpisode(episode.id))).toEqual([[3, 1, 2]]);
  // 没收到回答时再点一次，结果一样。
  await move('shots', third.id, first.id);
  await move('shots', third.id, first.id);
  expect(numbersOf(await me.readEpisode(episode.id))).toEqual([[1, 3, 2]]);
  expect(contentOf(await me.readShot(third.id))).toEqual(contentOf(third));

  expect((await remove('shots', third.id)).statusCode).toBe(204);
  expect((await remove('shots', third.id)).statusCode).toBe(404);
  const fourth = await me.newShot(scene.id);
  expect(fourth.number).toBe(4);
  expect(numbersOf(await me.readEpisode(episode.id))).toEqual([[1, 2, 4]]);
  expect(contentOf(await me.readShot(second.id))).toEqual(contentOf(second));
  // 删掉镜头后，它的生成段也没有留下。
  const segments = await studio.db
    .selectFrom('segments')
    .select('id')
    .where('scene_id', '=', scene.id)
    .execute();
  expect(segments).toHaveLength(3);
});

test('同时调整很多镜头的顺序，都能成功，位置仍然连续不重复', async () => {
  const { scene, episode, shot } = await me.newStory();
  const shots = [shot];
  for (let count = 1; count < 8; count += 1) shots.push(await me.newShot(scene.id));
  const moves = shots.flatMap((one, index) => [
    move('shots', one.id, null),
    move('shots', one.id, shots[(index + 3) % shots.length]?.id ?? null),
  ]);
  const responses = await Promise.all(moves);
  expect(responses.map((response) => response.statusCode)).toEqual(moves.map(() => 204));
  const rows = await studio.db
    .selectFrom('shots')
    .select('position')
    .where('scene_id', '=', scene.id)
    .orderBy('position')
    .execute();
  expect(rows.map((row) => row.position)).toEqual(shots.map((_, index) => index + 1));
  expect(numbersOf(await me.readEpisode(episode.id))[0]?.toSorted((a, b) => a - b)).toEqual(
    shots.map((one) => one.number),
  );
});

test('镜头给出同一集里的上一个和下一个，可以跨场，按现在的顺序', async () => {
  const { episode, location, scene, shot: first } = await me.newStory();
  const second = await me.newShot(scene.id);
  const later = await me.newScene(episode.id, location.id, '清晨');
  const third = await me.newShot(later.id);
  const around = async (shot: Shot) => {
    const { previous, next } = await me.readShot(shot.id);
    return [previous?.number, next?.number];
  };
  expect(await around(first)).toEqual([undefined, 2]);
  expect(await around(second)).toEqual([1, 3]);
  expect(await around(third)).toEqual([2, undefined]);
  await move('shots', second.id, null);
  expect(await around(first)).toEqual([2, 3]);
});

test('集和场也能调序；同时调序不会丢内容；参照的内容已删除时不移动', async () => {
  const { work, episode, location } = await me.newStory();
  const others = [await me.newEpisode(work.id, '二'), await me.newEpisode(work.id, '三')];
  await move('episodes', others[1]?.id ?? '', null);
  const titles = async () =>
    (await me.send('GET', `/api/works/${work.id}/episodes`))
      .json<WorkEpisodes>()
      .episodes.map(({ title }) => title);
  expect(await titles()).toEqual(['三', '重逢', '二']);
  expect((await me.readEpisode(episode.id)).order).toBe(2);

  const scenes = [];
  for (const time of ['清晨', '正午', '黄昏']) {
    scenes.push(await me.newScene(episode.id, location.id, time));
  }
  await Promise.all(scenes.map((scene) => move('scenes', scene.id, null)));
  expect(new Set((await me.readEpisode(episode.id)).scenes.map(({ time }) => time))).toEqual(
    new Set(['雨夜', '清晨', '正午', '黄昏']),
  );

  await remove('scenes', scenes[0]?.id ?? '');
  const before = await me.readEpisode(episode.id);
  const response = await move('scenes', scenes[1]?.id ?? '', scenes[0]?.id ?? '');
  expect([response.statusCode, response.json().error]).toEqual([409, 'version_conflict']);
  expect(await me.readEpisode(episode.id)).toEqual(before);
  // 不能排到别的集里的场后面。
  const elsewhere = await me.newScene(others[0]?.id ?? '', location.id);
  expect((await move('scenes', scenes[1]?.id ?? '', elsewhere.id)).statusCode).toBe(409);
});

test('里面还有内容的集和场不能删除', async () => {
  const { episode, scene, shot } = await me.newStory();
  for (const [table, id] of [
    ['episodes', episode.id],
    ['scenes', scene.id],
  ] as const) {
    const response = await remove(table, id);
    expect([response.statusCode, response.json().error]).toEqual([409, 'not_empty']);
  }
  for (const [table, id] of [
    ['shots', shot.id],
    ['scenes', scene.id],
    ['episodes', episode.id],
  ] as const) {
    expect((await remove(table, id)).statusCode).toBe(204);
  }
});

test('版本不匹配时不保存，返回最新内容；镜头、场、集和站位都一样', async () => {
  const { episode, scene, shot } = await me.newStory();
  const targets = [
    [`/api/shots/${shot.id}`, { action: '甲' }, { action: '乙' }],
    [`/api/scenes/${scene.id}`, { time: '甲' }, { time: '乙' }],
    [`/api/episodes/${episode.id}`, { title: '甲' }, { title: '乙' }],
    [`/api/segments/${shot.segment.id}`, { blocking: '甲' }, { blocking: '乙' }],
  ] as const;
  for (const [url, first, second] of targets) {
    const body = change(1, first);
    expect((await me.send('PATCH', url, { body })).json()).toMatchObject({
      ...first,
      version: 2,
      saveId: body.saveId,
    });
    const conflict = await me.send('PATCH', url, { body: change(1, second) });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({
      error: 'version_conflict',
      latest: { ...first, version: 2, saveId: body.saveId },
    });
  }
});

test('保存失败时，角色和台词也不会只改一半', async () => {
  const { work, shot } = await me.newStory();
  const character = await me.newCharacter(work.id);
  const look = await me.newLook(character.id);
  const before = await me.saveShot(shot, {
    cast: [{ characterId: character.id, lookId: look.id }],
    lines: [lineOf(character.id)],
  });
  const response = await me.trySaveShot(before, {
    action: '不该留下',
    cast: [],
    lines: [lineOf(crypto.randomUUID())],
  });
  expect([response.statusCode, response.json().error]).toEqual([400, 'invalid_input']);
  expect(await me.readShot(shot.id)).toEqual(before);
});

test('改台词文字、调换先后，编号不变；删掉的和新加的互不影响', async () => {
  const { work, shot } = await me.newStory();
  const { id } = await me.newCharacter(work.id);
  const [a, b, c] = [lineOf(id, { text: '甲' }), lineOf(id, { text: '乙' }), lineOf(id)];
  const saved = await me.saveShot(shot, { lines: [a, b, c] });
  const added = lineOf(id, { text: '丁' });
  const next = [{ ...c, text: '丙' }, added, a];
  expect((await me.saveShot(saved, { lines: next })).lines).toEqual(next);
});

test('不能借台词编号改到别的镜头', async () => {
  const { work, scene, shot } = await me.newStory();
  const { id } = await me.newCharacter(work.id);
  const line = lineOf(id);
  const before = await me.saveShot(shot, { lines: [line] });
  const other = await me.newShot(scene.id);
  const response = await me.trySaveShot(other, { lines: [{ ...line, text: '被改了' }] });
  expect(response.statusCode).toBe(400);
  expect(contentOf(await me.readShot(shot.id))).toEqual(contentOf(before));
  expect(await me.readShot(other.id)).toEqual(other);
});

test('不能引用别的作品的地点、造型和角色，造型也必须属于这个角色', async () => {
  const mine = await me.newStory();
  const theirs = await me.newStory();
  const stranger = await me.newCharacter(theirs.work.id);
  const strangerLook = await me.newLook(stranger.id);
  const character = await me.newCharacter(mine.work.id, '陆沉');
  const other = await me.newCharacter(mine.work.id, '林晚');
  const otherLook = await me.newLook(other.id);

  const scene = await me.send('POST', `/api/episodes/${mine.episode.id}/scenes`, {
    body: { requestId: crypto.randomUUID(), locationId: theirs.location.id, time: '' },
  });
  expect(scene.statusCode).toBe(404);
  const moved = await me.send('PATCH', `/api/scenes/${mine.scene.id}`, {
    body: change(1, { locationId: theirs.location.id }),
  });
  expect(moved.statusCode).toBe(404);
  for (const changes of [
    { cast: [{ characterId: stranger.id, lookId: strangerLook.id }] },
    { cast: [{ characterId: character.id, lookId: otherLook.id }] },
    { lines: [lineOf(stranger.id)] },
  ]) {
    expect((await me.trySaveShot(mine.shot, changes)).statusCode).toBe(400);
  }
  expect(await me.readShot(mine.shot.id)).toEqual(mine.shot);

  // 绕过接口直接写库，也会被外键拒绝。
  const row = { shot_id: mine.shot.id, work_id: mine.work.id, position: 1 };
  for (const [characterId, lookId] of [
    [stranger.id, strangerLook.id],
    [character.id, otherLook.id],
  ] as const) {
    await expect(
      studio.db
        .insertInto('shot_cast')
        .values({ ...row, character_id: characterId, look_id: lookId })
        .execute(),
    ).rejects.toMatchObject({ code: '23503' });
  }
});

test('停用的造型和地点不能新加，原来在用的可以留着', async () => {
  const { work, episode, location, scene, shot } = await me.newStory();
  const character = await me.newCharacter(work.id);
  const [look, unused] = [await me.newLook(character.id), await me.newLook(character.id, '雨衣')];
  const saved = await me.saveShot(shot, {
    cast: [{ characterId: character.id, lookId: look.id }],
  });
  await me.send('POST', `/api/characters/${character.id}/disable`);
  await me.send('POST', `/api/locations/${location.id}/disable`);

  const refused = await me.trySaveShot(saved, {
    cast: [{ characterId: character.id, lookId: unused.id }],
  });
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'disabled']);
  await me.saveShot(saved, { action: '抬头', cast: saved.cast });

  const body = { requestId: crypto.randomUUID(), locationId: location.id, time: '' };
  const url = `/api/episodes/${episode.id}/scenes`;
  expect((await me.send('POST', url, { body })).json().error).toBe('disabled');
  const kept = await me.send('PATCH', `/api/scenes/${scene.id}`, {
    body: change(1, { locationId: location.id, time: '清晨' }),
  });
  expect(kept.statusCode).toBe(200);
});

test('用在镜头里的角色、造型和地点不能删除，提示去停用', async () => {
  const { work, location, shot } = await me.newStory();
  const character = await me.newCharacter(work.id);
  const look = await me.newLook(character.id);
  const speaker = await me.newCharacter(work.id, '只有声音');
  await me.saveShot(shot, {
    cast: [{ characterId: character.id, lookId: look.id }],
    lines: [lineOf(speaker.id, { offscreen: true })],
  });
  for (const [table, id] of [
    ['locations', location.id],
    ['looks', look.id],
    ['characters', character.id],
    ['characters', speaker.id],
  ] as const) {
    const response = await remove(table, id);
    expect([response.statusCode, response.json().error]).toEqual([409, 'in_use']);
    expect(response.json().message).toContain('已经用在场或镜头里');
  }
  expect((await me.readShot(shot.id)).cast).toHaveLength(1);
});

test.each([
  ['时长为 0', { durationMs: 0 }],
  ['时长不是整的 0.1 秒', { durationMs: 4550 }],
  ['没有这种景别', { size: 'huge' }],
  ['没有这种运镜', { cameraMove: 'spin' }],
  ['动作太长', { action: '字'.repeat(1001) }],
  ['不认识的字段', { number: 9 }],
  ['空台词', { lines: [lineOf(crypto.randomUUID(), { text: ' ' })] }],
  ['台词换行', { lines: [lineOf(crypto.randomUUID(), { text: '一\n二' })] }],
  ['没有改动', {}],
])('拒绝无效的镜头内容：%s', async (_name, changes) => {
  const { shot } = await me.newStory();
  const response = await me.trySaveShot(shot, changes);
  expect([response.statusCode, response.json().error]).toEqual([400, 'invalid_input']);
});

/** 可以生成视频的镜头：角色和地点都已定稿，没有台词。 */
async function readyShot() {
  const story = await me.newStory();
  const character = await me.newCharacter(story.work.id);
  const look = await me.approve(await me.readyLook(character.id));
  await me.approve(await me.upload(story.location, 'wide'));
  const shot = await me.saveShot(story.shot, {
    cast: [{ characterId: character.id, lookId: look.id }],
    action: '阿栀抬起头',
  });
  return { ...story, character, look, shot };
}

test('没有定稿的列为问题，不给提示词；定稿后给出提示词和素材', async () => {
  const { work, location, shot } = await me.newStory();
  const character = await me.newCharacter(work.id);
  const look = await me.readyLook(character.id);
  const saved: Shot = await me.saveShot(shot, {
    cast: [{ characterId: character.id, lookId: look.id }],
    action: '抬头',
  });
  expect(await me.preview(saved)).toMatchObject({
    request: null,
    problems: ['造型“阿栀·校服”还没有定稿', '地点“旧站台”还没有定稿'],
    notes: [],
    replacements: [],
    quote: null,
    references: [
      { kind: 'look', characterName: '阿栀', name: '校服', number: null, images: [] },
      { kind: 'location', characterName: '', name: '旧站台', number: null, images: [] },
    ],
  });

  const approvedLook = await me.approve(await me.read(look));
  const approvedPlace = await me.approve(await me.upload(location, 'wide'));
  const { request, problems, references } = await me.preview(saved);
  expect(problems).toEqual([]);
  expect(references).toMatchObject([
    { id: look.id, number: 1, images: approvedLook.images.map(({ id }) => ({ id })) },
    { id: location.id, number: 1, images: approvedPlace.images.map(({ id }) => ({ id })) },
  ]);
  expect(request?.durationSeconds).toBe(5);
  expect(request?.materials.map((item) => item.kind === 'image' && item.mediaId)).toEqual([
    ...['front', 'face', 'side'].map(
      (purpose) => approvedLook.images.find((image) => image.purpose === purpose)?.id,
    ),
    approvedPlace.images[0]?.id,
  ]);
});

test('提示词只用定稿的内容，不用定稿之后的改动，并说明有改动', async () => {
  const { character, location, look, shot } = await readyShot();
  const before = await me.preview(shot);
  await me.send('PATCH', `/api/characters/${character.id}`, {
    body: change(1, { name: '小栀', appearance: '剪短了头发' }),
  });
  await me.send('PATCH', `/api/looks/${look.id}`, { body: change(1, { description: '雨衣' }) });
  await me.upload(location, 'wide', { replaces: (await me.read(location)).images[0]?.id });
  const { request, problems, notes } = await me.preview(shot);
  expect(problems).toEqual([]);
  expect(request?.prompt).toContain('左眼下有一颗痣');
  // 图片和文字都和改动之前一样，只有给人看的称呼换成了新的。
  const imagesOf = (from: typeof request) =>
    from?.materials.map((item) => item.kind === 'image' && item.mediaId);
  expect(imagesOf(request)).toEqual(imagesOf(before.request));
  expect(request?.prompt).toBe(before.request?.prompt);
  expect(notes).toEqual([
    '造型“小栀·校服”有改动，还没有重新定稿。这个镜头仍用第 1 版定稿，重新定稿后才会提示可能过期',
    '地点“旧站台”有改动，还没有重新定稿。这个镜头仍用第 1 版定稿，重新定稿后才会提示可能过期',
  ]);
  // 镜头里写的旧称呼和新称呼都不会漏进提示词。
  const both = await me.saveShot(shot, { action: '阿栀抬起头，小栀笑了' });
  const { request: next } = await me.preview(both);
  expect(next?.prompt).toContain('人物1抬起头，人物1笑了');
});

test('改名后把旧名给了新角色，写新名和旧名都指对人', async () => {
  const { work, character, shot } = await readyShot();
  await me.send('PATCH', `/api/characters/${character.id}`, {
    body: change(1, { name: '林阿栀' }),
  });
  const other = await me.newCharacter(work.id, '阿栀');
  const look = await me.approve(await me.readyLook(other.id));
  const saved = await me.saveShot(shot, {
    cast: [...shot.cast, { characterId: other.id, lookId: look.id }],
    action: '阿栀看向林阿栀',
  });
  const { request, problems, replacements } = await me.preview(saved);
  expect(problems).toEqual([]);
  expect(request?.prompt).toContain('人物2看向人物1');
  expect(replacements.map(({ name, identity }) => [name, identity])).toEqual([
    ['阿栀', '人物2'],
    ['林阿栀', '人物1'],
  ]);
});

test('没出场的角色改过名，镜头里写它的旧名只提醒，说明是谁用过的', async () => {
  const { work, shot } = await readyShot();
  const other = await me.newCharacter(work.id, '陆沉');
  await me.approve(await me.readyLook(other.id));
  await me.send('PATCH', `/api/characters/${other.id}`, { body: change(1, { name: '陆先生' }) });
  const saved = await me.saveShot(shot, { action: '阿栀等着陆沉' });
  const { problems, notes } = await me.preview(saved);
  expect(problems).toEqual([]);
  expect(notes.join()).toContain('“陆沉”是陆先生用过的名字，但陆先生没有出场');
  expect(notes.join()).toContain('镜头 1 的动作“阿栀等着陆沉”');
});

test('镜头里写别名，换成同一个身份并列出来；没出场的人的别名也拦', async () => {
  const { work, character, shot } = await readyShot();
  const other = await me.newCharacter(work.id, '陆沉');
  for (const [id, aliases] of [
    [character.id, ['小栀', '栀栀']],
    [other.id, ['阿沉']],
  ] as const) {
    await me.send('PATCH', `/api/characters/${id}`, { body: change(1, { aliases }) });
  }
  const mine = await me.saveShot(shot, { action: '小栀抬头，栀栀笑了' });
  const { request, problems, replacements } = await me.preview(mine);
  expect(problems).toEqual([]);
  expect(request?.prompt).toContain('人物1抬头，人物1笑了');
  expect(replacements.map(({ name, identity }) => `${name}→${identity}`)).toEqual([
    '小栀→人物1',
    '栀栀→人物1',
  ]);
  const theirs = await me.saveShot(mine, { action: '小栀等着阿沉' });
  expect((await me.preview(theirs)).problems.join()).toContain(
    '没有出场的角色“陆沉”（别名“阿沉”）',
  );
});

test('定稿外貌里写着当时的称呼，这个称呼后来给了别人，仍然指自己', async () => {
  const { work, character, shot } = await readyShot();
  await me.send('PATCH', `/api/characters/${character.id}`, {
    body: change(1, { appearance: '阿栀左眼下有痣' }),
  });
  await me.approve(await me.read({ ...shot, kind: 'look', id: shot.cast[0]?.lookId } as never));
  await me.send('PATCH', `/api/characters/${character.id}`, {
    body: change(2, { name: '林阿栀' }),
  });
  await me.newCharacter(work.id, '阿栀');
  const saved = await me.saveShot(shot, { action: '林阿栀抬头' });
  const { request, problems } = await me.preview(saved);
  expect(problems).toEqual([]);
  expect(request?.prompt).toContain('人物1左眼下有痣');
});

test('镜头里用了停用的造型、角色和地点时说明，但不拦', async () => {
  const { work, character, location, shot } = await readyShot();
  const speaker = await me.newCharacter(work.id, '陆沉');
  const saved = await me.saveShot(shot, {
    lines: [lineOf(speaker.id, { offscreen: true })],
  });
  for (const url of [
    `/api/characters/${character.id}`,
    `/api/characters/${speaker.id}`,
    `/api/locations/${location.id}`,
  ]) {
    await me.send('POST', `${url}/disable`);
  }
  const { problems, notes } = await me.preview(saved);
  expect(problems).toEqual(['镜头 1 有 1 句台词还没有配音']);
  expect(notes).toEqual([
    '造型“阿栀·校服”已停用。这个镜头仍然可以用它，用的是第 1 版定稿',
    '角色“陆沉”已停用，这个镜头里仍然有它的台词',
    '地点“旧站台”已停用。这个镜头仍然可以用它，用的是第 1 版定稿',
  ]);
});

test('生成段可以覆盖多个连续镜头；中间隔着别的镜头时列为问题', async () => {
  const { scene, shot } = await readyShot();
  const second = await me.saveShot(await me.newShot(scene.id), { action: '起风' });
  const third = await me.saveShot(await me.newShot(scene.id), { action: '灯灭了' });
  // 第 1 步的界面不能合并，直接写库。
  const join = (id: string) =>
    studio.db
      .updateTable('shots')
      .set({ segment_id: shot.segment.id })
      .where('id', '=', id)
      .execute();
  await join(third.id);
  expect((await me.preview(shot)).problems).toEqual([
    '同一个生成段里的镜头必须前后相连，现在中间隔着别的镜头',
  ]);
  await join(second.id);
  const { request, problems } = await me.preview(shot);
  expect(problems).toEqual([]);
  expect(request?.durationSeconds).toBe(15);
  expect(request?.prompt.match(/^\S+ 秒：/gm)).toEqual(['0–5 秒：', '5–10 秒：', '10–15 秒：']);
  // 删掉其中一个，生成段还在。
  await remove('shots', second.id);
  expect((await me.preview(shot)).request?.durationSeconds).toBe(10);
});
