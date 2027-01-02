import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runFfmpeg } from '@green-fruit/media';
import {
  type Approval,
  type BatchOptions,
  type BatchQuote,
  englishSourceOf,
  type SegmentPreview,
  type Shot,
} from '@green-fruit/shared';
import sharp from 'sharp';
import { beforeEach, expect, test } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import { chooseImages } from '../../../test/support/image-settings.ts';
import { giveOpening } from '../../../test/support/openings.ts';
import { makeRecording } from '../../../test/support/recordings.ts';
import { FASTH3, FULL_H3 } from '../../../test/support/vllm-omni.ts';
import { change, expectRecordsHaveFiles } from '../../api/test/support.ts';
import { selfHostedForEachTest } from './self-hosted-support.ts';

/** 从选好的开场图开始拍（锁第一帧），见 ADR 0035。出图和选图在 openings.test.ts 里。 */
const { context, start, choose, wait } = selfHostedForEachTest({
  serves: 'h3',
  protocol: 'self_hosted_h3',
  model: 'self-hosted-h3',
});
let chosen: { jobId: string; mediaId: string };

const readShot = (id = context.shot.id) => context.me.readShot(id);
const preview = async (): Promise<SegmentPreview> =>
  (await context.me.send('GET', `/api/segments/${context.shot.segment.id}/preview`)).json();
