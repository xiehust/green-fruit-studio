import {
  AUTO_LINE,
  type Candidate,
  type EpisodeProgress,
  type Freshness,
  type Reference,
  type SegmentPreviz,
  type Shot,
  type Take,
} from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { makeImage } from '../../../test/support/images.ts';
import { giveOpening } from '../../../test/support/openings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { change, completeJobs, settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;

beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterAll(() => studio.stop());

/** 双人对白，配好音，生成好一个候选。 */
async function newDialogue() {
  const story = await me.newReadyShot();
  const { work, character, look } = story;
  const other = await me.newCharacter(work.id, '陆沉');
  await me.send('PATCH', `/api/characters/${other.id}`, {
    body: change(1, { voiceId: 'simulated:young-man-cool' }),
  });
  const otherLook = await me.approve(await me.readyLook(other.id, '风衣'));
  const line = (characterId: string, text: string) => ({
    id: crypto.randomUUID(),
    characterId,
    text,
    tone: '',
    offscreen: false,
  });
  const shot = await me.saveShot(story.shot, {
    durationMs: 8000,
    action: '阿栀看向陆沉',
    cast: [
      { characterId: character.id, lookId: look.id },
      { characterId: other.id, lookId: otherLook.id },
    ],
    lines: [line(character.id, '你说过会等我的。'), line(other.id, '我等了三年。')],
  });
  await me.speak(shot.id);
  await completeJobs(studio);
  const first = await generate(shot);
  return { ...story, other, otherLook, shot, first };
}
type Dialogue = Awaited<ReturnType<typeof newDialogue>>;

async function generate(shot: Shot): Promise<string> {
  const { id } = await me.submitVideo(shot);
  await completeJobs(studio);
  return id;
}
const candidatesOf = async (shot: Shot) => (await me.shotJobs(shot.id)).candidates;
const candidateOf = async (shot: Shot, jobId: string) =>
  (await candidatesOf(shot)).find((one) => one.jobId === jobId) as Candidate;
const select = (shot: Shot, jobId: string | null, replaces: string | null = null) =>
  me.send('POST', `/api/segments/${shot.segment.id}/selection`, { body: { jobId, replaces } });
const patch = async (url: string, changes: object) => {
  const { version } = (await me.send('GET', url)).json();
  const response = await me.send('PATCH', url, { body: change(version, changes) });
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
};
const edit = async (shot: Shot, changes: object) =>
  me.saveShot(await me.readShot(shot.id), changes);
const accept = (jobId: string, { changesFingerprint }: Freshness) =>
  me.send('POST', `/api/jobs/${jobId}/accept-changes`, {
    body: { fingerprint: changesFingerprint },
  });
const progressOf = async (episodeId: string) =>
  (await me.send('GET', `/api/episodes/${episodeId}/progress`)).json<EpisodeProgress>();

test('每次成功的视频是一个候选，新的在前，列出依据；没有人选就没有选用', async () => {
  const { shot, first } = await newDialogue();
  const second = await generate(shot);
  const failed = await me.submitVideo(shot);
  await me.post(`/api/jobs/${failed.id}/cancel`);
  const { candidates, selection } = await me.shotJobs(shot.id);
  expect(candidates.map((one) => one.jobId)).toEqual([second, first]);
  expect(selection).toBeNull();
  const { request } = await me.preview(shot);
  expect(candidates[0]).toMatchObject({
    result: { contentType: 'video/mp4' },
    costCents: 440,
    simulated: true,
    approvals: ['阿栀·校服 第 1 版', '陆沉·风衣 第 1 版', '旧站台 第 1 版'],
    prompt: request?.prompt,
    changes: [],
    expired: false,
  });
  const content = Object.fromEntries(
    candidates[0]?.content.map(({ label, value }) => [label, value]) ?? [],
  );
  expect(content).toMatchObject({
    时长: '8 秒',
    动作: '阿栀看向陆沉',
    出场角色: '阿栀、陆沉',
    台词: '阿栀：你说过会等我的。\n陆沉：我等了三年。',
    地点: '旧站台',
    时间和光线: '雨夜',
  });
  expect(content).not.toHaveProperty('景别');
});

test('候选带上字幕的时间：是生成时的台词，之后改了台词也不变', async () => {
  const { shot, first } = await newDialogue();
  const takes = (await me.shotJobs(shot.id)).lines.map((line) => line.take?.durationMs ?? 0);
  const [one = 0, two = 0] = takes;
  await edit(shot, { lines: shot.lines.map((line) => ({ ...line, text: '改过了。' })) });
  const { captions, shots, frameRate } = await candidateOf(shot, first);
  expect(captions).toEqual([
    { text: '你说过会等我的。', startMs: 300, endMs: 300 + one },
    { text: '我等了三年。', startMs: 600 + one, endMs: 600 + one + two },
  ]);
  expect(shots).toEqual([{ id: shot.id, number: shot.number, startMs: 0, endMs: 8000 }]);
  expect(frameRate).toBe(24);
});

test('选用、换一个、取消，都记下是谁在什么时候，候选一个也不少；新候选不会自动替换', async () => {
  const { shot, first } = await newDialogue();
  const before = Date.now();
  expect((await select(shot, first)).statusCode).toBe(204);
  const { selection } = await me.shotJobs(shot.id);
  expect(selection).toMatchObject({ jobId: first, by: 'owner' });
  expect(Date.parse(selection?.at ?? '')).toBeGreaterThanOrEqual(before - 1000);

  const second = await generate(shot);
  expect((await me.shotJobs(shot.id)).selection?.jobId).toBe(first);
  const partner = settingsClient(await studio.signedIn('partner', 'member'));
  await partner.send('POST', `/api/segments/${shot.segment.id}/selection`, {
    body: { jobId: second, replaces: first },
  });
  expect((await me.shotJobs(shot.id)).selection).toMatchObject({ jobId: second, by: 'partner' });
  await select(shot, null, second);
  const after = await me.shotJobs(shot.id);
  expect(after.selection).toBeNull();
  expect(after.candidates).toHaveLength(2);
  // 选用不改镜头和站位的版本，正在编辑的内容不会冲突。
  const latest = await me.readShot(shot.id);
  expect([latest.version, latest.segment.version]).toEqual([shot.version, 1]);
  const history = await studio.db
    .selectFrom('selections')
    .select('job_id')
    .where('segment_id', '=', shot.segment.id)
    .orderBy('created_at')
    .execute();
  expect(history.map((row) => row.job_id)).toEqual([first, second, null]);
});

test('两处同时选用不同的候选，后到的要重新看；重复点同一个没有影响', async () => {
  const { shot, first } = await newDialogue();
  const second = await generate(shot);
  // 先占住这个镜头，等两个请求都到了再放开，保证它们真的同时在处理。
  const holder = await studio.pool.connect();
  await holder.query('begin');
  await holder.query('select from segments where id = $1 for no key update', [shot.segment.id]);
  const requests = [select(shot, first), select(shot, second)];
  try {
    // 在另一条连接上查，因为一个事务里看到的活动连接是不变的。
    const waiting = async () => {
      const { rows } = await studio.pool.query(
        `select count(*)::int as count from pg_stat_activity
         where wait_event_type = 'Lock' and datname = current_database()`,
      );
      return rows[0].count;
    };
    await expect.poll(waiting, { timeout: 10_000 }).toBe(2);
  } finally {
    await holder.query('rollback');
    holder.release();
  }
  const responses = await Promise.all(requests);
  expect(responses.map((response) => response.statusCode).sort()).toEqual([204, 409]);
  const chosen = (await me.shotJobs(shot.id)).selection?.jobId ?? '';
  expect((await select(shot, chosen)).statusCode).toBe(204);
  const count = await studio.db
    .selectFrom('selections')
    .select('id')
    .where('segment_id', '=', shot.segment.id)
    .execute();
  expect(count).toHaveLength(1);
});

