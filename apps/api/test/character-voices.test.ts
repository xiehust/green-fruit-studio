import {
  type Home,
  lacksVoice,
  type SpeakerVoice,
  voiceStepOf,
  type WorkSettings,
  type WorkSummary,
} from '@green-fruit/shared';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { change, settingsClient } from './support.ts';

/** 一部作品里还差谁的声音：设定页、顶栏、首页和给 agent 的是同一份。做一段、定稿的细节在 revoicing.test.ts。 */
const VOICE = 'minimax:Chinese (Mandarin)_Gentleman';
const OTHER = 'minimax:Chinese (Mandarin)_News_Anchor';
const H3 = 'self-hosted-h3';
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
beforeEach(async () => {
  await studio?.stop();
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterAll(() => studio.stop());

const connectH3 = () =>
  me.post<{ id: string; version: number }>('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: '我的机器', protocol: 'self_hosted_h3' },
    ...{ auth: 'none', baseUrl: 'http://127.0.0.1:9' },
  });
const settingsOf = async (workId: string) =>
  (await me.send('GET', `/api/works/${workId}/settings`)).json<WorkSettings>();
const summaryOf = async (workId: string) =>
  (await me.send('GET', `/api/works/${workId}/summary`)).json<WorkSummary>();
const voiceTodos = async () => {
  const monthStart = encodeURIComponent(new Date(0).toISOString());
  const home = (await me.send('GET', `/api/home?monthStart=${monthStart}`)).json<Home>();
  return home.todos.items.filter(({ kind }) => kind === 'voices');
};
async function patch(url: string, changes: object) {
  const { version } = (await me.send('GET', url)).json<{ version: number }>();
  const response = await me.send('PATCH', url, { body: change(version, changes) });
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
}
/** 直接写进数据库：真的音色要接上配音供应商才能在网页上选，和这里测的没有关系。 */
const useVoice = (characterId: string, voiceId: string | null) =>
  studio.pool.query('update characters set voice_id = $2 where id = $1', [characterId, voiceId]);
/** 像照音色的试听做好了一段。 */
async function make(workId: string, characterId: string, voiceId: string, isApproved = false) {
  const mediaId = crypto.randomUUID();
  const bytes = await makeRecording({ seconds: 5 });
  await studio.media.write(mediaId, bytes);
  await studio.db
    .insertInto('media_files')
    .values({
      ...{ id: mediaId, request_id: crypto.randomUUID(), work_id: workId },
      ...{ content_type: 'audio/wav', byte_size: bytes.length, duration_ms: 5000 },
    })
    .execute();
  const { id: userId } = await studio.db.selectFrom('users').select('id').executeTakeFirstOrThrow();
  await studio.db
    .insertInto('reference_voices')
    .values({
      ...{ request_id: crypto.randomUUID(), work_id: workId, character_id: characterId },
      ...{ media_id: mediaId, source: JSON.stringify({ kind: 'sample', voiceId }) },
      created_by: userId,
      ...(isApproved ? { approved_by: userId, approved_at: new Date() } : {}),
    })
    .execute();
}

/** 两个人说话：阿栀两个镜头，陆沉一个。林晚没有台词。 */
async function tell() {
  const story = await me.newReadyShot({ texts: ['你来了。'] });
  const { work, character, shot, scene } = story;
  const other = await me.newCharacter(work.id, '陆沉');
  const quiet = await me.newCharacter(work.id, '林晚');
  const [line] = shot.lines;
  if (!line) throw new Error('要有台词');
  const second = await me.newShot(scene.id);
  const say = (characterId: string, text: string) => ({
    ...line,
    ...{ id: crypto.randomUUID(), characterId, text },
  });
  await me.saveShot(second, { lines: [say(character.id, '走吧。'), say(other.id, '好。')] });
  await patch(`/api/works/${work.id}`, { speaking: 'own' });
  return { ...story, other, quiet, second };
}
const at = (people: readonly SpeakerVoice[] | undefined, id: string) => {
  const found = people?.find(({ characterId }) => characterId === id);
  if (!found) throw new Error('没有这个人');
  return found;
};

test('没有接机器、照配音拍的、没有台词的，都不多出这一步；照标准音说的才写明还差谁、挡着几个镜头', async () => {
  const { work, character, other, quiet } = await tell();
  expect((await settingsOf(work.id)).voices).toBeNull();
  expect((await summaryOf(work.id)).voices).toEqual({ missing: 0, shots: 0 });

  const provider = await connectH3();
  // 用的模型不能照标准音说，照配音拍就行。
  const usual = (await settingsOf(work.id)).voices;
  expect(usual?.isNeeded).toBe(false);
  expect(usual?.people.map(({ name }) => name)).toEqual(['阿栀', '陆沉']);
  expect(await voiceTodos()).toEqual([]);

  await patch(`/api/works/${work.id}`, { videoModel: H3 });
  const { voices } = await settingsOf(work.id);
  expect(voices?.isNeeded).toBe(true);
  expect(voices?.people.map(({ name, shots, lines }) => [name, shots, lines])).toEqual([
    ['阿栀', 2, 2],
    ['陆沉', 1, 1],
  ]);
  expect(voices?.people.some(({ characterId }) => characterId === quiet.id)).toBe(false);
  expect((await summaryOf(work.id)).voices).toEqual({ missing: 2, shots: 2 });
  expect(await voiceTodos()).toMatchObject([
    { names: ['阿栀', '陆沉'], shots: 2, work: { id: work.id } },
  ]);

  // 定稿一个，少一个。
  await useVoice(character.id, VOICE);
  await make(work.id, character.id, VOICE, true);
  expect((await summaryOf(work.id)).voices).toEqual({ missing: 1, shots: 1 });
  await patch(`/api/works/${work.id}`, { speaking: 'dubbed' });
  expect((await summaryOf(work.id)).voices).toEqual({ missing: 0, shots: 0 });
  expect((await settingsOf(work.id)).voices?.isNeeded).toBe(false);
  await patch(`/api/works/${work.id}`, { speaking: 'own' });
  expect((await summaryOf(work.id)).voices.missing).toBe(1);

  // 归档的不催，机器停用之后也没有这一步。
  await me.post('/api/works/archive', { workIds: [work.id] });
  expect(await voiceTodos()).toEqual([]);
  await me.post('/api/works/restore', { workIds: [work.id] });
  await studio.db
    .updateTable('providers')
    .set({ disabled_at: new Date() })
    .where('id', '=', provider.id)
    .execute();
  expect((await settingsOf(work.id)).voices).toBeNull();
  expect(other.id).toBeTruthy();
});

test('配音都配好了的镜头不用等标准音；改了台词又要等', async () => {
  const { work, shot, other } = await tell();
  await connectH3();
  await patch(`/api/works/${work.id}`, { videoModel: H3 });
  await me.setBudget(work.id, 10_000);
  await me.speak(shot.id);
  await studio.pool.query(
    `update jobs set status = 'succeeded', cost_state = 'settled' where kind = 'speech'`,
  );
  const people = async () => (await settingsOf(work.id)).voices?.people;
  expect((await people())?.map(({ shots }) => shots)).toEqual([1, 1]);
  const seen = await me.readShot(shot.id);
  await me.saveShot(seen, { lines: [{ ...seen.lines[0], text: '你终于来了。' }] });
  expect((await people())?.map(({ shots }) => shots)).toEqual([2, 1]);
  expect(at(await people(), other.id).approved).toBeNull();
});

test('一个人到哪一步：没选音色、没有试听、做好等听、正在用、换过音色；照旧音色做的那一段不算做好', async () => {
  const { work, character } = await tell();
  await connectH3();
  await patch(`/api/works/${work.id}`, { videoModel: H3 });
  const read = async () => at((await settingsOf(work.id)).voices?.people, character.id);
  const step = async () => voiceStepOf(await read());
  await useVoice(character.id, null);
  expect(await step()).toBe('pick');
  await useVoice(character.id, 'simulated:young-woman-calm');
  expect(await step()).toBe('pick');
  expect(await read()).toMatchObject({ isRealVoice: false, audition: null });
  expect((await read()).sampleProblem).toContain('模拟的提示音');
  await useVoice(character.id, VOICE);
  expect(await step()).toBe('audition');
  expect(await read()).toMatchObject({ voiceName: '温润男声', sample: null });
  await make(work.id, character.id, VOICE);
  expect(await step()).toBe('listen');
  await useVoice(character.id, OTHER);
  expect(await step()).toBe('audition');
  expect(await read()).toMatchObject({ isDraftOld: true });
  await useVoice(character.id, VOICE);
  const { draft } = await read();
  await me.send('POST', `/api/characters/${character.id}/reference-voices/${draft?.id}/approve`, {
    body: {},
  });
  expect(await step()).toBe('ready');
  await useVoice(character.id, OTHER);
  // 换过的照样用着原来的，不挡镜头。
  const changed = await read();
  expect(changed).toMatchObject({ isVoiceChanged: true, approved: { id: draft?.id } });
  expect(lacksVoice(changed)).toBe(false);
  expect(voiceStepOf(changed)).toBe('remake');
});

test('选了真的音色、没有试听的：写明做一次多少钱；没有密钥的写明为什么；同一个音色几个人用是同一次', async () => {
  const { work, character, other } = await tell();
  await connectH3();
  await patch(`/api/works/${work.id}`, { videoModel: H3 });
  await useVoice(character.id, VOICE);
  await useVoice(other.id, VOICE);
  const read = async () => {
    const people = (await settingsOf(work.id)).voices?.people;
    return [at(people, character.id).audition, at(people, other.id).audition] as const;
  };
  const [blocked] = await read();
  expect(blocked).toMatchObject({ fingerprint: null, pending: null });
  expect(blocked?.blocked).toContain('添加供应商');

  await me.post('/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: 'MiniMax', protocol: 'minimax' },
    ...{ auth: 'bearer', region: 'cn', key: 'sk-not-real' },
  });
  await me.setBudget(work.id, 2);
  const offers = await read();
  for (const offer of offers) expect(offer).toMatchObject({ cents: 3, blocked: '', problem: '' });
  const fingerprint = offers[0]?.fingerprint;
  expect(fingerprint).toBeTruthy();
  expect(offers[1]?.fingerprint).toBe(fingerprint);

  const ask = (requestId: string) =>
    me.send('POST', `/api/works/${work.id}/voice-samples`, {
      body: { requestId, voiceId: VOICE, fingerprint },
    });
  // 预算不够的没有交出去，还能再做。
  expect((await ask(crypto.randomUUID())).json()).toMatchObject({ error: 'over_budget' });
  expect((await read())[0]?.fingerprint).toBe(fingerprint);
  await me.setBudget(work.id, 1000);
  const requestId = crypto.randomUUID();
  expect((await ask(requestId)).statusCode).toBe(201);
  // 没收到回答，原样再发一次；别处又点了一次：都不会多做。
  expect((await ask(requestId)).statusCode).toBe(200);
  expect((await ask(crypto.randomUUID())).statusCode).toBe(409);
  for (const offer of await read()) {
    expect(offer).toMatchObject({ fingerprint: null, pending: { requestId } });
  }
  const { rows } = await studio.pool.query(`select id from jobs where kind = 'voice_sample'`);
  expect(rows).toHaveLength(1);
});