const lastRequest = () => [...context.omni.jobs.values()].at(-1)?.request;
const candidates = async () => (await context.me.shotJobs(context.shot.id)).candidates;
const film = async () => wait(await context.me.submitVideo(await readShot()), 'succeeded');
async function writeEnglish(changes: object = {}, id = context.shot.id): Promise<Shot> {
  const latest = await readShot(id);
  const next = { ...latest, ...changes };
  const source = englishSourceOf(next, {
    ...{ time: latest.scene.time, blocking: latest.segment.blocking },
  });
  const tones = next.lines.map(({ id }) => ({ lineId: id, tone: 'low, calm' }));
  return context.me.saveShot(latest, {
    ...changes,
    english: {
      ...{ text: '阿栀 turns around slowly.', sound: 'rain on the roof', source },
      ...(tones.length > 0 ? { tones } : {}),
    },
  });
}
const use = async (wanted: { fromOpening?: boolean; withPlate?: boolean | null }) => {
  const { opening } = await preview();
  if (!opening) throw new Error('没有选开场图');
  const body = { ...opening.use, ...wanted, replaces: opening.use };
  const response = await context.me.send('POST', `/api/shots/${context.shot.id}/opening-use`, {
    body,
  });
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
};
/** 静止视频里的某一帧，缩小之后的颜色。 */
async function colorOf(video: Buffer | undefined, frame: number): Promise<number[]> {
  const path = join(context.studio.mediaDirectory, `.temporary-${crypto.randomUUID()}.mp4`);
  await writeFile(path, video ?? Buffer.alloc(0));
  const output = `${path}.png`;
  await runFfmpeg(['-i', path, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1'], output);
  const { data } = await sharp(output).resize(1, 1).removeAlpha().raw().toBuffer({
    resolveWithObject: true,
  });
  return [...data];
}

beforeEach(async () => {
  context.omni.state.models = [FULL_H3];
  context.shot = await context.me.saveShot(await readShot(), { durationMs: 2500, size: 'wide' });
  chosen = await giveOpening(context.studio, context.shot);
  context.shot = await writeEnglish();
});

test('静止视频和遮罩锁住第一帧；短的照 107 帧拍；只带开场图和空景，角色图不带', async () => {
  const before = await preview();
  expect(before.problems).toEqual([]);
  expect(before.opening).toMatchObject({
    ...{ number: 1, mediaId: chosen.mediaId, isUsed: true, why: '', changes: [] },
    plate: { isSent: true },
  });
  expect(before.notes.join()).toContain('从开场图第 1 张开始拍');
  expect(before.notes.join()).toContain('会拍出 4.5 秒，成片先用前面的 2.5 秒');
  await start();
  const done = await film();
  expect(done).toMatchObject({ status: 'succeeded', costCents: 0 });

  const request = lastRequest();
  expect(request).toMatchObject({ steps: '50', flowShift: '12', size: '768x1344', fps: '24' });
  expect(request?.extra).toEqual({ task: 'ref2va', audio_flow_shift: 3 });
  expect(request?.sourceAudio).toBeNull();
  expect(request?.voice).toBeUndefined();
  expect(request?.references).toHaveLength(2);
  expect(request?.references.every(({ type }) => type.startsWith('image/'))).toBe(true);
  const { frames, video, mask } = request?.start ?? {};
  expect(frames).toBe(107);
  // 竖屏的是 21 行 12 格。
  expect(mask?.map((slice) => [slice.length, slice[0]?.length, slice[0]?.[0]])).toEqual([
    [21, 12, 0],
    [21, 12, 1],
  ]);
  // 从头到尾都是那张图。
  for (const at of [0, 106]) {
    for (const [index, value] of (await colorOf(video, at)).entries()) {
      expect(Math.abs(value - ([0x3f, 0x7a, 0x28][index] ?? 0))).toBeLessThan(6);
    }
  }
  const [candidate] = await candidates();
  expect(candidate?.approvals.at(-1)).toBe('从开场图第 1 张开始');
  expect(candidate?.result.durationMs).toBeGreaterThan(4300);
  await expectRecordsHaveFiles(context.studio);
});

test('开场图背后是这一场自己的空景时，拍的时候写明光线照第一帧；以前选好的也认得出来', async () => {
  const { studio, shot } = context;
  const promptNow = async () => (await preview()).request?.prompt ?? '';
  expect(await promptNow()).not.toContain('are those of <Picture 1>');
  const { rows } = await studio.pool.query(
    `select provider_id, created_by, input #>> '{opening,plate,mediaId}' as plate from jobs
      where id = $1`,
    [chosen.jobId],
  );
  // 把它背后的那张记成空景任务出的，和真的出过一样。
  const jobId = crypto.randomUUID();
  await studio.pool.query(
    `insert into jobs (id, request_id, request_item, work_id, kind, model, model_label, simulated,
        image_target, scene_id, input, estimated_cents, cost_cents, cost_state, status,
        created_by, provider_id)
      values ($1, $1, '空景', $2, 'image', 'self-hosted-h3-image', '', false,
        'plate', $3, '{}', 0, 0, 'settled', 'succeeded', $4, $5)`,
    [jobId, shot.work.id, shot.scene.id, rows[0].created_by, rows[0].provider_id],
  );
  await studio.pool.query(
    `insert into job_files (job_id, work_id, role, position, media_id)
      values ($1, $2, 'result', 1, $3)`,
    [jobId, shot.work.id, rows[0].plate],
  );
  expect(await promptNow()).toContain('are those of <Picture 1>');
});

test('再拍一条用同一份静止视频；近的不带空景，主人能改', async () => {
  await start();
  await film();
  await film();
  const { rows } = await context.studio.pool.query(
    `select count(*)::int as count from media_files where derived_as = 'still-107'`,
  );
  expect(rows).toEqual([{ count: 1 }]);

  context.shot = await writeEnglish({ size: 'close' });
  expect((await preview()).opening?.plate.isSent).toBe(false);
  await film();
  expect(lastRequest()?.references).toHaveLength(1);
  expect(lastRequest()?.prompt).not.toContain('<Picture 2>');
  await use({ withPlate: true });
  await film();
  expect(lastRequest()?.references).toHaveLength(2);
});

test('有台词的带着标准音一起拍；选了照配音拍的，说明要换过来，不请人配音', async () => {
  const { me, studio } = context;
  const latest = await readShot();
  const [member] = latest.cast;
  const characterId = member?.characterId ?? '';
  const lines = [
    { id: crypto.randomUUID(), characterId, text: '你来了。', tone: '', offscreen: false },
  ];
  context.shot = await writeEnglish({ lines: lines.map((one) => ({ ...one, pauseMs: 300 })) });
  // 标准音还没有：只说差它，不说要配音。
  const lacking = await preview();
  expect(lacking.problems.join()).toContain('标准音');
  expect(lacking.problems.join()).not.toContain('配音');
  await giveVoice(characterId);
  expect((await preview()).problems).toEqual([]);

  await me.post(`/api/segments/${context.shot.segment.id}/speaking`, {
    ...{ speaking: 'dubbed', replaces: null },
  });
  const dubbed = await preview();
  expect(dubbed.problems.join()).toContain('台词只能照标准音说');
  expect(dubbed.problems.join()).not.toContain('还没有配音');
  await me.post(`/api/segments/${context.shot.segment.id}/speaking`, {
    ...{ speaking: null, replaces: 'dubbed' },
  });
  await start();
  await film();
  const request = lastRequest();
  expect(request?.start?.frames).toBe(107);
  expect(request?.voice?.length).toBeGreaterThan(1000);
  expect(request?.prompt).toContain(
    'using the voice timbre of <Audio 1>, <d>[Chinese] 你来了。</d>',
  );

  async function giveVoice(id: string) {
    const mediaId = crypto.randomUUID();
    const bytes = await makeRecording({ seconds: 5, options: ['-ac', '1', '-ar', '32000'] });
    await studio.media.write(mediaId, bytes);
    const file = { id: mediaId, request_id: crypto.randomUUID(), work_id: latest.work.id };
    await studio.db
      .insertInto('media_files')
      .values({ ...file, content_type: 'audio/wav', byte_size: bytes.length, duration_ms: 5000 })
      .execute();
    const { id: userId } = await studio.db
      .selectFrom('users')
      .select('id')
      .executeTakeFirstOrThrow();
    await studio.db
      .insertInto('reference_voices')
      .values({
        ...{ request_id: crypto.randomUUID(), work_id: latest.work.id, character_id: id },
        ...{ media_id: mediaId, source: JSON.stringify({ kind: 'takes', jobIds: [] }) },
        ...{ created_by: userId, approved_by: userId, approved_at: new Date() },
      })
      .execute();
  }
});

test('舞台页写的站位去向：从开场图开始拍的写明第几张，改成照老办法拍的照英文', async () => {
  const { me, shot } = context;
  const standings = async () =>
    (await me.send('GET', `/api/scenes/${shot.scene.id}/stage/standing`)).json();
  expect(await standings()).toMatchObject([{ shotIds: [shot.id], source: 'opening', opening: 1 }]);
  await use({ fromOpening: false });
  expect(await standings()).toMatchObject([
    { source: 'englishOnly', inEnglish: [shot.id], opening: null },
  ]);
});

test('换了开场图才算过期；改时长只要拍好的够长就不算，换拍法、带不带空景都不算', async () => {
  await start();
  await film();
  const isExpired = async () => (await candidates())[0]?.changes.map(({ what }) => what);
  expect(await isExpired()).toEqual([]);
  await use({ fromOpening: false });
  expect(await isExpired()).toEqual([]);
  await use({ fromOpening: true, withPlate: false });
  expect(await isExpired()).toEqual([]);
  // 拍好的有 4.46 秒：改长一点，成片里多用一截，不用重拍。
  context.shot = await context.me.saveShot(await readShot(), { durationMs: 4400 });
  expect(await isExpired()).toEqual([]);
  context.shot = await context.me.saveShot(await readShot(), { durationMs: 5000 });
  expect(await isExpired()).toEqual(['时长改了']);
  context.shot = await context.me.saveShot(await readShot(), { durationMs: 2500 });
  expect(await isExpired()).toEqual([]);

  await giveOpening(context.studio, context.shot);
  expect(await isExpired()).toEqual(['换了开场图']);
  const [candidate] = await candidates();
  expect(candidate?.changes[0]).toMatchObject({ before: '第 1 张', after: '第 2 张' });
  const { opening } = await preview();
  expect(opening?.number).toBe(2);
});

test('照老办法拍过的，后来选了开场图也不过期', async () => {
  await context.me.saveShot(await readShot(), { durationMs: 4000 });
  await use({ fromOpening: false });
  await start();
  await film();
  expect(lastRequest()?.start).toBeUndefined();
  await use({ fromOpening: true });
  expect((await candidates())[0]?.changes).toEqual([]);
});

test('舞台后来又动过：先提醒，照样能拍；看报价之后才动的，要再看一次', async () => {
  const { me, shot } = context;
  const stageUrl = `/api/scenes/${shot.scene.id}/stage`;
  const seen = await preview();
  const stage = (await me.send('GET', stageUrl)).json();
  const [first] = stage.people;
  await me.send('PATCH', stageUrl, {
    body: {
      ...{ version: stage.version, saveId: crypto.randomUUID() },
      people: [{ ...first, x: first.x + 0.4 }],
    },
  });
  const now = await preview();
  expect(now.opening?.changes).toEqual(['阿栀的站位改过', '机位改过']);
  expect(now.notes.join()).toContain('开场图对不上现在的样子了：阿栀的站位改过');
  expect(now.problems).toEqual([]);
  expect(now.quote?.fingerprint).not.toBe(seen.quote?.fingerprint);
});

test('快速版不能从开场图开始：写明为什么，照老办法拍；机器换成快速版的也不会交错', async () => {
  await context.me.saveShot(await readShot(), { durationMs: 4000 });
  await choose(context.shot, 'self-hosted-fasth3');
  context.omni.state.models = [FASTH3];
  const { opening, notes, problems } = await preview();
  expect(problems).toEqual([]);
  expect(opening).toMatchObject({ isUsed: false, why: expect.stringContaining('还没有试过') });
  expect(notes.join()).toContain('自部署 H3（定稿）');
  expect(notes.join()).toContain('这一次照老办法拍');
  await start();
  await film();
  expect(lastRequest()?.start).toBeUndefined();
  expect(lastRequest()?.references.length).toBeGreaterThan(2);
});

/** 整场送去拍，和舞台页的按钮一样。 */
const quoteScene = (changes: Partial<BatchOptions> = {}) =>
  context.me.post<BatchQuote>('/api/batches/quote', {
    scope: { kind: 'scene', id: context.shot.scene.id },
    ...{ fromOpenings: true, speech: false, videoModel: 'self-hosted-h3', ...changes },
  });
/** 再加一个镜头，写好英文。 */
async function addShot(): Promise<Shot> {
  const { me, shot } = context;
  const { id, cast } = shot;
  const next = await me.newShot(shot.scene.id);
  await me.saveShot(next, { cast, size: 'wide', action: '走开', durationMs: 4000 });
  expect(id).not.toBe(next.id);
  return writeEnglish({}, next.id);
}

test('整场一起送：只拍选好开场图的，照老办法拍过的也再拍，照现在这张拍过的不拍', async () => {
  const { me, studio } = context;
  await me.saveShot(await readShot(), { durationMs: 4000 });
  await use({ fromOpening: false });
  await start();
  await film();
  await use({ fromOpening: true });
  await addShot();
  // 平常的补齐当作已经有了，别的没有选开场图的才做。
  const usual = await quoteScene({ fromOpenings: false });
  expect([usual.done, usual.items.map(({ shots }) => shots[0]?.number)]).toEqual([1, [2]]);

  const first = await quoteScene();
  expect(first.blocked).toEqual([]);
  expect(first.done).toBe(1);
  expect(first.items).toMatchObject([
    { shots: [{ number: 1 }], video: { opening: { number: 1, changes: [] }, free: true } },
  ]);
  const { fingerprint } = first;
  const sent = await me.send('POST', '/api/batches', {
    body: {
      scope: { kind: 'scene', id: context.shot.scene.id },
      ...{ fromOpenings: true, speech: false, videoModel: 'self-hosted-h3' },
      ...{ requestId: crypto.randomUUID(), fingerprint },
    },
  });
  expect([sent.statusCode, sent.body]).toEqual([201, expect.anything()]);
  await expect.poll(async () => (await candidates()).length, { timeout: 30_000 }).toBe(2);
  expect(lastRequest()?.start?.frames).toBe(107);
  expect((await quoteScene()).items).toEqual([]);
  // 换了一张，又要拍了。
  await giveOpening(studio, context.shot);
  expect((await quoteScene()).items[0]?.video?.opening?.number).toBe(2);
});

test('过没过期只看照这张拍的那几个：旧候选过期了不会白拍一遍，照这张拍的过期了才能再拍', async () => {
  const { me } = context;
  await me.saveShot(await readShot(), { durationMs: 4000 });
  await use({ fromOpening: false });
  await start();
  const old = await film();
  const select = async (jobId: string, replaces: string | null) => {
    const url = `/api/segments/${context.shot.segment.id}/selection`;
    const response = await me.send('POST', url, { body: { jobId, replaces } });
    expect([response.statusCode, response.body]).toEqual([204, '']);
  };
  await select(old.id, null);
  // 选用的是照老办法拍的那一个，改了英文之后过期；再从开场图拍一个，照的是新的。
  await use({ fromOpening: true });
  await writeEnglish({ action: '阿栀回头' });
  const fresh = await film();
  expect((await candidates()).map(({ expired }) => expired)).toEqual([false, true]);
  for (const remakeExpired of [false, true]) {
    const { items, done, expired } = await quoteScene({ remakeExpired });
    expect([items, done, expired]).toEqual([[], 1, 0]);
  }
  // 反过来：照老办法拍的没有过期，照这张拍的过期了，要能再拍。
  await use({ fromOpening: false });
  await writeEnglish({ action: '阿栀坐下' });
  const usual = await film();
  await select(usual.id, old.id);
  await use({ fromOpening: true });
  expect((await candidates()).find(({ jobId }) => jobId === fresh.id)?.expired).toBe(true);
  expect(await quoteScene()).toMatchObject({ items: [], done: 0, expired: 1 });
  expect((await quoteScene({ remakeExpired: true })).items).toHaveLength(1);
});

test('还差英文的，去处理要直接到写英文的地方；横屏的不提竖屏没有试过', async () => {
  const { me, studio, shot } = context;
  expect((await quoteScene()).items[0]?.warnings.map(({ text }) => text)).toEqual([
    '竖屏的还没有在真的机器上试过从开场图开始拍，先拍一条看看',
  ]);
  await me.saveShot(await readShot(), { english: null });
  expect((await quoteScene()).blocked[0]?.reasons).toEqual([
    { text: '镜头 1 还没有英文的拍摄说明', place: { kind: 'english', id: null }, shotId: shot.id },
  ]);
  await writeEnglish();
  await studio.pool.query(`update works set aspect_ratio = '16:9' where id = $1`, [shot.work.id]);
  expect((await quoteScene()).items[0]?.warnings.map(({ text }) => text).join()).not.toContain(
    '竖屏',
  );
});

test('选项怎么换，每一段的指纹都不变；选了照老办法的说明为什么不拍', async () => {
  const basisOf = async (changes: Partial<BatchOptions>) =>
    (await quoteScene(changes)).basis.map(({ fingerprint }) => fingerprint);
  const one = await basisOf({});
  for (const changes of [
    { fromOpenings: false },
    { speech: true, candidates: 3 },
    { videoModel: null, remakeExpired: true },
    { videoModel: 'self-hosted-fasth3' },
  ]) {
    expect(await basisOf(changes)).toEqual(one);
  }
  await use({ fromOpening: false });
  const { items, blocked } = await quoteScene();
  expect(items).toEqual([]);
  expect(blocked[0]?.reasons[0]?.text).toContain('照老办法拍');
  expect(await basisOf({})).not.toEqual(one);
});

test('合成一段的写明要先拆开，不自动拆；拆开之后选过的还在', async () => {
  const { me } = context;
  await use({ withPlate: false });
  const next = await addShot();
  const regroup = async (groups: string[][]) => {
    const [a, b] = [await readShot(), await readShot(next.id)];
    await me.post('/api/segments/regroup', {
      segments: [...new Set([a.segment.id, b.segment.id])],
      groups,
    });
  };
  await regroup([[context.shot.id, next.id]]);
  await choose(await readShot());
  const segmentId = (await readShot()).segment.id;
  const merged: SegmentPreview = (
    await me.send('GET', `/api/segments/${segmentId}/preview`)
  ).json();
  expect(merged.opening).toMatchObject({
    isUsed: false,
    why: expect.stringContaining('请先拆开'),
  });
  expect((await quoteScene()).blocked[0]?.reasons[0]?.text).toContain('请先拆开');
  await regroup([[context.shot.id], [next.id]]);
  context.shot = await readShot();
  expect((await preview()).opening?.use).toEqual({ fromOpening: true, withPlate: false });
});

test('选过开场图的，agent 没有写明就照老办法拍：不说还差英文和标准音，不动主人选的；网页上照旧从它开始', async () => {
  const { me, studio } = context;
  const latest = await readShot();
  const line = { id: crypto.randomUUID(), text: '你来了。', tone: '', offscreen: false };
  context.shot = await me.saveShot(latest, {
    lines: [{ ...line, characterId: latest.cast[0]?.characterId }],
  });
  // 有录音，没有英文，也没有标准音：老办法拍得了，从开场图开始就还差两样。
  for (const { lineId, fingerprint } of (await me.shotJobs(context.shot.id)).lines) {
    const query = new URLSearchParams({ requestId: crypto.randomUUID(), fingerprint });
    const response = await me.send('POST', `/api/lines/${lineId}/recordings?${query}`, {
      body: await makeRecording({ seconds: 1.5 }),
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(response.statusCode, response.body).toBe(204);
  }
  const workUrl = `/api/works/${context.shot.work.id}`;
  const { version } = (await me.send('GET', workUrl)).json();
  const speaking = await me.send('PATCH', workUrl, { body: change(version, { speaking: 'own' }) });
  expect(speaking.statusCode, speaking.body).toBe(200);
  context.shot = await me.saveShot(await readShot(), { durationMs: 4000, english: null });
  expect((await preview()).problems.join()).toContain('标准音');
  const before = (await me.send('GET', `${workUrl}/summary`)).json();
  expect(before.voices.missing).toBe(1);

  const agent = await connectAgent(studio);
  const shown = (await agent.use('read_shot', { shotId: context.shot.id })).data;
  expect(shown).toMatchObject({ problems: [], chosenOpening: 1 });
  expect(shown.notes[0]).toContain('镜头 1 选过开场图，这一次不用它');
  const { items } = (await agent.use('read_episode', { episodeId: context.shot.episode.id })).data;
  expect(items.find(({ number }: { number?: number }) => number === 1).why).toBeUndefined();
  const { data: work } = await agent.use('read_work', { workId: context.shot.work.id });
  expect(work.lackStandardVoice).toBeUndefined();

  const wish = {
    scope: { kind: 'scene', id: context.shot.scene.id },
    ...{ fromOpenings: false, videoModel: 'self-hosted-h3' },
  };
  const quoted = await agent.use('quote', wish);
  expect(quoted.text).toContain('镜头 1 选过开场图，这一次不用它');
  expect(quoted.data).toMatchObject({ canDo: [{ shots: '1' }], blocked: [] });
  expect(quoted.data.canDo[0].start).toBeUndefined();
  const asked = await agent.use('generate', { ...wish, owner_words: '都拍了' });
  expect(asked.text).toContain('镜头 1 选过开场图，这一次不用它');
  expect(asked.data).toMatchObject({ batchId: expect.any(String), jobs: 1 });
  await start();
  await expect.poll(async () => (await candidates()).length, { timeout: 40_000 }).toBe(1);
  // 没有锁第一帧，带的是人物和地点的定稿图。
  expect(lastRequest()?.start).toBeUndefined();
  expect(lastRequest()?.references.length).toBeGreaterThan(2);
  expect((await candidates())[0]?.changes).toEqual([]);

  // 主人选的那张没有动，他自己在网页上拍，还是从它开始。
  expect((await preview()).opening).toMatchObject({ isUsed: true, use: { fromOpening: true } });
  await agent.leave();
});

test('已经从开场图拍过、主人同意取消选用的：候选算可能过期，agent 能照老办法重拍', async () => {
  context.shot = await writeEnglish({ durationMs: 4000 });
  await start();
  await film();
  expect(lastRequest()?.start).toBeDefined();
  const agent = await connectAgent(context.studio);
  const wish = {
    ...{ scope: { kind: 'scene', id: context.shot.scene.id }, videoModel: 'self-hosted-h3' },
    remakeExpired: true,
  };
  expect((await agent.use('quote', wish)).data).toMatchObject({ canDo: [], alreadyDone: 1 });
  await agent.use('choose_candidate', {
    pictures: [{ sceneId: context.shot.scene.id, shot: 1, jobId: null, number: null }],
    owner_words: '不用那张了，重拍',
  });
  const again = await agent.use('quote', wish);
  expect(again.data.canDo).toHaveLength(1);
  expect(JSON.stringify(again)).not.toContain('开场图');
  await agent.leave();
});

test('agent：报价写着从哪张开始，批准页列出那张图；提了之后换过图的说得出来', async () => {
  const { me, studio } = context;
  await me.setBudget(context.shot.work.id, 1000);
  const agent = await connectAgent(studio);
  const wish = {
    scope: { kind: 'scene', id: context.shot.scene.id },
    ...{ fromOpenings: true, videoModel: 'self-hosted-h3' },
  };
  const quoted = await agent.use('quote', wish);
  expect(quoted.text).toContain('平常禁止画开场图，也禁止从它开始拍');
  expect(quoted.data.canDo[0]).toMatchObject({
    start: '从开场图第 1 张开始',
    warnings: [expect.stringContaining('竖屏的还没有在真的机器上试过')],
  });
  // 视频用自己的机器，不收费；一起出的图收费，所以整份等批准。
  await chooseImages(me);
  const asked = await agent.use('generate', {
    ...{ ...wish, images: [{ lookId: context.shot.cast[0]?.lookId }] },
    owner_words: '选好的都拍了，定稿图也出一张',
  });
  const read = async (): Promise<Approval> =>
    (await me.send('GET', `/api/approvals/${asked.data.approvalId}`)).json();
  const approval = await read();
  expect(approval).toMatchObject({ free: false, what: '做 1 个视频、1 张图', changes: [] });
  expect(approval.items[0]?.how).toContain('从开场图第 1 张开始');
  expect(approval.items[0]?.warnings.join()).toContain('竖屏的还没有在真的机器上试过');
  const [details] = (await me.send('GET', `/api/approvals/${approval.id}/details`)).json();
  expect(details.references.map(({ label }: { label: string }) => label)).toEqual([
    '开场图第 1 张，视频从它开始',
    '同一处的空景',
  ]);
  await giveOpening(studio, context.shot);
  expect((await read()).changes).toEqual(['镜头 1：开场图从第 1 张换成第 2 张']);
  await agent.leave();
});