test('只能选用自己的、已经成功的候选', async () => {
  const mine = await newDialogue();
  const theirs = await newDialogue();
  const waiting = await me.submitVideo(mine.shot);
  const speech = (await me.shotJobs(mine.shot.id)).lines[0]?.takes[0]?.jobId ?? '';
  for (const jobId of [theirs.first, waiting.id, speech, crypto.randomUUID()]) {
    const response = await select(mine.shot, jobId);
    expect([response.statusCode, response.json().error]).toEqual([400, 'invalid_input']);
  }
  const line = mine.shot.lines[0]?.id;
  const crossed = await me.send('POST', `/api/lines/${line}/selection`, {
    body: { jobId: mine.first, replaces: null },
  });
  expect(crossed.statusCode).toBe(400);
  await completeJobs(studio);
});

const previzUrl = ({ segment }: Shot) => `/api/segments/${segment.id}/previz`;
const savePreviz = (shot: Shot, code: string) =>
  me.post(previzUrl(shot), { requestId: crypto.randomUUID(), code, replaces: null });
async function dropPreviz(shot: Shot) {
  const { current } = (await me.send('GET', previzUrl(shot))).json<SegmentPreviz>();
  await me.post(`${previzUrl(shot)}/choice`, { previzId: null, replaces: current?.id });
}

const reapprove = async (target: Reference) => me.approve(await me.read(target));

/** 改动，应当说明的原因，改动前后，以及怎样改回去。 */
const EXPIRING: [
  string,
  (story: Dialogue) => Promise<unknown>,
  { what: string; before?: string; after?: string },
  ((story: Dialogue) => Promise<unknown>) | null,
][] = [
  [
    '改台词',
    ({ shot }) => edit(shot, { lines: [{ ...shot.lines[0], text: '你骗我。' }, shot.lines[1]] }),
    { what: '台词改了', before: '你说过会等我的。', after: '你骗我。' },
    ({ shot }) => edit(shot, { lines: shot.lines }),
  ],
  [
    '改动作',
    ({ shot }) => edit(shot, { action: '阿栀转身' }),
    { what: '动作改了', before: '阿栀看向陆沉', after: '阿栀转身' },
    ({ shot }) => edit(shot, { action: shot.action }),
  ],
  [
    '改时长',
    ({ shot }) => edit(shot, { durationMs: 9000 }),
    { what: '时长改了', before: '8 秒', after: '9 秒' },
    ({ shot }) => edit(shot, { durationMs: 8000 }),
  ],
  [
    '改景别',
    ({ shot }) => edit(shot, { size: 'close' }),
    { what: '景别改了', before: '不指定', after: '特写' },
    ({ shot }) => edit(shot, { size: null }),
  ],
  [
    '改运镜',
    ({ shot }) => edit(shot, { cameraMove: 'push_in' }),
    { what: '运镜改了', before: '不指定', after: '推近' },
    ({ shot }) => edit(shot, { cameraMove: null }),
  ],
  ...(
    [
      ['cameraPosition', '机位'],
      ['lens', '焦距和景深'],
      ['composition', '构图'],
      ['eyeline', '视线落点'],
      ['focus', '焦点'],
    ] as const
  ).map(
    ([field, label]) =>
      [
        `改${label}`,
        ({ shot }: Dialogue) => edit(shot, { [field]: '新的写法' }),
        { what: `${label}改了`, before: '', after: '新的写法' },
        ({ shot }: Dialogue) => edit(shot, { [field]: '' }),
      ] as (typeof EXPIRING)[number],
  ),
  [
    '写了带按秒动作的白模',
    ({ shot }) => savePreviz(shot, "camera(1, { look: [0, 1, 0] })\nbeat([0, 8], '阿栀转身')"),
    { what: '加上了白模', before: '没有白模', after: '第 1 版' },
    ({ shot }) => dropPreviz(shot),
  ],
  [
    '改语气',
    ({ shot }) => edit(shot, { lines: [{ ...shot.lines[0], tone: '哽咽' }, shot.lines[1]] }),
    { what: '台词的语气改了', before: '', after: '哽咽' },
    ({ shot }) => edit(shot, { lines: shot.lines }),
  ],
  [
    '改成画外音',
    ({ shot }) => edit(shot, { lines: [{ ...shot.lines[0], offscreen: true }, shot.lines[1]] }),
    { what: '台词的画外音设置改了', before: '画面里说', after: '画外音' },
    ({ shot }) => edit(shot, { lines: shot.lines }),
  ],
  [
    '改说之前停多久',
    ({ shot }) => edit(shot, { lines: [shot.lines[0], { ...shot.lines[1], pauseMs: 1500 }] }),
    { what: '台词说之前停多久改了', before: '0.3 秒', after: '1.5 秒' },
    ({ shot }) => edit(shot, { lines: shot.lines }),
  ],
  [
    '删一句台词',
    ({ shot }) => edit(shot, { lines: [shot.lines[0]] }),
    { what: '台词少了一句', before: '陆沉：我等了三年。' },
    null,
  ],
  [
    '加一句台词',
    ({ shot }) =>
      edit(shot, {
        lines: [...shot.lines, { ...shot.lines[0], id: crypto.randomUUID(), text: '走吧。' }],
      }),
    { what: '台词多了一句', after: '阿栀：走吧。' },
    ({ shot }) => edit(shot, { lines: shot.lines }),
  ],
  [
    '台词调换先后',
    ({ shot }) => edit(shot, { lines: [...shot.lines].reverse() }),
    { what: '台词的先后改了' },
    ({ shot }) => edit(shot, { lines: shot.lines }),
  ],
  [
    '有人不出场了',
    ({ shot }) => edit(shot, { cast: [shot.cast[0]] }),
    { what: '出场角色变了', before: '阿栀、陆沉', after: '阿栀' },
    ({ shot }) => edit(shot, { cast: shot.cast }),
  ],
  [
    '前面多了一个人，其他人的身份编号跟着变',
    async ({ shot, work }) => {
      const extra = await me.newCharacter(work.id, '老周');
      const look = await me.approve(await me.readyLook(extra.id, '雨衣'));
      await edit(shot, { cast: [{ characterId: extra.id, lookId: look.id }, ...shot.cast] });
    },
    { what: '出场角色变了', before: '阿栀、陆沉', after: '老周、阿栀、陆沉' },
    ({ shot }) => edit(shot, { cast: shot.cast }),
  ],
  [
    '改开场站位',
    ({ shot }) => patchSegment(shot, '阿栀在左'),
    { what: '开场站位改了', before: '', after: '阿栀在左' },
    ({ shot }) => patchSegment(shot, ''),
  ],
  [
    '改这一场的时间',
    ({ scene }) => patchScene(scene.id, { time: '清晨' }),
    { what: '这一场的时间和光线改了', before: '雨夜', after: '清晨' },
    ({ scene }) => patchScene(scene.id, { time: '雨夜' }),
  ],
  [
    '改画风描述',
    ({ work }) => patch(`/api/works/${work.id}`, { styleDescription: '二维水墨' }),
    { what: '作品的画风描述改了', before: '二维赛璐璐', after: '二维水墨' },
    ({ work }) => patch(`/api/works/${work.id}`, { styleDescription: '二维赛璐璐' }),
  ],
  [
    '改画风类型',
    ({ work }) => patch(`/api/works/${work.id}`, { styleType: 'realistic' }),
    { what: '作品的画风类型改了', before: '动漫', after: '真人风格' },
    ({ work }) => patch(`/api/works/${work.id}`, { styleType: 'anime' }),
  ],
  [
    '造型改描述后重新定稿',
    async ({ look }) => {
      await patch(`/api/looks/${look.id}`, { description: '米色毛衣' });
      await reapprove(look);
    },
    {
      what: '阿栀的造型“校服”重新定稿到第 2 版',
      before: '描述：白衬衫',
      after: '描述：米色毛衣',
    },
    async ({ look }) => {
      await patch(`/api/looks/${look.id}`, { description: '白衬衫' });
      await reapprove(look);
    },
  ],
  [
    '改关键外貌后重新定稿',
    async ({ character, look }) => {
      await patch(`/api/characters/${character.id}`, { appearance: '短发' });
      await reapprove(look);
    },
    {
      what: '阿栀的造型“校服”重新定稿到第 2 版',
      before: '关键外貌：左眼下有一颗痣',
      after: '关键外貌：短发',
    },
    async ({ character, look }) => {
      await patch(`/api/characters/${character.id}`, { appearance: '左眼下有一颗痣' });
      await reapprove(look);
    },
  ],
  [
    '地点换图后重新定稿',
    async ({ location }) => {
      const latest = await me.read(location);
      await me.upload(location, 'wide', { replaces: latest.images[0]?.id });
      await reapprove(location);
    },
    { what: '地点“旧站台”重新定稿到第 2 版' },
    null,
  ],
  [
    '换音色',
    ({ character }) => patch(`/api/characters/${character.id}`, { voiceId: 'simulated:elder' }),
    { what: '阿栀的音色换了', before: '青年女声·沉静', after: '老年声' },
    ({ character }) =>
      patch(`/api/characters/${character.id}`, { voiceId: 'simulated:young-woman-calm' }),
  ],
  [
    '重做一句配音',
    async ({ shot }) => {
      const [line] = (await me.shotJobs(shot.id)).lines;
      await me.post(`/api/shots/${shot.id}/speech`, {
        requestId: crypto.randomUUID(),
        lines: [{ lineId: line?.lineId, fingerprint: line?.fingerprint }],
      });
      await completeJobs(studio);
    },
    { what: '台词的配音换了', before: '生成候选时用的那次，1.8 秒' },
    async ({ shot }) => {
      const [line] = (await me.shotJobs(shot.id)).lines;
      await me.send('POST', `/api/lines/${line?.lineId}/selection`, {
        body: { jobId: line?.takes[1]?.jobId, replaces: null },
      });
    },
  ],
  [
    '换一个造型',
    async ({ shot, character }) => {
      const coat = await me.approve(await me.readyLook(character.id, '雨衣'));
      await edit(shot, { cast: [{ characterId: character.id, lookId: coat.id }, shot.cast[1]] });
    },
    { what: '阿栀换了造型', before: '校服', after: '雨衣' },
    ({ shot }) => edit(shot, { cast: shot.cast }),
  ],
  [
    '换到还没定稿的造型',
    async ({ shot, character }) => {
      const draft = await me.newLook(character.id, '礼服');
      await edit(shot, { cast: [{ characterId: character.id, lookId: draft.id }, shot.cast[1]] });
    },
    { what: '阿栀换了造型', before: '校服', after: '礼服' },
    ({ shot }) => edit(shot, { cast: shot.cast }),
  ],
  [
    '换一个地点',
    async ({ work, scene }) => {
      const roof = await me.newLocation(work.id, '天台');
      await patchScene(scene.id, { locationId: roof.id });
    },
    { what: '地点换了', before: '旧站台', after: '天台' },
    ({ scene, location }) => patchScene(scene.id, { locationId: location.id }),
  ],
  [
    '加了别名，动作里的字认成了人',
    async ({ character }) => patch(`/api/characters/${character.id}`, { aliases: ['看向'] }),
    {
      what: '动作里，称呼指的人变了',
      before: '【阿栀】看向【陆沉】',
      after: '【阿栀】【阿栀】【陆沉】',
    },
    async ({ character }) => patch(`/api/characters/${character.id}`, { aliases: [] }),
  ],
];
const patchSegment = async (shot: Shot, blocking: string) => {
  const { segment } = await me.readShot(shot.id);
  const response = await me.send('PATCH', `/api/segments/${segment.id}`, {
    body: change(segment.version, { blocking }),
  });
  expect(response.statusCode).toBe(200);
};
const patchScene = async (id: string, changes: object) => {
  const { version } = await studio.db
    .selectFrom('scenes')
    .select('version')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  const response = await me.send('PATCH', `/api/scenes/${id}`, { body: change(version, changes) });
  expect(response.statusCode).toBe(200);
};

