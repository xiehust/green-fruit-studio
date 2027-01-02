import { transitions } from '@green-fruit/jobs';
import { modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import {
  dismissalOf,
  type EpisodeProgress,
  type Home,
  type HomeTodo,
  type HomeWork,
  type Reference,
  SAMPLE_SCRIPT,
  type Shot,
} from '@green-fruit/shared';
import { sql } from 'kysely';
import { beforeEach, expect, onTestFinished, test } from 'vitest';
import {
  runBreakdowns,
  type ScriptClient,
  scriptClient,
} from '../../../test/support/script-client.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { chooseTextModel } from '../../../test/support/text-settings.ts';
import { change, completeJobs, settingsClient } from './support.ts';

// 首页看的是全部作品，所以每条测试各用一个空的 studio。
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let scripts: ScriptClient;
beforeEach(async () => {
  const started = await startStudio({
    config: { models: modelRuntimeFromEnv({ MODEL_ALLOWED_HOSTS: '127.0.0.1:9' }) },
  });
  studio = started;
  onTestFinished(() => started.stop());
  const client = await studio.signedIn('owner', 'admin');
  me = settingsClient(client);
  scripts = scriptClient(client);
});

const LONG_AGO = '2020-01-01T00:00:00+08:00';
async function home(monthStart = LONG_AGO): Promise<Home> {
  const query = new URLSearchParams({ monthStart });
  const response = await me.send('GET', `/api/home?${query}`);
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  return response.json();
}
const workOf = ({ works }: Home, id: string) => works.find((work) => work.id === id) as HomeWork;
const kinds = ({ todos }: Home) => todos.items.map(({ kind }) => kind);
const todoOf = <K extends HomeTodo['kind']>({ todos }: Home, kind: K) =>
  todos.items.find((todo) => todo.kind === kind) as Extract<HomeTodo, { kind: K }>;

const select = (shot: Shot, jobId: string | null) =>
  me.send('POST', `/api/segments/${shot.segment.id}/selection`, {
    body: { jobId, replaces: null },
  });
async function generate(shot: Shot): Promise<string> {
  const { id } = await me.submitVideo(shot);
  await completeJobs(studio);
  return id;
}
/** 场和生成段不能单独读，要写明是第几版。 */
const rename = async (url: string, changes: object, seen?: number) => {
  const version = seen ?? (await me.send('GET', url)).json().version;
  const response = await me.send('PATCH', url, { body: change(version, changes) });
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
};
/** 提交之后停在“状态不明”。 */
async function loseJob(shot: Shot): Promise<string> {
  const { id } = await me.submitVideo(shot);
  await transitions.startSubmitting(studio.db, id);
  await transitions.markUnknown(studio.db, id, '等待供应商回答超时');
  return id;
}

const dismiss = async (todo: HomeTodo) => {
  const body = dismissalOf(todo);
  if (!body) throw new Error('这件事不能收起');
  expect((await me.send('POST', '/api/home/dismissals', { body })).statusCode).toBe(204);
};
/** 供应商说没有生成成功，没有扣费。 */
async function failJob(id: string, problem: string) {
  await transitions.startSubmitting(studio.db, id);
  const sent = { id, status: 'submitting', provider_job_id: null } as const;
  await transitions.fail(studio.db, sent, problem);
}
/** 生成好了，也扣了费，文件没有下载下来。 */
async function failDownload(shot: Shot): Promise<string> {
  const { id } = await me.submitVideo(shot);
  const provider_job_id = `模拟-${id}`;
  await transitions.startSubmitting(studio.db, id);
  await transitions.saveProviderJobId(studio.db, id, provider_job_id);
  const sent = { id, provider_job_id };
  await transitions.startDownloading(studio.db, { ...sent, status: 'submitted' }, 240);
  await transitions.failDownload(studio.db, { ...sent, status: 'downloading' }, '文件不完整');
  return id;
}

test('一部作品都没有时，各项都是空的', async () => {
  const nothing = { reservedCents: 0, settledCents: 0 };
  const none = {
    video: nothing,
    speech: nothing,
    voice_sample: nothing,
    sound: nothing,
    image: nothing,
    breakdown: nothing,
    image_prompt: nothing,
    song: nothing,
    score: nothing,
    song_parts: nothing,
  };
  expect(await home()).toEqual({
    works: [],
    latest: null,
    todos: { total: 0, items: [] },
    active: { total: 0, changes: 'never', items: [] },
    month: { simulated: none, real: none, unpriced: 0 },
    workerRunning: false,
    archived: 0,
  });
  const wrong = await me.send('GET', '/api/home?monthStart=这个月');
  expect(wrong.statusCode).toBe(400);
});

test('接着上次做：最近改过的那一集，改了镜头里的字也算；镜头和进度和集的页面一样', async () => {
  const first = await me.newReadyShot();
  const second = await me.newReadyShot();
  expect((await home()).latest?.episode).toEqual({
    id: second.episode.id,
    order: 1,
    title: '重逢',
  });

  // 只改文字，别的地方都没有留下时间。
  await me.saveShot(await me.readShot(first.shot.id), { action: '低头' });
  const { latest, works } = await home();
  expect(latest).toMatchObject({
    episode: { id: first.episode.id },
    aspectRatio: '9:16',
    coverId: first.location.images[0]?.id,
    shots: [{ id: first.shot.id, number: 1 }],
  });
  expect(works.map(({ id }) => id)).toEqual([first.work.id, second.work.id]);
  const read = async (url: string) => (await me.send('GET', url)).json();
  expect(latest?.progress).toEqual(await read(`/api/episodes/${first.episode.id}/progress`));
  expect(latest?.summary).toEqual(await read(`/api/works/${first.work.id}/summary`));

  // 同一部作品里新建一集，再回去改第一集，停在第一集。
  const later = await me.newEpisode(first.work.id, '后来');
  expect((await home()).latest?.episode).toEqual({ id: later.id, order: 2, title: '后来' });
  await rename(`/api/segments/${first.shot.segment.id}`, { blocking: '阿栀在左' }, 1);
  const now = await home();
  expect(now.latest?.episode.id).toBe(first.episode.id);
  expect(workOf(now, first.work.id).position).toMatchObject({
    kind: 'episode',
    episode: { id: first.episode.id, order: 1 },
    episodes: 2,
    shots: 1,
  });
});

test('做到哪一步：没有剧本、导入了、正在拆、没拆成、等确认，确认之后就是那一集', async () => {
  const work = await scripts.newWork();
  const position = async () => workOf(await home(), work.id).position;
  expect(await position()).toEqual({ kind: 'script', state: 'none', scriptEpisodeId: null });
  const script = await scripts.paste(work.id, SAMPLE_SCRIPT.text);
  const scriptEpisodeId = script.episodes[0]?.id ?? '';
  expect(await position()).toEqual({ kind: 'script', state: 'imported', scriptEpisodeId });

  await scripts.submit(work.id, [scriptEpisodeId]);
  expect(await position()).toMatchObject({ state: 'running' });
  const { active, todos } = await home();
  expect(active).toMatchObject({
    total: 1,
    items: [{ kind: 'breakdown', status: 'queued', text: '重逢', scriptEpisodeId, shotId: null }],
  });
  expect(todos.total).toBe(0);

  const job = await studio.db.selectFrom('jobs').select('id').executeTakeFirstOrThrow();
  await transitions.startSubmitting(studio.db, job.id);
  await transitions.failBreakdown(studio.db, job.id, '中断了，可能已经花了一点钱', 1);
  const failed = await home();
  expect(workOf(failed, work.id)).toMatchObject({ position: { state: 'failed' }, todos: 1 });
  expect(todoOf(failed, 'breakdown_failed')).toMatchObject({
    work: { id: work.id, name: '雨夜站台' },
    scriptEpisode: { id: scriptEpisodeId, order: 1, title: '重逢' },
    problem: '中断了，可能已经花了一点钱',
  });

  // 重试拆好了，之前那次没拆成的不再提。
  // 不打算做这一集，可以收起；作品上仍然写着没有拆成。
  await dismiss(todoOf(failed, 'breakdown_failed'));
  expect(workOf(await home(), work.id)).toMatchObject({ position: { state: 'failed' }, todos: 0 });

  await scripts.submit(work.id, [scriptEpisodeId]);
  await runBreakdowns(studio);
  const drafted = await home();
  expect(kinds(drafted)).toEqual(['breakdown']);
  const draft = await scripts.latest(scriptEpisodeId);
  expect(todoOf(drafted, 'breakdown')).toMatchObject({
    scriptEpisode: { id: scriptEpisodeId },
    scenes: draft.content.scenes.length,
    shots: draft.content.scenes.flatMap((scene) => scene.shots).length,
  });
  expect(await position()).toMatchObject({ state: 'draft', scriptEpisodeId });

  const splitAgain = () => scripts.submit(work.id, [scriptEpisodeId]);
  const failAgain = async (problem: string) => {
    const { id } = await studio.db
      .selectFrom('jobs')
      .select('id')
      .where('status', '=', 'queued')
      .executeTakeFirstOrThrow();
    await transitions.startSubmitting(studio.db, id);
    await transitions.failBreakdown(studio.db, id, problem, null);
  };
  // 手上有拆分稿时，重新拆没有拆成不要紧；收起拆分稿时，也不会因此又冒出一件。
  await splitAgain();
  await failAgain('网络断了');
  expect(kinds(await home())).toEqual(['breakdown']);

  // 拆分稿收起之后也还能确认。
  await dismiss(todoOf(drafted, 'breakdown'));
  expect(workOf(await home(), work.id)).toMatchObject({ position: { state: 'draft' }, todos: 0 });

  // 收起之后重新拆，又没有拆成，要重新提醒；再收起就不提了。
  await splitAgain();
  expect(await position()).toMatchObject({ state: 'running' });
  await failAgain('模型没有回答');
  const refailed = await home();
  expect(kinds(refailed)).toEqual(['breakdown_failed']);
  expect(todoOf(refailed, 'breakdown_failed')).toMatchObject({ problem: '模型没有回答' });
  expect(await position()).toMatchObject({ state: 'failed', scriptEpisodeId });
  await dismiss(todoOf(refailed, 'breakdown_failed'));
  expect(kinds(await home())).toEqual([]);

  // 又去改那份收起的拆分稿，说明还是要做，重新提醒；改完还能再收起，之前的失败不会冒出来。
  const edited = await scripts.edit(draft, { type: 'add_character', name: '沈砚' });
  const revived = await home();
  expect(kinds(revived)).toEqual(['breakdown']);
  expect(await position()).toMatchObject({ state: 'draft', scriptEpisodeId });
  await dismiss(todoOf(revived, 'breakdown'));
  expect(kinds(await home())).toEqual([]);

  const episode = await scripts.confirm(await scripts.settle(edited));
  const confirmed = await home();
  expect(workOf(confirmed, work.id).position).toMatchObject({
    kind: 'episode',
    episode: { id: episode.id },
    selected: 0,
  });
  // 新建的角色和地点都还没有定稿，合成一件。
  expect(kinds(confirmed)).toEqual(['unapproved']);
  const { references, shots } = todoOf(confirmed, 'unapproved');
  expect(references.map(({ name }) => name)).toEqual(
    expect.arrayContaining(['阿栀·默认造型', '陆沉·默认造型', '旧站台']),
  );
  expect(shots).toBe(episode.scenes.flatMap((scene) => scene.shots).length);

  // 又导入了一份，只看新的这份，旧的不会一直催。
  await scripts.paste(work.id, SAMPLE_SCRIPT.text);
  expect(kinds(await home())).toEqual(['unapproved']);
});

test('要你处理：和钱有关的在前，再是待选用、可能过期、没定稿；同一集的合成一件', async () => {
  const story = await me.newReadyShot();
  const { work, scene, character, look, shot } = story;
  const more = async () =>
    me.saveShot(await me.newShot(scene.id), {
      cast: [{ characterId: character.id, lookId: look.id }],
      action: '抬头',
    });
  const [second, third, fourth] = [await more(), await more(), await more()];
  await generate(shot);
  await generate(shot);
  await generate(second);
  await select(third, await generate(third));
  await me.saveShot(await me.readShot(third.id), { action: '低头' });
  const lost = await loseJob(fourth);
  const other = await me.newStory();

  const result = await home();
  expect(result.todos.total).toBe(4);
  expect(kinds(result)).toEqual(['job', 'to_select', 'expired', 'unapproved']);
  expect(todoOf(result, 'job')).toEqual({
    work: { id: work.id, name: '青果' },
    kind: 'job',
    jobs: 1,
    why: 'unknown',
    problem: '等待供应商回答超时',
    job: {
      id: lost,
      kind: 'video',
      status: 'unknown',
      shotId: fourth.id,
      shotNumber: 4,
      text: '',
      simulated: true,
      free: false,
      reference: null,
      isBusy: false,
    },
    cents: 250,
  });
  expect(todoOf(result, 'to_select')).toMatchObject({
    episode: { id: story.episode.id, order: 1, title: '重逢' },
    shots: [
      { id: shot.id, number: 1, candidates: 2 },
      { id: second.id, number: 2, candidates: 1 },
    ],
  });
  expect(todoOf(result, 'expired')).toMatchObject({
    shots: [{ id: third.id, number: 3 }],
    reasons: ['动作改了'],
  });
  expect(todoOf(result, 'unapproved')).toEqual({
    work: { id: other.work.id, name: '青果' },
    kind: 'unapproved',
    references: [{ kind: 'location', id: other.location.id, name: '旧站台' }],
    shots: 1,
  });
  expect(workOf(result, work.id).todos).toBe(3);

  // 都和钱有关时，不知道有没有扣费的在前，就算没下载下来的更晚。
  const undelivered = await failDownload(fourth);
  expect(
    (await home()).todos.items.flatMap((todo) => (todo.kind === 'job' ? todo.job.id : [])),
  ).toEqual([lost, undelivered]);

  // 镜头删掉之后，和钱有关的仍然要处理。
  await me.send('DELETE', `/api/shots/${fourth.id}`);
  expect(todoOf(await home(), 'job').job).toMatchObject({ shotId: null, shotNumber: 4 });
});

test('没有生成成功的要提醒：同一集合成一件；重试、改内容或收起之后不再提', async () => {
  const story = await me.newReadyShot({ texts: ['你来了。'] });
  const { shot, scene, episode, character, look } = story;
  const second = await me.saveShot(await me.newShot(scene.id), {
    cast: [{ characterId: character.id, lookId: look.id }],
    action: '抬头',
  });
  const progress = async () =>
    (await me.send('GET', `/api/episodes/${episode.id}/progress`))
      .json<EpisodeProgress>()
      .shots.map(({ failure }) => failure);

  const [speech] = (await me.speak(shot.id)).jobs;
  await failJob(speech?.id ?? '', '音色下架了');
  const video = await me.submitVideo(second);
  await failJob(video.id, '内容审核不通过');
  const both = await home();
  expect(kinds(both)).toEqual(['failed']);
  expect(todoOf(both, 'failed')).toMatchObject({
    episode: { id: episode.id, order: 1 },
    failures: [
      {
        jobId: speech?.id,
        kind: 'speech',
        problem: '音色下架了',
        shot: { id: shot.id, number: 1 },
      },
      { jobId: video.id, kind: 'video', problem: '内容审核不通过', shot: { number: 2 } },
    ],
  });
  expect(await progress()).toEqual([
    { jobId: speech?.id, kind: 'speech', problem: '音色下架了', stopped: false },
    { jobId: video.id, kind: 'video', problem: '内容审核不通过', stopped: false },
  ]);
  expect(both.latest?.progress.shots.map(({ failure }) => failure)).toEqual(await progress());

  // 配音重试成功了；画面改了，下次提交的已经不是同一份内容，再改回去又提醒。
  await me.speak(shot.id);
  await completeJobs(studio);
  const changed = await me.saveShot(await me.readShot(second.id), { action: '低头' });
  expect(await progress()).toEqual([null, null]);
  expect(kinds(await home())).toEqual([]);
  await me.saveShot(changed, { action: '抬头' });
  expect(await progress()).toEqual([null, expect.objectContaining({ jobId: video.id })]);

  // 收起只是不再提醒，镜头上仍然写着；再试一次又没有成功，会重新提醒。
  await dismiss(todoOf(await home(), 'failed'));
  await dismiss(todoOf(both, 'failed'));
  expect(kinds(await home())).toEqual([]);
  expect((await progress())[1]).toMatchObject({ jobId: video.id });
  const again = await me.submitVideo(second);
  expect(await progress()).toEqual([null, null]);
  await failJob(again.id, '内容审核不通过');
  expect(todoOf(await home(), 'failed').failures.map(({ jobId }) => jobId)).toEqual([again.id]);
  // 有了候选之后，就等着选。
  await generate(second);
  expect(kinds(await home())).toEqual(['to_select']);
});

test('批量：在等的写明期限；暂停、一直查不到的排在前面；不再等之后，写明仍可能有结果', async () => {
  const { work, scene, shot, episode, character, look } = await me.newReadyShot();
  await rename(`/api/works/${work.id}`, { videoModel: 'simulated:magi-2', videoMode: 'batch' });
  const expiresAt = new Date(Date.now() + 72 * 60 * 60_000);
  /** 供应商已经收到，正在等。 */
  const wait = async (target: Shot) => {
    const { id } = await me.submitVideo(target);
    const number = `批量-${id}`;
    await transitions.startSubmitting(studio.db, id);
    await transitions.saveProviderJobId(studio.db, id, number, expiresAt);
    return { id, status: 'submitted', provider_job_id: number } as const;
  };
  const more = async () =>
    me.saveShot(await me.newShot(scene.id), {
      cast: [{ characterId: character.id, lookId: look.id }],
      action: '抬头',
    });
  const progress = async () =>
    (await me.send('GET', `/api/episodes/${episode.id}/progress`)).json<EpisodeProgress>().shots;
  const waits = async () =>
    (await home()).todos.items.flatMap((todo) =>
      todo.kind === 'job' ? [[todo.why, todo.job.shotNumber, todo.problem]] : [],
    );

  const sent = await wait(shot);
  expect(await home()).toMatchObject({
    active: {
      total: 1,
      changes: 'later',
      items: [{ mode: 'batch', status: 'submitted', expiresAt: expiresAt.toISOString() }],
    },
    todos: { total: 0 },
  });
  expect(await progress()).toMatchObject([{ active: 'waiting', attentionJobId: null }]);

  // 余额不足。后台还在查，但不充值就不会有结果，不能说成在等。
  await transitions.updateProgress(studio.db, sent, 'paused', 0, { problem: '余额不足，请充值' });
  expect(await waits()).toEqual([['paused', 1, '余额不足，请充值']]);
  expect((await home()).active).toEqual({ total: 0, changes: 'later', items: [] });
  expect(await progress()).toMatchObject([{ active: 'paused', attentionJobId: sent.id }]);

  // 已经花了钱的在最前，再是可能扣费的。
  const [second, third, fourth] = [await more(), await more(), await more()];
  const stuck = await wait(second);
  for (let times = 0; times < 5; times += 1) {
    await transitions.postpone(studio.db, stuck, '密钥失效', 0);
  }
  await loseJob(third);
  await failDownload(fourth);
  expect(await waits()).toEqual([
    ['unknown', 3, '等待供应商回答超时'],
    ['undelivered', 4, '文件不完整'],
    ['stuck', 2, '密钥失效'],
    ['paused', 1, '余额不足，请充值'],
  ]);

  // 充值之后自动继续，不用再提。
  await transitions.updateProgress(studio.db, sent, 'running', 0);
  expect((await waits()).map(([why]) => why)).toEqual(['unknown', 'undelivered', 'stuck']);

  // 人决定不再等。供应商没有取消接口，仍可能有结果，不能说成可以重新生成；改了内容也一样。
  await me.post(`/api/jobs/${stuck.id}/stop-waiting`, { charged: true });
  expect((await waits()).map(([why]) => why)).toEqual(['unknown', 'undelivered']);
  expect(kinds(await home())).not.toContain('failed');
  await me.saveShot(await me.readShot(second.id), { action: '低头' });
  expect((await progress())[1]?.failure).toMatchObject({ jobId: stuck.id, stopped: true });
  expect(workOf(await home(), work.id).spending.simulated.settledCents).toBeGreaterThan(0);
  // 过了供应商的期限，就不会再有结果了。
  await sql`update jobs set overdue_at = now() - interval '1 hour' where id = ${stuck.id}`.execute(
    studio.db,
  );
  expect((await progress())[1]?.failure).toBeNull();
});

test('由人结束的任务不再提醒；和钱有关的收不起来', async () => {
  const { shot } = await me.newReadyShot();
  const lost = await loseJob(shot);
  const body = { jobIds: [lost] };
  expect((await me.send('POST', '/api/home/dismissals', { body })).statusCode).toBe(204);
  expect(kinds(await home())).toEqual(['job']);
  await me.send('POST', `/api/jobs/${lost}/resolve`, { body: { action: 'charged' } });
  expect((await me.readJob(lost)).status).toBe('failed');
  expect(kinds(await home())).toEqual([]);
});

test('接着上次做：换参考图、确认没影响、删镜头也算；移动一集时只算移动的那一集', async () => {
  const first = await me.newReadyShot();
  const { work, episode, shot, scene } = first;
  const second = await me.newEpisode(work.id, '后来');
  const third = await me.newEpisode(work.id, '最后');
  const other = await me.newReadyShot();
  const latest = async () => (await home()).latest?.episode.id;
  const newest = async () => (await home()).works[0]?.id;

  expect(await newest()).toBe(other.work.id);
  await me.upload(first.location, 'wide', { replaces: first.location.images[0]?.id });
  expect(await newest()).toBe(work.id);

  await me.send('POST', `/api/episodes/${second.id}/move`, { body: { after: null } });
  expect(await latest()).toBe(second.id);
  await me.send('POST', `/api/episodes/${third.id}/move`, { body: { after: second.id } });
  expect(await latest()).toBe(third.id);

  const jobId = await generate(shot);
  await me.saveShot(await me.readShot(shot.id), { action: '低头' });
  await rename(`/api/episodes/${second.id}`, { title: '再后来' }, 1);
  expect(await latest()).toBe(second.id);
  const { candidates } = await me.shotJobs(shot.id);
  await me.send('POST', `/api/jobs/${jobId}/accept-changes`, {
    body: { fingerprint: candidates[0]?.changesFingerprint },
  });
  expect(await latest()).toBe(episode.id);

  const spare = await me.newShot(scene.id);
  await rename(`/api/episodes/${second.id}`, { title: '后来' }, 2);
  expect(await latest()).toBe(second.id);
  await me.send('DELETE', `/api/shots/${spare.id}`);
  expect(await latest()).toBe(episode.id);
});

test('可能过期的判断和集的页面一样，不管有没有记下哈希', async () => {
  const story = await me.newReadyShot({ texts: ['你来了。'] });
  const { shot, look, location, character } = story;
  await me.speak(shot.id);
  await completeJobs(studio);
  await select(shot, await generate(shot));
  const stages = async () => {
    const progress = await me.send('GET', `/api/episodes/${story.episode.id}/progress`);
    const { stage, reasons } = progress.json().shots[0];
    const result = await home();
    const { position } = workOf(result, story.work.id);
    if (position.kind !== 'episode') throw new Error('应该在集里');
    expect(position.selected).toBe(stage === 'selected' ? 1 : 0);
    expect(result.todos.items.flatMap((todo) => ('reasons' in todo ? todo.reasons : []))).toEqual(
      reasons,
    );
    return [stage, ...reasons];
  };
  const steps: [() => Promise<unknown>, string[]][] = [
    [async () => {}, ['selected']],
    // 加了别的角色，名单变了，但和这个镜头无关。
    [() => me.newCharacter(story.work.id, '老周'), ['selected']],
    [() => rename(`/api/characters/${character.id}`, { aliases: ['小栀'] }), ['selected']],
    [() => rename(`/api/scenes/${story.scene.id}`, { time: '清晨' }, 1), ['expired']],
    [() => rename(`/api/scenes/${story.scene.id}`, { time: '雨夜' }, 2), ['selected']],
    [
      async () => {
        await rename(me.urlOf(location), { description: '着火了' });
        await me.approve(await me.read(location));
      },
      ['expired'],
    ],
  ];
  for (const isOld of [false, true]) {
    if (isOld) await sql`update jobs set snapshot_hash = null`.execute(studio.db);
    for (const [apply, expected] of isOld ? steps.slice(-1) : steps) {
      await apply();
      expect((await stages()).slice(0, 1)).toEqual(expected);
    }
  }
  expect(look.approved).toHaveLength(1);
});

test('正在生成：写明是哪个镜头；做完就不在了，花费算进作品', async () => {
  const { work, shot } = await me.newReadyShot();
  await me.submitVideo(shot);
  const running = await home();
  expect(running.active).toEqual({
    total: 1,
    changes: 'soon',
    items: [
      expect.objectContaining({
        kind: 'video',
        status: 'queued',
        shotId: shot.id,
        shotNumber: 1,
        work: { id: work.id, name: '青果' },
      }),
    ],
  });
  expect(workOf(running, work.id).spending.simulated).toEqual({
    reservedCents: 250,
    settledCents: 0,
  });
  await completeJobs(studio);
  const done = await home();
  expect(done.active).toEqual({ total: 0, changes: 'never', items: [] });
  expect(workOf(done, work.id).spending.simulated.settledCents).toBe(250);
});

test('本月花费按种类分开，模拟和真实分开；上个月的不算', async () => {
  const { shot } = await me.newReadyShot({ texts: ['你来了。'] });
  await me.speak(shot.id);
  await completeJobs(studio);
  await generate(shot);
  await me.submitVideo(shot);
  const { month } = await home();
  expect(month.simulated).toEqual({
    video: { reservedCents: 250, settledCents: 250 },
    speech: { reservedCents: 0, settledCents: 1 },
    voice_sample: { reservedCents: 0, settledCents: 0 },
    song: { reservedCents: 0, settledCents: 0 },
    score: { reservedCents: 0, settledCents: 0 },
    song_parts: { reservedCents: 0, settledCents: 0 },
    sound: { reservedCents: 0, settledCents: 0 },
    breakdown: { reservedCents: 0, settledCents: 0 },
    image: { reservedCents: 0, settledCents: 0 },
    image_prompt: { reservedCents: 0, settledCents: 0 },
  });
  expect(month.real.video).toEqual({ reservedCents: 0, settledCents: 0 });
  const next = await home(new Date(Date.now() + 60_000).toISOString());
  expect(next.month.simulated.video).toEqual({ reservedCents: 0, settledCents: 0 });
});

test('拆剧本用的模型没填单价时，写明有几次没算进来', async () => {
  await chooseTextModel(scripts, {
    baseUrl: 'http://127.0.0.1:9/v1',
    prices: { inputPerMillionCents: null, outputPerMillionCents: null },
  });
  const work = await scripts.newWork();
  const script = await scripts.paste(work.id, SAMPLE_SCRIPT.text);
  await scripts.submit(work.id, [script.episodes[0]?.id ?? '']);
  expect((await home()).month.unpriced).toBe(0);
  const job = await studio.db.selectFrom('jobs').select('id').executeTakeFirstOrThrow();
  await transitions.startSubmitting(studio.db, job.id);
  await transitions.failBreakdown(studio.db, job.id, '写到一半停了', 0);
  const { month } = await home();
  expect(month.unpriced).toBe(1);
  expect(month.real.breakdown).toEqual({ reservedCents: 0, settledCents: 0 });
});

test('封面是最近定稿的地点全景，换图后没有重新定稿时不变', async () => {
  const work = await me.newWork();
  const cover = async () => workOf(await home(), work.id).coverId;
  const location = await me.upload(await me.newLocation(work.id), 'wide');
  expect(await cover()).toBeNull();
  await me.approve(location);
  const [image] = location.images;
  expect(await cover()).toBe(image?.id);
  const changed: Reference = await me.upload(location, 'wide', { replaces: image?.id });
  expect(await cover()).toBe(image?.id);
  await me.approve(changed);
  expect(await cover()).toBe(changed.images[0]?.id);
});