test('agent 看得出还差谁的标准音，自己做不了，能带主人去那一块', async () => {
  const { work, character } = await tell();
  await connectH3();
  await patch(`/api/works/${work.id}`, { videoModel: H3 });
  await useVoice(character.id, VOICE);
  await make(work.id, character.id, VOICE);
  const agent = await connectAgent(studio);
  const { data } = await agent.use('studio_status', {});
  expect(data.todos.map(({ what }: { what: string }) => what).join()).toContain(
    '还没有定稿的标准音',
  );
  const workId = work.id;
  expect((await agent.use('read_work', { workId })).data.lackStandardVoice).toEqual({
    ...{ missing: 2, shots: 2 },
  });
  const settings = await agent.use('read_settings', { workId });
  expect(settings.text).toContain('还差 2 个人定稿的标准音');
  const items: { name: string; standardVoice?: string }[] = settings.data.items;
  expect(
    items.flatMap(({ name, standardVoice }) => (standardVoice ? [[name, standardVoice]] : [])),
  ).toEqual([
    ['阿栀', '标准音做好了，等主人听过定稿'],
    ['陆沉', '还没有选音色'],
  ]);
  await agent.use('show_owner', {
    target: { page: 'voices', workId },
    message: '请听一下两个人的声音',
  });
  const { rows } = await studio.pool.query(
    `select target from agent_activities where tool = 'show_owner'`,
  );
  expect(rows[0]?.target).toEqual({ page: 'voices', workId });
  await agent.leave();
});