test.each(EXPIRING)(
  '%s：候选标为可能过期，说明原因和前后；改回去就恢复',
  async (_name, apply, expected, revert) => {
    const story = await newDialogue();
    await select(story.shot, story.first);
    await apply(story);
    const expired = await candidateOf(story.shot, story.first);
    expect(expired.expired).toBe(true);
    expect(expired.changes).toEqual([expect.objectContaining(expected)]);
    // 只是标出来：候选还在，仍然选用，没有自动重做。
    const now = await me.shotJobs(story.shot.id);
    expect(now.selection?.jobId).toBe(story.first);
    expect(now.jobs.filter((job) => job.status === 'queued')).toEqual([]);
    expect((await progressOf(story.episode.id)).shots[0]).toMatchObject({
      stage: 'expired',
      reasons: [expected.what],
    });
    if (!revert) return;
    await revert(story);
    expect(await candidateOf(story.shot, story.first)).toMatchObject({
      changes: [],
      expired: false,
    });
    expect((await progressOf(story.episode.id)).shots[0]?.stage).toBe('selected');
  },
);

test.each<[string, (story: Dialogue) => Promise<unknown>]>([
  // 从开场图开始拍出来的，在 apps/worker/test/first-frame.test.ts。
  ['后来选好了开场图，当时不是从它开始拍的', ({ shot }) => giveOpening(studio, shot)],
  [
    '写了白模，但是模型不收参考视频，里面又没有按秒动作',
    ({ shot }) => savePreviz(shot, 'camera(1, { look: [0, 1, 0] })'),
  ],
  [
    '把说之前停多久照平常的 0.3 秒再写一遍',
    ({ shot }) => edit(shot, { lines: shot.lines.map((line) => ({ ...line, pauseMs: 300 })) }),
  ],
  [
    '写了英文的拍摄说明，但这个模型不看它',
    ({ shot }) =>
      edit(shot, {
        english: {
          ...{ text: '阿栀 turns.', sound: 'rain' },
          source: {
            ...{ action: shot.action, cameraPosition: '', lens: '', composition: '' },
            ...{ eyeline: '', focus: '', time: '雨夜', blocking: '' },
          },
        },
      }),
  ],
  [
    // 模拟的声音用不上。真的在 minimax-speech.test.ts。
    '用模拟声音的改了怎么念',
    async ({ character, shot }) => {
      const delivery = { ...AUTO_LINE, emotion: 'angry', sounds: [{ at: 0, sound: 'gasp' }] };
      await edit(shot, { lines: shot.lines.map((line) => ({ ...line, delivery })) });
      await patch(`/api/characters/${character.id}`, { delivery: { speed: 120 } });
    },
  ],
  [
    '只加了别名',
    ({ character }) => patch(`/api/characters/${character.id}`, { aliases: ['小栀'] }),
  ],
  [
    '改了称呼，镜头里跟着改，也重新定稿',
    async ({ character, look, shot }) => {
      await patch(`/api/characters/${character.id}`, { name: '林阿栀' });
      await reapprove(look);
      await edit(shot, { action: '林阿栀看向陆沉' });
    },
  ],
  [
    '造型和地点只改了名称并重新定稿',
    async ({ look, location }) => {
      await patch(`/api/looks/${look.id}`, { name: '夏季校服' });
      await patch(`/api/locations/${location.id}`, { name: '废弃站台' });
      await reapprove(look);
      await reapprove(location);
    },
  ],
  [
    '只改草稿，还没重新定稿',
    async ({ look, location, character }) => {
      await patch(`/api/looks/${look.id}`, { description: '米色毛衣' });
      await patch(`/api/characters/${character.id}`, { appearance: '短发' });
      await me.upload(location, 'other');
    },
  ],
  [
    '加了不会发送的图并重新定稿',
    async ({ location }) => {
      await me.upload(location, 'other');
      await reapprove(location);
    },
  ],
  [
    '调整镜头、场和集的顺序',
    async ({ work, episode, scene, shot, location }) => {
      const second = await me.newShot(scene.id);
      await me.send('POST', `/api/shots/${shot.id}/move`, { body: { after: second.id } });
      const later = await me.newScene(episode.id, location.id, '清晨');
      await me.send('POST', `/api/scenes/${scene.id}/move`, { body: { after: later.id } });
      const next = await me.newEpisode(work.id);
      await me.send('POST', `/api/episodes/${episode.id}/move`, { body: { after: next.id } });
      await me.send('DELETE', `/api/shots/${second.id}`);
    },
  ],
  ['出场角色换先后', ({ shot }) => edit(shot, { cast: [...shot.cast].reverse() })],
  [
    '改作品名称、预算和集的标题',
    async ({ work, episode }) => {
      await patch(`/api/works/${work.id}`, { name: '新名字', budgetLimitCents: 99_999 });
      await patch(`/api/episodes/${episode.id}`, { title: '新标题' });
    },
  ],
  [
    '停用角色和地点',
    async ({ character, location }) => {
      await me.send('POST', `/api/characters/${character.id}/disable`);
      await me.send('POST', `/api/locations/${location.id}/disable`);
    },
  ],
  [
    '改了又改回来',
    async ({ shot }) => {
      await edit(shot, { action: '别的' });
      await edit(shot, { action: ` ${shot.action} ` });
    },
  ],
])('%s：不算过期', async (_name, apply) => {
  const story = await newDialogue();
  await select(story.shot, story.first);
  await apply(story);
  expect(await candidateOf(story.shot, story.first)).toMatchObject({ changes: [], expired: false });
  const { lines } = await me.shotJobs(story.shot.id);
  expect(lines.map((line) => line.takes[0]?.expired)).toEqual([false, false]);
});

test('改动只影响用到它的镜头', async () => {
  const story = await newDialogue();
  const { scene, shot, first, character, look, episode } = story;
  const other = await me.saveShot(await me.newShot(scene.id), {
    action: '抬头',
    cast: [{ characterId: character.id, lookId: look.id }],
  });
  const second = await generate(other);
  await select(shot, first);
  await select(other, second);
  const stages = async () => (await progressOf(episode.id)).shots.map((one) => one.stage);
  await edit(shot, { lines: [{ ...shot.lines[0], text: '你骗我。' }, shot.lines[1]] });
  expect(await stages()).toEqual(['expired', 'selected']);
  await patch(`/api/looks/${story.otherLook.id}`, { description: '灰色风衣' });
  await reapprove(story.otherLook);
  expect(await stages()).toEqual(['expired', 'selected']);
  await patch(`/api/looks/${look.id}`, { description: '米色毛衣' });
  await reapprove(look);
  expect(await stages()).toEqual(['expired', 'expired']);
});

test('排在前面的人不出场了，后面的人编号跟着变，但只算这一处改动', async () => {
  const { shot } = await newDialogue();
  const [, second] = shot.cast;
  const saved = await edit(shot, { action: '陆沉抬头', lines: [] });
  const jobId = await generate(saved);
  await edit(shot, { cast: [second] });
  expect((await candidateOf(shot, jobId)).changes).toEqual([
    { what: '出场角色变了', before: '阿栀、陆沉', after: '陆沉' },
  ]);
});

test('确认改动不影响后不再提示；再次改动又会提示；改回确认时的样子仍然有效', async () => {
  const { shot, first, episode } = await newDialogue();
  await select(shot, first);
  await edit(shot, { action: '阿栀转身' });
  const seen = await candidateOf(shot, first);
  expect((await accept(first, seen)).statusCode).toBe(204);
  const accepted = await candidateOf(shot, first);
  expect(accepted).toMatchObject({ expired: false, accepted: { by: 'owner' } });
  // 改动仍然看得到，只是不再提示。
  expect(accepted.changes).toHaveLength(1);
  expect((await progressOf(episode.id)).shots[0]?.stage).toBe('selected');

  await edit(shot, { size: 'close' });
  const again = await candidateOf(shot, first);
  expect(again).toMatchObject({ expired: true, accepted: null });
  expect(again.changes.map((one) => one.what)).toEqual(['景别改了', '动作改了']);
  // 拿着旧的内容确认，不算数。
  const stale = await accept(first, seen);
  expect([stale.statusCode, stale.json().error]).toEqual([409, 'version_conflict']);

  await edit(shot, { size: null });
  expect(await candidateOf(shot, first)).toMatchObject({ expired: false });
  await edit(shot, { action: '阿栀跑开' });
  expect(await candidateOf(shot, first)).toMatchObject({ expired: true });
});

/** 重做第一句配音，等它完成。 */
const respeak = async (shot: Shot) => {
  const [line] = (await me.shotJobs(shot.id)).lines;
  await me.post(`/api/shots/${shot.id}/speech`, {
    requestId: crypto.randomUUID(),
    lines: [{ lineId: line?.lineId, fingerprint: line?.fingerprint }],
  });
  await completeJobs(studio);
};
const describeAgain = async (target: Reference, path: string, description: string) => {
  await patch(`/api/${path}/${target.id}`, { description });
  await reapprove(target);
};

/** 先做的改动，确认不影响；之后又做的改动，应当怎样说明；最后怎样改回确认时的样子。 */
const AGAIN: [
  string,
  (story: Dialogue) => Promise<{
    later: () => Promise<unknown>;
    since: { what: string; before?: string; after?: string }[];
    undo?: () => Promise<unknown>;
  }>,
][] = [
  [
    '换上的地点又重新定稿',
    async ({ work, scene }) => {
      const pier = await me.newLocation(work.id, '码头');
      await me.upload(pier, 'wide');
      await describeAgain(pier, 'locations', '清晨的码头');
      await patchScene(scene.id, { locationId: pier.id });
      return {
        later: () => describeAgain(pier, 'locations', '着火了'),
        since: [{ what: '“码头”的描述改了', before: '清晨的码头', after: '着火了' }],
        undo: () => describeAgain(pier, 'locations', '清晨的码头'),
      };
    },
  ],
  [
    '换上的地点又换了图',
    async ({ work, scene }) => {
      const pier = await me.newLocation(work.id, '码头');
      await me.upload(pier, 'wide');
      await reapprove(pier);
      await patchScene(scene.id, { locationId: pier.id });
      return {
        later: async () => {
          await me.upload(pier, 'wide', { replaces: (await me.read(pier)).images[0]?.id });
          await reapprove(pier);
        },
        since: [{ what: '“码头”的参考图换了' }],
      };
    },
  ],
  [
    '换上的造型又重新定稿',
    async ({ shot, character }) => {
      const dress = await me.approve(await me.readyLook(character.id, '礼服'));
      const { description } = dress;
      await edit(shot, { cast: [{ characterId: character.id, lookId: dress.id }, shot.cast[1]] });
      return {
        later: () => describeAgain(dress, 'looks', '黑裙'),
        since: [{ what: '阿栀的造型描述改了', before: description, after: '黑裙' }],
        undo: () => describeAgain(dress, 'looks', description),
      };
    },
  ],
  [
    '加进来的人又换了造型',
    async ({ shot, work }) => {
      const extra = await me.newCharacter(work.id, '老周');
      const coat = await me.approve(await me.readyLook(extra.id, '雨衣'));
      const suit = await me.approve(await me.readyLook(extra.id, '西装'));
      const wear = (look: Reference) =>
        edit(shot, { cast: [...shot.cast, { characterId: extra.id, lookId: look.id }] });
      await wear(coat);
      return {
        later: () => wear(suit),
        since: [{ what: '老周的造型换了', before: '雨衣', after: '西装' }],
        undo: () => wear(coat),
      };
    },
  ],
  [
    '加的一句台词又改语气和画外音',
    async ({ shot }) => {
      const added = { ...shot.lines[0], id: crypto.randomUUID(), text: '走吧。' };
      await edit(shot, { lines: [...shot.lines, added] });
      return {
        later: () =>
          edit(shot, { lines: [...shot.lines, { ...added, tone: '哽咽', offscreen: true }] }),
        since: [
          { what: '“走吧。”的语气改了', before: '', after: '哽咽' },
          { what: '“走吧。”的画外音设置改了', before: '画面里说', after: '画外音' },
        ],
        undo: () => edit(shot, { lines: [...shot.lines, added] }),
      };
    },
  ],
  [
    '加的一句台词又挪到最前',
    async ({ shot }) => {
      const added = { ...shot.lines[0], id: crypto.randomUUID(), text: '走吧。' };
      await edit(shot, { lines: [...shot.lines, added] });
      return {
        later: () => edit(shot, { lines: [added, ...shot.lines] }),
        since: [
          {
            what: '台词的先后改了',
            before: '阿栀：你说过会等我的。\n陆沉：我等了三年。\n阿栀：走吧。',
            after: '阿栀：走吧。\n阿栀：你说过会等我的。\n陆沉：我等了三年。',
          },
        ],
        undo: () => edit(shot, { lines: [...shot.lines, added] }),
      };
    },
  ],
  [
    '加了和原来一样的一句台词，又删掉原来那句',
    async ({ shot }) => {
      const added = { ...shot.lines[0], id: crypto.randomUUID() };
      await edit(shot, { lines: [...shot.lines, added] });
      return {
        later: () => edit(shot, { lines: [shot.lines[1], added] }),
        since: [{ what: '台词少了一句', before: '阿栀：你说过会等我的。', after: '（已删除）' }],
      };
    },
  ],
  [
    '加的一句台词之后又加一句',
    async ({ shot }) => {
      const added = { ...shot.lines[0], id: crypto.randomUUID(), text: '走吧。' };
      const more = { ...added, id: crypto.randomUUID(), text: '快点。' };
      await edit(shot, { lines: [...shot.lines, added] });
      return {
        later: () => edit(shot, { lines: [more, ...shot.lines, added] }),
        // 原来几句的先后没有变，不另外说先后。
        since: [{ what: '台词多了一句', after: '阿栀：快点。' }],
        undo: () => edit(shot, { lines: [...shot.lines, added] }),
      };
    },
  ],
  [
    '台词改了、配音也确认了，再换音色',
    async ({ shot, character }) => {
      await edit(shot, { lines: [{ ...shot.lines[0], text: '你骗我。' }, shot.lines[1]] });
      const [line] = (await me.shotJobs(shot.id)).lines;
      const take = line?.takes[0] as Take;
      await accept(take.jobId, take);
      const speakAs = (voiceId: string) => patch(`/api/characters/${character.id}`, { voiceId });
      return {
        later: () => speakAs('simulated:elder'),
        // 配音还是那一次，只说音色。
        since: [{ what: '阿栀的音色换了', before: '青年女声·沉静', after: '老年声' }],
        undo: () => speakAs('simulated:young-woman-calm'),
      };
    },
  ],
  [
    '台词改了之后又换音色',
    async ({ shot, character }) => {
      await edit(shot, { lines: [{ ...shot.lines[0], text: '你骗我。' }, shot.lines[1]] });
      const speakAs = (voiceId: string) => patch(`/api/characters/${character.id}`, { voiceId });
      return {
        later: () => speakAs('simulated:elder'),
        since: [
          {
            what: '阿栀的音色换了',
            before: '青年女声·沉静',
            after: '老年声',
          },
        ],
        undo: () => speakAs('simulated:young-woman-calm'),
      };
    },
  ],
  [
    '音色换了之后又用同一音色重做',
    async ({ shot, character }) => {
      await patch(`/api/characters/${character.id}`, { voiceId: 'simulated:elder' });
      await respeak(shot);
      return {
        later: () => respeak(shot),
        since: [{ what: '台词的配音换了' }],
      };
    },
  ],
  [
    '确认过的又改成别的，另一处改回去了',
    async ({ shot }) => {
      await edit(shot, { action: '阿栀转身', size: 'close' });
      return {
        later: () => edit(shot, { action: '阿栀跑开', size: null }),
        since: [
          { what: '动作改了', before: '阿栀转身', after: '阿栀跑开' },
          { what: '景别改了，后来又改回去了', before: '特写', after: '不指定' },
        ],
        undo: () => edit(shot, { action: '阿栀转身', size: 'close' }),
      };
    },
  ],
];
test.each(AGAIN)(
  '确认不影响之后，%s：重新提示，写清确认之后又改了什么；改回去仍然有效',
  async (_name, prepare) => {
    const story = await newDialogue();
    const { shot, first } = story;
    const { later, since, undo } = await prepare(story);
    const seen = await candidateOf(shot, first);
    expect(seen).toMatchObject({ expired: true, since: null });
    expect((await accept(first, seen)).statusCode).toBe(204);
    expect(await candidateOf(shot, first)).toMatchObject({ expired: false, since: null });
    await later();
    const again = await candidateOf(shot, first);
    expect(again).toMatchObject({ expired: true, accepted: null, since: { by: 'owner' } });
    expect(again.since?.changes).toHaveLength(since.length);
    expect(again.since?.changes).toEqual(since.map((one) => expect.objectContaining(one)));
    if (!undo) return;
    await undo();
    expect(await candidateOf(shot, first)).toMatchObject({ expired: false, since: null });
  },
);

/** 改动之后，视频和配音各确认一次“没影响，继续用”。先后不同，结果应当一样。 */
const SPOKEN: [string, (story: Dialogue) => Promise<unknown>][] = [
  [
    '台词改了',
    ({ shot }) => edit(shot, { lines: [{ ...shot.lines[0], text: '你骗我。' }, shot.lines[1]] }),
  ],
  [
    '音色和动作改了',
    async ({ shot, character }) => {
      await patch(`/api/characters/${character.id}`, { voiceId: 'simulated:elder' });
      await edit(shot, { action: '阿栀转身' });
    },
  ],
  [
    '台词和音色都改了',
    async ({ shot, character }) => {
      await patch(`/api/characters/${character.id}`, { voiceId: 'simulated:elder' });
      await edit(shot, { lines: [{ ...shot.lines[0], text: '你骗我。' }, shot.lines[1]] });
    },
  ],
  [
    '台词换了人说',
    ({ shot, other }) =>
      edit(shot, { lines: [{ ...shot.lines[0], characterId: other.id }, shot.lines[1]] }),
  ],
  [
    '改选了更早的一次，又改了台词和音色',
    async ({ shot, character }) => {
      const lineId = shot.lines[0]?.id;
      const [oldest] = (await me.shotJobs(shot.id)).lines[0]?.takes ?? [];
      await respeak(shot);
      // 候选用的是最早的一次，现在选用的是后来的另一次。
      const [newest] = (await me.shotJobs(shot.id)).lines[0]?.takes ?? [];
      expect(newest?.jobId).not.toBe(oldest?.jobId);
      await me.send('POST', `/api/lines/${lineId}/selection`, {
        body: { jobId: newest?.jobId, replaces: null },
      });
      await patch(`/api/characters/${character.id}`, { voiceId: 'simulated:elder' });
      await edit(shot, { lines: [{ ...shot.lines[0], text: '你骗我。' }, shot.lines[1]] });
    },
  ],
  [
    '新加的一句配好音，又改了它的语气和音色',
    async ({ shot, character }) => {
      const added = { ...shot.lines[0], id: crypto.randomUUID(), text: '走吧。' };
      const lines = [added, ...shot.lines];
      await edit(shot, { lines });
      await respeak(shot);
      await patch(`/api/characters/${character.id}`, { voiceId: 'simulated:elder' });
      await edit(shot, { lines: [{ ...added, tone: '哽咽' }, ...shot.lines] });
    },
  ],
];
const ORDERS = ['视频、配音', '配音、视频', '视频、配音、视频', '配音、视频、配音'] as const;
test.each(SPOKEN.flatMap(([name, apply]) => ORDERS.map((order) => [name, order, apply] as const)))(
  '%s，按“%s”的顺序确认：都不再提示，换成另一次配音才重新提示',
  async (_name, order, apply) => {
    const story = await newDialogue();
    const { shot, first } = story;
    await select(shot, first);
    await apply(story);
    const confirmTakes = async () => {
      for (const { takes, currentId } of (await me.shotJobs(shot.id)).lines) {
        const take = takes.find(({ jobId }) => jobId === currentId);
        if (take?.expired) expect((await accept(take.jobId, take)).statusCode).toBe(204);
      }
    };
    const confirmVideo = async () => {
      const candidate = await candidateOf(shot, first);
      if (candidate.expired) expect((await accept(first, candidate)).statusCode).toBe(204);
    };
    for (const step of order.split('、')) await (step === '视频' ? confirmVideo() : confirmTakes());
    // 该确认的都确认过一次，就不会再冒出别的提示。
    expect(await candidateOf(shot, first)).toMatchObject({ expired: false, since: null });
    const { lines } = await me.shotJobs(shot.id);
    expect(lines.every((line) => line.take)).toBe(true);

    // 真的换了另一次，就要提示。
    await respeak(shot);
    const [line] = (await me.shotJobs(shot.id)).lines;
    if (line?.currentId !== line?.takes[0]?.jobId) {
      await me.send('POST', `/api/lines/${line?.lineId}/selection`, {
        body: { jobId: line?.takes[0]?.jobId, replaces: line?.selection?.jobId ?? null },
      });
    }
    const again = await candidateOf(shot, first);
    expect(again.expired).toBe(true);
    expect(again.since?.changes.map(({ what }) => what).join()).toMatch(/的(配音|音色)换了/);
  },
);

test('三人同场，原来就在场的人换图、改描述后重新定稿：确认之后只换出场先后，不重新提示', async () => {
  const { shot, work, otherLook } = await newDialogue();
  const extra = await me.newCharacter(work.id, '老周');
  const coat = await me.approve(await me.readyLook(extra.id, '雨衣'));
  const cast = [...shot.cast, { characterId: extra.id, lookId: coat.id }];
  await edit(shot, { cast });
  const jobId = await generate(shot);
  const change = async (look: Reference, description: string) => {
    for (const purpose of ['side', 'front'] as const) {
      const old = (await me.read(look)).images.find((image) => image.purpose === purpose);
      await me.upload(look, purpose, { replaces: old?.id });
    }
    await describeAgain(look, 'looks', description);
  };
  for (const look of [coat, otherLook]) await change(look, '新外套');
  await accept(jobId, await candidateOf(shot, jobId));
  // 换了先后，舍去的侧面图就不是同一个人的。
  for (const order of [[...cast].reverse(), [cast[1], cast[2], cast[0]], cast]) {
    await edit(shot, { cast: order });
    expect(await candidateOf(shot, jobId)).toMatchObject({ expired: false, since: null });
  }
  await change(coat, '旧外套');
  const { since } = await candidateOf(shot, jobId);
  expect(since?.changes).toEqual([
    expect.objectContaining({
      what: '老周的造型“雨衣”重新定稿到第 3 版',
      before: '描述：新外套',
      after: '描述：旧外套',
    }),
  ]);
});

test('加了第三个人，图太多要舍去一张：确认之后换出场先后、换舍去的那张图，都不重新提示', async () => {
  const { shot, first, work } = await newDialogue();
  const extra = await me.newCharacter(work.id, '老周');
  const coat = await me.approve(await me.readyLook(extra.id, '雨衣'));
  const cast = [...shot.cast, { characterId: extra.id, lookId: coat.id }];
  await edit(shot, { cast });
  // 舍去的是最后一个人的侧面。
  const omitted = async () => (await me.preview(shot)).notes.join();
  expect(await omitted()).toMatch(/最多 9 张，这次没有带：老周·雨衣.*侧面/);
  await accept(first, await candidateOf(shot, first));

  await edit(shot, { cast: [...cast].reverse() });
  expect(await omitted()).toMatch(/这次没有带：阿栀·校服.*侧面/);
  expect(await candidateOf(shot, first)).toMatchObject({ expired: false, since: null });
  await edit(shot, { cast });

  const replace = async (purpose: 'side' | 'front', color: string) => {
    const old = (await me.read(coat)).images.find((image) => image.purpose === purpose);
    await me.upload(coat, purpose, { replaces: old?.id, bytes: await makeImage({ color }) });
    await reapprove(coat);
  };
  await replace('side', '#a00');
  expect(await candidateOf(shot, first)).toMatchObject({ expired: false, since: null });
  // 换了真的会发送的图，才重新提示。
  await replace('front', '#0a0');
  expect(await candidateOf(shot, first)).toMatchObject({
    expired: true,
    since: { changes: [{ what: '老周的参考图换了' }] },
  });
});

test('配音还没有确认时重做、但没有换上：视频的确认仍然有效，换上之后才重新提示', async () => {
  const { shot, first } = await newDialogue();
  const [line] = (await me.shotJobs(shot.id)).lines;
  const choose = (jobId = '', replaces: string | null = null) =>
    me.send('POST', `/api/lines/${line?.lineId}/selection`, { body: { jobId, replaces } });
  await choose(line?.takes[0]?.jobId);
  await edit(shot, { lines: [{ ...shot.lines[0], text: '你骗我。' }, shot.lines[1]] });
  await accept(first, await candidateOf(shot, first));
  await respeak(shot);
  expect(await candidateOf(shot, first)).toMatchObject({ expired: false });
  const [now] = (await me.shotJobs(shot.id)).lines;
  await choose(now?.takes[0]?.jobId, now?.selection?.jobId);
  expect(await candidateOf(shot, first)).toMatchObject({
    expired: true,
    since: { changes: [{ what: '台词的配音换了' }] },
  });
});

test('换到同名的新地点：标为可能过期，说明是另一个地点', async () => {
  const { work, scene, location, shot, first } = await newDialogue();
  await patch(`/api/locations/${location.id}`, { name: '旧站台（旧）' });
  const same = await me.newLocation(work.id, '旧站台');
  await me.upload(same, 'wide');
  await reapprove(same);
  await patchScene(scene.id, { locationId: same.id });
  expect(await candidateOf(shot, first)).toMatchObject({
    expired: true,
    changes: [{ what: '地点换了', before: '旧站台', after: '旧站台（同名的另一个地点）' }],
  });
});

test('删掉一句台词再原样加回来：写明内容相同，不当成一句少了、一句多了', async () => {
  const { shot, first } = await newDialogue();
  const [line, other] = shot.lines;
  await edit(shot, { lines: [other] });
  await edit(shot, { lines: [{ ...line, id: crypto.randomUUID() }, other] });
  expect((await candidateOf(shot, first)).changes).toEqual([
    {
      what: '台词删掉后又重新加了一句，内容相同',
      before: '阿栀：你说过会等我的。',
      after: '阿栀：你说过会等我的。（算新的一句，还没有配音）',
    },
  ]);
});

test('删掉一句台词再加回来，但放到了别处：同时写明先后改了', async () => {
  const { shot, first } = await newDialogue();
  const [line, other] = shot.lines;
  await edit(shot, { lines: [other, { ...line, id: crypto.randomUUID() }] });
  expect((await candidateOf(shot, first)).changes.map(({ what }) => what)).toEqual([
    '台词删掉后又重新加了一句，内容相同',
    '台词的先后改了',
  ]);
});

test('确认只对这一个候选有效', async () => {
  const { shot, first } = await newDialogue();
  const second = await generate(shot);
  await edit(shot, { action: '阿栀转身' });
  await accept(first, await candidateOf(shot, first));
  expect((await candidateOf(shot, first)).expired).toBe(false);
  expect((await candidateOf(shot, second)).expired).toBe(true);
});

test('配音：能选回更早的一次，选用后新的不会替换，取消后又自动用最新的', async () => {
  const { shot } = await newDialogue();
  const lineId = shot.lines[0]?.id ?? '';
  const speech = async () => {
    const found = (await me.shotJobs(shot.id)).lines.find((line) => line.lineId === lineId);
    if (!found) throw new Error('没有这句台词');
    return found;
  };
  const choose = (jobId: string | null, replaces: string | null = null) =>
    me.send('POST', `/api/lines/${lineId}/selection`, { body: { jobId, replaces } });
  const [oldest] = (await speech()).takes;
  await me.speak(shot.id);
  await completeJobs(studio);
  const [newest] = (await speech()).takes;
  // 没有选用时自动用最新的。
  expect((await speech()).currentId).toBe(newest?.jobId);
  expect((await choose(oldest?.jobId ?? '')).statusCode).toBe(204);
  expect(await speech()).toMatchObject({
    currentId: oldest?.jobId,
    selection: { jobId: oldest?.jobId, by: 'owner' },
    take: { mediaId: oldest?.result.mediaId },
  });
  await me.speak(shot.id);
  await completeJobs(studio);
  expect((await speech()).currentId).toBe(oldest?.jobId);
  expect((await speech()).takes).toHaveLength(3);
  // 生成视频用的也是选用的这一次。
  const jobId = await generate(shot);
  const { input } = await studio.db
    .selectFrom('jobs')
    .select('input')
    .where('id', '=', jobId)
    .executeTakeFirstOrThrow();
  expect(JSON.stringify(input)).toContain(oldest?.jobId);
  await choose(null, oldest?.jobId ?? null);
  expect((await speech()).currentId).toBe((await speech()).takes[0]?.jobId);
});

test('配音过期后不能直接拿去生成；确认继续用之后可以，再改又不行', async () => {
  const { shot } = await newDialogue();
  const [line, other] = shot.lines;
  const changed = await edit(shot, { lines: [{ ...line, text: '你说过会等我的！' }, other] });
  const speech = async () => (await me.shotJobs(shot.id)).lines[0];
  const expired = await speech();
  expect(expired).toMatchObject({ take: null, currentId: expired?.takes[0]?.jobId });
  expect(expired?.takes[0]).toMatchObject({
    expired: true,
    changes: [{ what: '台词改了', before: '你说过会等我的。', after: '你说过会等我的！' }],
  });
  expect((await me.preview(changed)).problems).toEqual([
    '镜头 1 有 1 句台词的配音可能过期，请在“配音”里确认继续用，或者重做',
  ]);
  const take = expired?.takes[0];
  if (!take) throw new Error('没有配音');
  expect((await accept(take.jobId, take)).statusCode).toBe(204);
  expect((await speech())?.take?.mediaId).toBe(take.result.mediaId);
  await generate(changed);
  await edit(shot, { lines: [{ ...line, text: '你说过的！' }, other] });
  expect((await speech())?.take).toBeNull();
});

test('没有选用时，自动用最新的、没有过期的，不一定是最新的一次', async () => {
  const { shot } = await newDialogue();
  const [line, other] = shot.lines;
  const speech = async () => (await me.shotJobs(shot.id)).lines[0];
  const original = (await speech())?.currentId;
  await edit(shot, { lines: [{ ...line, text: '你骗我。' }, other] });
  await me.speak(shot.id);
  await completeJobs(studio);
  expect((await speech())?.currentId).not.toBe(original);
  await edit(shot, { lines: shot.lines });
  expect(await speech()).toMatchObject({ currentId: original, take: expect.anything() });
});

test('选用了一次之后，别的页面重做过，没刷新的页面不会再花一次钱', async () => {
  const { shot } = await newDialogue();
  const [line] = (await me.shotJobs(shot.id)).lines;
  await me.send('POST', `/api/lines/${line?.lineId}/selection`, {
    body: { jobId: line?.takes[0]?.jobId, replaces: null },
  });
  const redo = () =>
    me.send('POST', `/api/shots/${shot.id}/speech`, {
      body: {
        requestId: crypto.randomUUID(),
        lines: [{ lineId: line?.lineId, fingerprint: line?.fingerprint }],
      },
    });
  expect((await redo()).statusCode).toBe(201);
  await completeJobs(studio);
  expect((await redo()).json().error).toBe('quote_changed');
});

test('选用的配音过期时仍然是它，不会悄悄换成别的', async () => {
  const { shot, character } = await newDialogue();
  const lineId = shot.lines[0]?.id ?? '';
  const speech = async () => (await me.shotJobs(shot.id)).lines[0];
  const first = (await speech())?.takes[0]?.jobId ?? '';
  await me.send('POST', `/api/lines/${lineId}/selection`, {
    body: { jobId: first, replaces: null },
  });
  await patch(`/api/characters/${character.id}`, { voiceId: 'simulated:elder' });
  await me.speak(shot.id);
  await completeJobs(studio);
  expect(await speech()).toMatchObject({ currentId: first, take: null });
  // 再重做也没有用，所以改成提示选用新的。
  const { problems, links } = await me.preview(shot);
  const text = '镜头 1 有 1 句台词已经有新的配音，请在“配音”里选用它';
  expect(problems).toEqual([text]);
  expect(links).toEqual([{ text, kind: 'speech', id: shot.id }]);
  expect((await speech())?.takes.map((take) => [take.voice, take.expired])).toEqual([
    ['老年声', false],
    ['青年女声·沉静', true],
  ]);
});

test('集的总览：每一步都分得清，花费是这一集现有镜头的合计', async () => {
  const story = await newDialogue();
  const { shot, first, scene, episode, character, look } = story;
  const cast = [{ characterId: character.id, lookId: look.id }];
  const line = { characterId: character.id, text: '好。', tone: '', offscreen: false };
  const empty = await me.newShot(scene.id);
  const silent = await me.saveShot(await me.newShot(scene.id), {
    cast,
    action: '抬头',
    lines: [{ ...line, id: crypto.randomUUID() }],
  });
  const ready = await me.saveShot(await me.newShot(scene.id), { cast, action: '抬头' });
  const progress = await progressOf(episode.id);
  expect(progress.shots).toEqual([
    {
      shotId: shot.id,
      stage: 'to_select',
      reasons: [],
      candidates: 1,
      hasSelection: false,
      onlyCandidate: first,
      speech: { lines: 2, ready: 2 },
      videoId: (await candidateOf(shot, first)).result.mediaId,
      videoAtMs: 0,
      active: null,
      attentionJobId: null,
      attentionHeld: false,
      failure: null,
    },
    {
      shotId: empty.id,
      stage: 'incomplete',
      reasons: ['镜头 2 的动作和台词都是空的，请至少写一样'],
      candidates: 0,
      hasSelection: false,
      onlyCandidate: null,
      speech: { lines: 0, ready: 0 },
      videoId: null,
      videoAtMs: 0,
      active: null,
      attentionJobId: null,
      attentionHeld: false,
      failure: null,
    },
    {
      shotId: silent.id,
      stage: 'no_speech',
      reasons: ['镜头 3 有 1 句台词还没有配音'],
      candidates: 0,
      hasSelection: false,
      onlyCandidate: null,
      speech: { lines: 1, ready: 0 },
      videoId: null,
      videoAtMs: 0,
      active: null,
      attentionJobId: null,
      attentionHeld: false,
      failure: null,
    },
    {
      shotId: ready.id,
      stage: 'not_generated',
      reasons: [],
      candidates: 0,
      hasSelection: false,
      onlyCandidate: null,
      speech: { lines: 0, ready: 0 },
      videoId: null,
      videoAtMs: 0,
      active: null,
      attentionJobId: null,
      attentionHeld: false,
      failure: null,
    },
  ]);
  expect(progress.spending.simulated).toEqual({ reservedCents: 0, settledCents: 442 });

  await select(shot, first);
  const waiting = await me.submitVideo(ready);
  const later = await progressOf(episode.id);
  expect(later.shots.map((one) => [one.stage, one.active])).toEqual([
    ['selected', null],
    ['incomplete', null],
    ['no_speech', null],
    ['not_generated', 'busy'],
  ]);
  const { db } = studio;
  await db.updateTable('jobs').set({ status: 'unknown' }).where('id', '=', waiting.id).execute();
  expect((await progressOf(episode.id)).shots[3]).toMatchObject({
    active: null,
    attentionJobId: waiting.id,
    attentionHeld: false,
  });
  // 全部候选都过期、也没有选用时，同样标出来。
  await select(shot, null, first);
  await edit(shot, { action: '转身' });
  expect((await progressOf(episode.id)).shots[0]?.stage).toBe('expired');
});

test('一段里有几个镜头时，原因写明是哪个镜头', async () => {
  const { scene, shot, episode } = await me.newReadyShot();
  const second = await me.saveShot(await me.newShot(scene.id), { action: '灯灭了' });
  await studio.db
    .updateTable('shots')
    .set({ segment_id: shot.segment.id })
    .where('id', '=', second.id)
    .execute();
  const jobId = await generate(shot);
  // 两个镜头合成一段，视频的钱只算一次。
  const { spending } = await progressOf(episode.id);
  expect(spending.simulated).toEqual({ reservedCents: 0, settledCents: 500 });
  await edit(second, { action: '灯亮了' });
  expect((await candidateOf(shot, jobId)).changes.map((one) => one.what)).toEqual([
    '镜头 2 的动作改了',
  ]);
  await edit(second, { action: '灯灭了' });
  await me.send('DELETE', `/api/shots/${second.id}`);
  expect((await candidateOf(shot, jobId)).changes).toEqual([
    {
      what: '这一段包含的镜头变了',
      before: '镜头 1、镜头 2',
      after: '镜头 1',
    },
  ]);
});

test('换过的图能看到前后', async () => {
  const { shot, first, location } = await newDialogue();
  const before = (await me.read(location)).images[0]?.id;
  await me.upload(location, 'wide', {
    replaces: before,
    bytes: await makeImage({ color: '#a00' }),
  });
  const latest = await reapprove(location);
  expect((await candidateOf(shot, first)).changes[0]).toMatchObject({
    beforeImages: [before],
    afterImages: [latest.images[0]?.id],
  });
});

test('一集有很多镜头时，总览也很快', async () => {
  const story = await newDialogue();
  for (let count = 1; count < 20; count += 1) {
    await me.saveShot(await me.newShot(story.scene.id), {
      action: '阿栀抬头',
      cast: story.shot.cast,
    });
  }
  const started = performance.now();
  expect((await progressOf(story.episode.id)).shots).toHaveLength(20);
  const took = performance.now() - started;
  console.info(`20 个镜头的总览用了 ${Math.round(took)} 毫秒`);
  expect(took).toBeLessThan(3000);
});

test('还没定稿、改了没有重新定稿时，提示里带着去哪里处理；没有预算时总览里看得到', async () => {
  const { shot, scene, character, look, work, episode } = await newDialogue();
  const dress = await me.newLook(character.id, '礼服');
  const roof = await me.newLocation(work.id, '天台');
  await patch(`/api/looks/${look.id}`, { description: '米色毛衣' });
  const { notes, links } = await me.preview(shot);
  expect(links).toEqual([{ text: notes[0], kind: 'look', id: look.id }]);
  expect(notes[0]).toContain('仍用第 1 版定稿，重新定稿后才会提示可能过期');
  await patchScene(scene.id, { locationId: roof.id });
  await edit(shot, { cast: [{ characterId: character.id, lookId: dress.id }, shot.cast[1]] });
  expect((await me.preview(shot)).links).toEqual([
    { text: '造型“阿栀·礼服”还没有定稿', kind: 'look', id: dress.id },
    { text: '地点“天台”还没有定稿', kind: 'location', id: roof.id },
  ]);
  expect((await progressOf(episode.id)).budgetLimitCents).toBe(100_000);
  await patch(`/api/works/${work.id}`, { budgetLimitCents: null });
  expect((await progressOf(episode.id)).budgetLimitCents).toBeNull();
});

test('段里加进来的镜头，确认之后内容又改了，也会重新提示', async () => {
  const { scene, shot } = await me.newReadyShot();
  const jobId = await generate(shot);
  const second = await me.saveShot(await me.newShot(scene.id), { action: '灯灭了' });
  await studio.db
    .updateTable('shots')
    .set({ segment_id: shot.segment.id })
    .where('id', '=', second.id)
    .execute();
  await accept(jobId, await candidateOf(shot, jobId));
  expect((await candidateOf(shot, jobId)).expired).toBe(false);
  await edit(second, { action: '灯亮了' });
  expect(await candidateOf(shot, jobId)).toMatchObject({
    expired: true,
    since: { changes: [{ what: '镜头 2 的内容改了', before: '灯灭了', after: '灯亮了' }] },
  });
});
