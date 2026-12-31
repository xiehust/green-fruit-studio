import { setTimeout as sleep } from 'node:timers/promises';
import {
  AUTO_LINE,
  type Episode,
  type EpisodeCanvas,
  type EpisodeProgress,
  type EpisodeRescripts,
  type PartialQuote,
  type Rescript,
  type RescriptChange,
  type RescriptDecision,
  type RescriptPreview,
  type SegmentPreviz,
  type Shot,
  type Stage,
  type WorkSummary,
} from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import {
  runBreakdowns,
  type ScriptClient,
  scriptClient,
} from '../../../test/support/script-client.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { tidyPrevizes } from '../../worker/src/previzes.ts';
import { hashOf, readRows } from '../src/rescript-undo.ts';
import { change, completeJobs, settingsClient } from './support.ts';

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

const SCRIPT = [
  '第 1 集 重逢',
  '1-1 旧站台 夜 外',
  '雨水顺着生锈的站牌往下淌，灯光忽明忽暗。',
  '阿栀：你怎么还站在这里，不进去躲一躲雨？',
  '陆沉：我在等最后一班车，它还没有来。',
  '远处传来汽笛声，两个人同时抬起头。',
  '1-2 末班车厢 夜 内',
  '阿栀靠着车窗坐下，慢慢闭上了眼睛。',
  '陆沉：你睡一会儿吧，到了站我会叫醒你的。',
  '车厢里的灯闪了两下，忽然全灭了。',
];

/** 确认好的一集。 */
async function newEpisode(script = SCRIPT) {
  const work = await me.newWork();
  const { episodes } = await me.paste(work.id, script.join('\n'));
  const oldId = episodes[0]?.id ?? '';
  await me.submit(work.id, [oldId]);
  await runBreakdowns(studio);
  const episode = await me.confirm(await me.settle(await me.latest(oldId)));
  return { work, oldId, episode };
}
type Story = Awaited<ReturnType<typeof newEpisode>>;

async function importNext({ work }: Pick<Story, 'work'>, edit: (paragraphs: string[]) => void) {
  const next = [...SCRIPT];
  edit(next);
  const { episodes } = await me.paste(work.id, next.join('\n'));
  return episodes[0]?.id ?? '';
}
const compare = async ({ episode }: Pick<Story, 'episode'>, scriptEpisodeId: string) => {
  const url = `/api/episodes/${episode.id}/rescript?scriptEpisodeId=${scriptEpisodeId}`;
  const response = await me.send('GET', url);
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  return response.json<Rescript>();
};
/** 没有写 seen 时，照着现在的那份对照。 */
async function tryPreview(
  episodeId: string,
  scriptEpisodeId: string,
  decisions: RescriptDecision[],
  seen?: string,
) {
  const url = `/api/episodes/${episodeId}/rescript`;
  const now = await me.send('GET', `${url}?scriptEpisodeId=${scriptEpisodeId}`);
  const { fingerprint = '0'.repeat(64) } = now.json<Partial<Rescript>>();
  return me.send('POST', `${url}/preview`, {
    body: { scriptEpisodeId, decisions, seen: seen ?? fingerprint },
  });
}
const preview = async (...args: Parameters<typeof tryPreview>) => {
  const response = await tryPreview(...args);
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  return response.json<RescriptPreview>();
};
const tryConfirm = (
  episodeId: string,
  scriptEpisodeId: string,
  decisions: RescriptDecision[],
  { fingerprint }: Pick<RescriptPreview, 'fingerprint'>,
  requestId = crypto.randomUUID(),
) =>
  me.send('POST', `/api/episodes/${episodeId}/rescript`, {
    body: { requestId, scriptEpisodeId, decisions, fingerprint },
  });
/** 先看预览，再确认。 */
async function rescript(episodeId: string, scriptEpisodeId: string, decisions: RescriptDecision[]) {
  const seen = await preview(episodeId, scriptEpisodeId, decisions);
  const response = await tryConfirm(episodeId, scriptEpisodeId, decisions, seen);
  expect([response.statusCode, response.body]).toEqual([201, expect.anything()]);
  return response.json<EpisodeRescripts>();
}
const undo = (id: string) => me.send('POST', `/api/rescripts/${id}/undo`, { body: {} });
const recordsOf = async (episodeId: string) =>
  (await me.send('GET', `/api/episodes/${episodeId}/rescripts`)).json<EpisodeRescripts>().records;

const shotsOf = async (episode: Pick<Episode, 'id'>): Promise<Shot[]> => {
  const { scenes } = await settings.readEpisode(episode.id);
  return Promise.all(
    scenes.flatMap((scene) => scene.shots).map((shot) => settings.readShot(shot.id)),
  );
};
/** 镜头里主人看得到的内容和版本。 */
const wordsOf = (shots: Shot[]) =>
  shots.map(({ id, number, action, lines, cast, version }) => ({
    ...{ id, number, action, cast, version },
    lines: lines.map(({ id: lineId, text, characterId }) => ({ lineId, text, characterId })),
  }));
const follow = (changes: RescriptChange[]): RescriptDecision[] =>
  changes.map((one) => ({
    key: one.key,
    choice: one.choices.includes('follow') && one.preset === null ? 'follow' : 'keep',
  }));
/** 能照新的改的都改，删掉的也算。 */
const followAll = (changes: RescriptChange[]): RescriptDecision[] =>
  changes.map(({ key, choices }) => ({
    key,
    choice: choices.includes('follow') ? 'follow' : 'keep',
  }));
const shotWith = (shots: Shot[], words: string): Shot => {
  const found = shots.find(
    (shot) => shot.action.includes(words) || shot.lines.some((line) => line.text.includes(words)),
  );
  if (!found) throw new Error(`没有写着“${words}”的镜头`);
  return found;
};

test('只改一句台词：别的镜头连版本都不变，出处跟到新剧本，再比没有差异', async () => {
  const story = await newEpisode();
  const { episode } = story;
  // 主人给这一句写过停多久、怎么念，换了字还留着，最后的那一声还在最后。
  const paused = shotWith(await shotsOf(episode), '你怎么还站在这里');
  await settings.saveShot(paused, {
    lines: paused.lines.map((line) => ({
      ...line,
      pauseMs: 1200,
      delivery: { ...AUTO_LINE, speed: 90, sounds: [{ at: line.text.length, sound: 'sigh' }] },
    })),
  });
  const pausesOf = async () =>
    (await settings.readShot(paused.id)).lines.map(({ text, pauseMs, delivery }) => {
      const isLast = delivery.sounds[0]?.at === text.length;
      return isLast && delivery.speed === 90 ? pauseMs : delivery;
    });
  const before = await shotsOf(episode);
  const nextId = await importNext(story, (text) => {
    text[3] = '阿栀：你怎么还站在雨里，不进去躲一躲？';
    text.splice(2, 0, '   ');
  });
  const { plan } = await compare(story, nextId);
  expect(plan.changes.map((one) => one.kind)).toEqual(['line']);
  const { records } = await rescript(episode.id, nextId, follow(plan.changes));
  expect(records).toMatchObject([
    { summary: { followed: 1, shots: [{ what: ['lines'] }] }, undo: { can: true } },
  ]);

  const after = await shotsOf(episode);
  const target = shotWith(before, '你怎么还站在这里');
  expect(wordsOf(after)).toEqual(
    wordsOf(before).map((shot) =>
      shot.id === target.id
        ? {
            ...shot,
            version: shot.version + 1,
            lines: shot.lines.map((line) =>
              line.text === '你怎么还站在这里，不进去躲一躲雨？'
                ? { ...line, text: '你怎么还站在雨里，不进去躲一躲？' }
                : line,
            ),
          }
        : shot,
    ),
  );
  expect((await compare(story, nextId)).plan).toMatchObject({ changes: [], unaffected: [] });
  const again = await tryPreview(episode.id, nextId, []);
  expect([again.statusCode, again.json().message]).toEqual([409, '这一集已经在用这份剧本']);
  expect(await pausesOf()).toEqual(paused.lines.map(() => 1200));
  await undo(records[0]?.id ?? '');
  const linesIn = (shots: Shot[]) => shots.map(({ id, lines }) => ({ id, lines }));
  expect(linesIn(await shotsOf(episode))).toEqual(linesIn(before));
});

test('预览什么都不写；有没决定的、决定不成立的，都不接受', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const nextId = await importNext(story, (text) => {
    text[3] = '阿栀：你怎么还站在雨里，不进去躲一躲？';
    text.push('一只黑猫从座位底下跑过去。');
  });
  const { plan } = await compare(story, nextId);
  const rows = await readRows(studio.db, episode.id);
  await preview(
    episode.id,
    nextId,
    plan.changes.map((one) => ({ key: one.key, choice: 'keep' })),
  );
  const missing = await tryPreview(episode.id, nextId, []);
  expect([missing.statusCode, missing.json().message]).toEqual([400, '还有 2 处没有决定']);
  const unknown = await tryPreview(episode.id, nextId, [{ key: '没有', choice: 'keep' }]);
  expect(unknown.statusCode).toBe(400);
  expect(await readRows(studio.db, episode.id)).toEqual(rows);
  expect(await recordsOf(episode.id)).toEqual([]);
});

test('新加、删掉、换先后一起改；撤销之后和原来一模一样', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const before = await readRows(studio.db, episode.id);
  const nextId = await importNext(story, (text) => {
    // 两场对调，后面加一场，删掉一段，标题也改了。
    text.splice(1, 0, ...text.splice(6, 4));
    text.splice(9, 1);
    text.push('1-3 医院天台 清晨 外', '护士：病人醒了。');
    text[0] = '第 1 集 归来';
  });
  const { plan } = await compare(story, nextId);
  const kinds = plan.changes.map((one) => one.kind);
  expect(new Set(kinds)).toEqual(new Set(['title', 'moved', 'shot_gone', 'added']));
  const decisions = plan.changes.map((one): RescriptDecision => {
    if (one.kind !== 'added') return { key: one.key, choice: 'follow' };
    const [group] = one.draft.groups;
    const [shot] = group?.shots ?? [];
    if (!group || !shot) throw new Error('没有先摆好的镜头');
    const line = { character: { name: '护士' }, text: '病人醒了。', tone: '', offscreen: false };
    const shots = [{ ...shot, action: '', lines: [line], cast: [{ name: '护士' }] }];
    return {
      key: one.key,
      choice: 'own',
      own: { shots: { ...one.draft, groups: [{ ...group, shots }] } },
    };
  });
  const seen = await preview(episode.id, nextId, decisions);
  expect(seen.summary).toMatchObject({
    title: { before: '重逢', after: '归来' },
    newCharacters: ['护士'],
    newLocations: ['医院天台'],
  });
  expect((await settings.overview(story.work.id)).characters.map((one) => one.name)).not.toContain(
    '护士',
  );
  const { records } = await rescript(episode.id, nextId, decisions);
  const now = await settings.readEpisode(episode.id);
  expect([now.title, now.scenes.map((scene) => scene.location.name)]).toEqual([
    '归来',
    ['末班车厢', '旧站台', '医院天台'],
  ]);
  const numbers = now.scenes.flatMap((scene) => scene.shots.map((shot) => shot.number));
  expect(Math.max(...numbers)).toBe(before.shots.length + 1);
  expect(numbers).toHaveLength(before.shots.length);

  const undone = await undo(records[0]?.id ?? '');
  expect([undone.statusCode, undone.body]).toEqual([200, expect.anything()]);
  expect(undone.json<EpisodeRescripts>().records).toMatchObject([
    { undone: { by: 'owner' }, undo: null },
  ]);
  const withoutSaves = (rows: Awaited<ReturnType<typeof readRows>>) =>
    JSON.parse(JSON.stringify(rows), (key, value) =>
      ['version', 'save_id'].includes(key) ? undefined : value,
    );
  expect(withoutSaves(await readRows(studio.db, episode.id))).toEqual(withoutSaves(before));
  // 重复撤销没有影响。
  expect((await undo(records[0]?.id ?? '')).statusCode).toBe(200);
  expect((await compare(story, nextId)).plan.changes.map((one) => one.kind)).toEqual(kinds);
});

test('看过预览之后别处改了镜头，或者确认前又改了，一处都不改', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const nextId = await importNext(story, (text) => {
    text[3] = '阿栀：你怎么还站在雨里，不进去躲一躲？';
  });
  const decisions = follow((await compare(story, nextId)).plan.changes);
  const seen = await preview(episode.id, nextId, decisions);
  const [first] = await shotsOf(episode);
  if (!first) throw new Error('没有镜头');
  await settings.saveShot(first, { action: '主人改过' });
  const rows = await readRows(studio.db, episode.id);
  const late = await tryConfirm(episode.id, nextId, decisions, seen);
  expect([late.statusCode, late.json().error]).toEqual([409, 'version_conflict']);
  expect(await readRows(studio.db, episode.id)).toEqual(rows);
});

test('正在编辑的镜头被换剧本改过之后，旧页面的保存会发现，不会互相盖掉', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const opened = shotWith(await shotsOf(episode), '你怎么还站在这里');
  const nextId = await importNext(story, (text) => {
    text[3] = '阿栀：你怎么还站在雨里，不进去躲一躲？';
  });
  await rescript(episode.id, nextId, follow((await compare(story, nextId)).plan.changes));
  const saved = await settings.trySaveShot(opened, { lines: opened.lines, action: '旧页面' });
  expect([saved.statusCode, saved.json().latest.lines[0].text]).toEqual([
    409,
    '你怎么还站在雨里，不进去躲一躲？',
  ]);
});

test('同一次确认重复提交、同时提交，都只改一次', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const nextId = await importNext(story, (text) => {
    text.push('一只黑猫从座位底下跑过去。');
  });
  const { plan } = await compare(story, nextId);
  const decisions = plan.changes.map(
    (one): RescriptDecision =>
      one.kind === 'added'
        ? { key: one.key, choice: 'own', own: { shots: one.draft } }
        : { key: one.key, choice: 'keep' },
  );
  const count = (await shotsOf(episode)).length;
  const seen = await preview(episode.id, nextId, decisions);
  const requestId = crypto.randomUUID();
  const responses = await Promise.all(
    [1, 2, 3].map(() => tryConfirm(episode.id, nextId, decisions, seen, requestId)),
  );
  expect(responses.map((one) => one.statusCode).sort()).toEqual([200, 200, 201]);
  const other = await tryConfirm(episode.id, nextId, decisions, seen);
  expect(other.statusCode).toBe(409);
  expect(await shotsOf(episode)).toHaveLength(count + 1);
  expect(await recordsOf(episode.id)).toHaveLength(1);
});

test('只能用同一部作品的剧本；手工建的集没有旧剧本；都要登录', async () => {
  const [story, other] = [await newEpisode(), await newEpisode()];
  const url = (id: string, script: string) =>
    `/api/episodes/${id}/rescript?scriptEpisodeId=${script}`;
  expect((await me.send('GET', url(story.episode.id, other.oldId))).statusCode).toBe(404);
  const crossed = await tryPreview(story.episode.id, other.oldId, []);
  expect(crossed.statusCode).toBe(404);
  const manual = await settings.newEpisode(story.work.id, '手工');
  const refused = await me.send('GET', url(manual.id, story.oldId));
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'not_ready']);
  const stranger = studio.browser();
  for (const [method, path] of [
    ['GET', url(story.episode.id, story.oldId)],
    ['POST', `/api/episodes/${story.episode.id}/rescript/preview`],
    ['POST', `/api/episodes/${story.episode.id}/rescript`],
    ['GET', `/api/episodes/${story.episode.id}/rescripts`],
    ['POST', `/api/rescripts/${crypto.randomUUID()}/undo`],
    ['POST', `/api/script-episodes/${story.oldId}/partial-quote`],
    ['POST', `/api/script-episodes/${story.oldId}/partial-split`],
  ] as const) {
    const response = await stranger.send(method, path, method === 'POST' ? { body: {} } : {});
    expect([path, response.statusCode]).toEqual([path, 401]);
  }
});

// ---- 候选、配音和花费 ----

/** 配好音、每段都生成并选用了一个候选的一集。 */
async function newProduced() {
  const story = await newEpisode();
  const { work, episode } = story;
  await settings.setBudget(work.id, 1_000_000);
  const { characters, locations } = await settings.overview(work.id);
  for (const character of characters) {
    const response = await me.send('PATCH', `/api/characters/${character.id}`, {
      body: change(character.version, { voiceId: 'simulated:young-woman-calm' }),
    });
    expect(response.statusCode).toBe(200);
    for (const one of character.looks) {
      const look = { ...one, kind: 'look' as const };
      for (const purpose of ['front', 'side'] as const) await settings.upload(look, purpose);
      await settings.approve(await settings.upload(look, 'face'));
    }
  }
  for (const one of locations) {
    const location = { ...one, kind: 'location' as const };
    await settings.approve(await settings.upload(location, 'wide'));
  }
  const shots = await shotsOf(episode);
  // 太短的加长，每段都能生成。
  for (const shot of shots) await settings.saveShot(shot, { durationMs: 6000 });
  for (const shot of shots) if (shot.lines.length > 0) await settings.speak(shot.id);
  await completeJobs(studio);
  const segments = new Map(shots.map((shot) => [shot.segment.id, shot]));
  for (const shot of segments.values()) {
    const { id } = await settings.submitVideo(await settings.readShot(shot.id));
    await completeJobs(studio);
    const response = await me.send('POST', `/api/segments/${shot.segment.id}/selection`, {
      body: { jobId: id, replaces: null },
    });
    expect(response.statusCode).toBe(204);
  }
  return story;
}
const stagesOf = async ({ id }: Episode) =>
  (await me.send('GET', `/api/episodes/${id}/progress`))
    .json<EpisodeProgress>()
    .shots.map((shot) => [shot.shotId, shot.stage] as const);

test('换成原来不出场的人来说：这一处写的钱和预览一样，多一个人的参考图也算上', async () => {
  const story = await newProduced();
  const { episode } = story;
  const before = shotWith(await shotsOf(episode), '你怎么还站在这里');
  const nextId = await importNext(story, (text) => {
    text[3] = `陆沉：${text[3]?.split('：')[1]}`;
  });
  const { plan, effects } = await compare(story, nextId);
  const [only] = plan.changes;
  expect(only).toMatchObject({ kind: 'line', choices: ['follow', 'keep', 'own'] });
  const { summary } = await preview(episode.id, nextId, follow(plan.changes));
  expect(effects[only?.key ?? '']?.redo).toEqual(summary.redo);
  await rescript(episode.id, nextId, follow(plan.changes));
  const after = await settings.readShot(before.id);
  expect(after.cast).toHaveLength(before.cast.length + 1);
});

test('改一句台词：只有它的配音和那一段的候选变成可能过期，数目和预览的一样，不会自动重做', async () => {
  const story = await newProduced();
  const { episode, work } = story;
  const target = shotWith(await shotsOf(episode), '你怎么还站在这里');
  const nextId = await importNext(story, (text) => {
    text[3] = '阿栀：你怎么还站在雨里，不进去躲一躲？';
  });
  const { plan, effects } = await compare(story, nextId);
  const [only] = plan.changes;
  expect(effects[only?.key ?? '']).toMatchObject({ takes: 1, candidates: 1, selected: 1 });
  const { summary } = await preview(episode.id, nextId, follow(plan.changes));
  expect(summary.expiring).toEqual({ takes: 1, candidates: 1, selected: 1, active: 0, held: 0 });
  expect(summary.redo.simulated).toBeGreaterThan(0);
  expect(summary.redo.real).toBe(0);

  const countJobs = async () =>
    (await studio.db.selectFrom('jobs').select('id').where('work_id', '=', work.id).execute())
      .length;
  const count = await countJobs();
  const { records } = await rescript(episode.id, nextId, follow(plan.changes));
  const mates = (await shotsOf(episode)).filter((one) => one.segment.id === target.segment.id);
  for (const [shotId, stage] of await stagesOf(episode)) {
    const isExpired = mates.some((one) => one.id === shotId);
    expect([shotId, stage]).toEqual([shotId, isExpired ? 'expired' : 'selected']);
  }
  expect(await countJobs()).toBe(count);

  await undo(records[0]?.id ?? '');
  expect((await stagesOf(episode)).every(([, stage]) => stage === 'selected')).toBe(true);
});

test('删掉的镜头写明花了多少；撤销之后，候选、配音和选用都接回来', async () => {
  const story = await newProduced();
  const { episode } = story;
  const before = await stagesOf(episode);
  const target = shotWith(await shotsOf(episode), '等最后一班车');
  const previz = async () =>
    (await me.send('GET', `/api/segments/${target.segment.id}/previz`)).json<SegmentPreviz>();
  await me.send('POST', `/api/segments/${target.segment.id}/previz`, {
    body: {
      requestId: crypto.randomUUID(),
      code: 'camera(1, { look: [0, 1, 0] })',
      replaces: null,
    },
  });
  const made = await previz();
  expect(made.current?.number).toBe(1);
  const nextId = await importNext(story, (text) => {
    text.splice(4, 1);
  });
  const { plan, effects } = await compare(story, nextId);
  const gone = plan.changes.filter((one) => one.kind === 'shot_gone');
  expect(gone.map((one) => one.shotId)).toContain(target.id);
  const key = `shot:${target.id}`;
  expect(effects[key]?.spent?.simulated.settledCents).toBeGreaterThan(0);

  const decisions = gone.map((one): RescriptDecision => ({ key: one.key, choice: 'follow' }));
  const { summary } = await preview(episode.id, nextId, decisions);
  expect(summary.removed.simulated.settledCents).toBeGreaterThan(0);
  expect(summary.expiring).toMatchObject({ takes: 0, candidates: 0 });
  const { records } = await rescript(episode.id, nextId, decisions);
  expect((await stagesOf(episode)).map(([id]) => id)).not.toContain(target.id);
  // 还撤销得了，断开的白模不能清。
  await tidyPrevizes(studio);

  await undo(records[0]?.id ?? '');
  expect(await stagesOf(episode)).toEqual(before);
  const jobs = await settings.shotJobs(target.id);
  expect(jobs.candidates).toHaveLength(1);
  expect(jobs.selection?.jobId).toBe(jobs.candidates[0]?.jobId);
  expect(jobs.lines[0]?.takes).toHaveLength(1);
  expect((await previz()).current).toEqual(made.current);

  // 又换了一次，之后改过这一集：再也撤销不了，才清掉。
  await rescript(episode.id, nextId, decisions);
  const countPrevizes = async () =>
    (
      await studio.db
        .selectFrom('previzes')
        .select('id')
        .where('id', '=', made.current?.id ?? '')
        .execute()
    ).length;
  await tidyPrevizes(studio);
  expect(await countPrevizes()).toBe(1);
  const [other] = await shotsOf(episode);
  if (!other) throw new Error('没有镜头');
  await settings.saveShot(await settings.readShot(other.id), { durationMs: 7000 });
  await tidyPrevizes(studio);
  expect(await countPrevizes()).toBe(0);
});

test('整场挪动：候选跟着走，都不过期', async () => {
  const story = await newProduced();
  const { episode } = story;
  const nextId = await importNext(story, (text) => {
    text.splice(1, 0, ...text.splice(6, 4));
  });
  const { plan } = await compare(story, nextId);
  await rescript(episode.id, nextId, follow(plan.changes));
  const stages = await stagesOf(episode);
  expect(stages.every(([, stage]) => stage === 'selected')).toBe(true);
});

test('镜头挪到另一场，整段一起走；换了地点，候选可能过期，但是还在', async () => {
  const story = await newProduced();
  const { episode } = story;
  const target = shotWith(await shotsOf(episode), '等最后一班车');
  const nextId = await importNext(story, (text) => {
    text.push(...text.splice(4, 1));
  });
  const { plan } = await compare(story, nextId);
  expect(plan.changes.map((one) => one.kind)).toEqual(['moved']);
  const { records } = await rescript(episode.id, nextId, follow(plan.changes));
  const { scenes } = await settings.readEpisode(episode.id);
  expect(scenes[1]?.shots.at(-1)?.id).toBe(target.id);
  await undo(records[0]?.id ?? '');
  const back = await settings.readEpisode(episode.id);
  expect(back.scenes[0]?.shots.map((shot) => shot.id)).toContain(target.id);
  expect((await stagesOf(episode)).every(([, stage]) => stage === 'selected')).toBe(true);
});

test('之后又改过就不能撤销；连着换两次的，从后往前一次次撤销', async () => {
  const story = await newEpisode();
  const { episode, oldId } = story;
  const secondId = await importNext(story, (text) => {
    text[3] = '阿栀：你怎么还站在雨里，不进去躲一躲？';
  });
  const thirdId = await importNext(story, (text) => {
    text[3] = '阿栀：你还在等谁？';
  });
  for (const nextId of [secondId, thirdId]) {
    await rescript(episode.id, nextId, follow((await compare(story, nextId)).plan.changes));
  }
  const [last, first] = await recordsOf(episode.id);
  expect([last?.undo?.can, first?.undo?.can]).toEqual([true, false]);
  expect((await undo(first?.id ?? '')).statusCode).toBe(409);
  expect((await undo(last?.id ?? '')).statusCode).toBe(200);
  expect((await recordsOf(episode.id))[1]?.undo).toEqual({
    can: true,
    why: '',
    place: null,
    turnsReal: [],
  });

  const [shot] = await shotsOf(episode);
  if (!shot) throw new Error('没有镜头');
  await settings.saveShot(shot, { action: '后来又改过' });
  const refused = await undo(first?.id ?? '');
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'version_conflict']);
  expect((await shotsOf(episode))[0]?.action).toBe('后来又改过');
  expect((await compare(story, oldId)).plan.changes.map((one) => one.kind)).toEqual(['line']);
});

const spoken =
  '那只黑猫又回来了，它一直跟着他们，从城里跟到了这个没有人的旧站台上，一步也不肯离开。';

test('新加的镜头生成过之后，不能再撤销，写明原因；花过钱的候选还在，选用也在', async () => {
  const story = await newProduced();
  const { episode } = story;
  const nextId = await importNext(story, (text) => {
    text.splice(4, 0, spoken);
  });
  const { plan } = await compare(story, nextId);
  const [added] = plan.changes;
  if (added?.kind !== 'added') throw new Error('应该是新加的一处');
  const { records } = await rescript(episode.id, nextId, [
    { key: added.key, choice: 'own', own: { shots: added.draft } },
  ]);
  const id = records[0]?.id ?? '';
  expect(records[0]?.undo).toEqual({ can: true, why: '', place: null, turnsReal: [] });

  const fresh = shotWith(await shotsOf(episode), '那只黑猫又回来了');
  const job = await settings.submitVideo(fresh);
  // 正在生成的也一样：钱已经占着了。
  const why = expect.stringContaining(`在镜头 ${fresh.number} 里已经生成过`);
  expect((await recordsOf(episode.id))[0]?.undo).toEqual({
    can: false,
    why,
    place: null,
    turnsReal: [],
  });
  await completeJobs(studio);
  const refused = await undo(id);
  expect([refused.statusCode, refused.json().message]).toEqual([409, why]);
  expect((await settings.shotJobs(fresh.id)).candidates.map((one) => one.jobId)).toEqual([job.id]);
});

test('新镜头的生成失败了、取消了，又没有花钱的，不挡住撤销', async () => {
  const story = await newProduced();
  const { episode } = story;
  const nextId = await importNext(story, (text) => {
    text.splice(4, 0, spoken);
  });
  const [added] = (await compare(story, nextId)).plan.changes;
  if (added?.kind !== 'added') throw new Error('应该是新加的一处');
  const { records } = await rescript(episode.id, nextId, [
    { key: added.key, choice: 'own', own: { shots: added.draft } },
  ]);
  const { id } = await settings.submitVideo(shotWith(await shotsOf(episode), '那只黑猫又回来了'));
  expect((await recordsOf(episode.id))[0]?.undo?.can).toBe(false);
  expect((await me.send('POST', `/api/jobs/${id}/cancel`, { body: {} })).statusCode).toBeLessThan(
    300,
  );
  expect((await recordsOf(episode.id))[0]?.undo).toEqual({
    can: true,
    why: '',
    place: null,
    turnsReal: [],
  });
  expect((await undo(records[0]?.id ?? '')).statusCode).toBe(200);
});

/** 头两个镜头合成一段、做好视频并选用；中间插进一段新的，会把它们分开。 */
async function newMerged() {
  const story = await newProduced();
  const { episode } = story;
  const [first, second] = await shotsOf(episode);
  if (!first || !second || first.segment.id === second.segment.id) throw new Error('镜头不对');
  const regroup = (segments: string[], groups: string[][]) =>
    me.send('POST', '/api/segments/regroup', { body: { segments, groups } });
  const merged = await regroup([first.segment.id, second.segment.id], [[first.id, second.id]]);
  expect([merged.statusCode, merged.body]).toEqual([200, expect.anything()]);
  const { segment } = await settings.readShot(first.id);
  const generate = async () => {
    const { id } = await settings.submitVideo(await settings.readShot(first.id));
    await completeJobs(studio);
    await me.send('POST', `/api/segments/${segment.id}/selection`, {
      body: { jobId: id, replaces: null },
    });
    return id;
  };
  const nextId = await importNext(story, (text) => {
    text.splice(3, 0, spoken);
  });
  const decide = async () =>
    (await compare(story, nextId)).plan.changes.map(
      (one): RescriptDecision =>
        one.kind === 'added'
          ? { key: one.key, choice: 'own', own: { shots: one.draft } }
          : { key: one.key, choice: 'keep' },
    );
  return { ...story, first, second, segment, regroup, generate, nextId, decide };
}

test('合成的一段被隔开：原来的候选写明不能再选用，还找得到；各自以前的候选又能选；撤销后都回来', async () => {
  const story = await newMerged();
  const { episode, first, second, segment, nextId, decide } = story;
  const jobId = await story.generate();
  const { effects, plan } = await compare(story, nextId);
  expect(effects[plan.changes[0]?.key ?? '']).toMatchObject({ unusable: 1, candidates: 0 });
  const { summary } = await preview(episode.id, nextId, await decide());
  expect(summary.unusable).toEqual({ candidates: 1, selected: 1 });
  expect(summary.expiring.candidates).toBe(0);
  expect(summary.redo.simulated).toBeGreaterThan(0);

  const { records } = await rescript(episode.id, nextId, await decide());
  for (const [shot, own] of [
    [first, first.segment.id],
    [second, second.segment.id],
  ] as const) {
    // 合成一段之前各自的段又接着用，它的候选和选用都在。
    expect((await settings.readShot(shot.id)).segment.id).toBe(own);
    const jobs = await settings.shotJobs(shot.id);
    expect([jobs.candidates.length, jobs.retired.map((one) => one.jobId)]).toEqual([1, [jobId]]);
    expect(jobs.selection).not.toBeNull();
  }

  expect(records[0]?.undo).toEqual({ can: true, why: '', place: null, turnsReal: [] });
  expect((await undo(records[0]?.id ?? '')).statusCode).toBe(200);
  const back = await settings.shotJobs(second.id);
  expect((await settings.readShot(second.id)).segment.id).toBe(segment.id);
  expect([back.candidates.map((one) => one.jobId), back.selection?.jobId]).toEqual([
    [jobId],
    jobId,
  ]);
});

test('合成的一段分开之后换回以前的官方模型：预览和记录都写明会真的花钱', async () => {
  const story = await newMerged();
  await story.generate();
  const { db } = studio;
  await db
    .updateTable('works')
    .set({ video_model: 'self-hosted-magi-2' })
    .where('id', '=', story.first.work.id)
    .execute();
  await db
    .updateTable('segments')
    .set({ video_model: 'magi-2' })
    .where('id', '=', story.first.segment.id)
    .execute();
  const { summary } = await preview(story.episode.id, story.nextId, await story.decide());
  const turnsReal = [
    expect.stringMatching(/现在用自己部署的，不另外计费。改了之后用 MAGI-2，.*真的花钱/),
  ];
  expect(summary).toMatchObject({ turnsReal, redo: { free: true, simulated: 0 } });
  expect(summary.redo.real).toBeGreaterThan(0);
  const { records } = await rescript(story.episode.id, story.nextId, await story.decide());
  expect(records[0]?.summary.turnsReal).toEqual(turnsReal);
});

test('撤销之后从自己部署的换回官方：撤销之前写明会真的花钱', async () => {
  const story = await newMerged();
  const { db } = studio;
  const { first } = story;
  const setDefault = (video_model: string) =>
    db.updateTable('works').set({ video_model }).where('id', '=', first.work.id).execute();
  await setDefault('magi-2');
  await db
    .updateTable('segments')
    .set({ video_model: 'self-hosted-magi-2' })
    .where('id', '=', first.segment.id)
    .execute();
  const { records } = await rescript(story.episode.id, story.nextId, await story.decide());
  expect(records[0]?.summary.turnsReal).toBeUndefined();
  expect(records[0]?.undo).toMatchObject({
    can: true,
    turnsReal: [
      `镜头 ${first.number} 现在用自己部署的，不另外计费。撤销之后用 MAGI-2，生成视频会真的花钱`,
    ],
  });
  // 换回去的也不花钱，就不提。
  await setDefault('simulated:magi-2');
  expect((await recordsOf(story.episode.id))[0]?.undo?.turnsReal).toEqual([]);
});

test('删掉合成一段里的一个镜头：剩下的换回以前的一段，合着的候选还找得到', async () => {
  const story = await newMerged();
  const { episode, first, second } = story;
  const jobId = await story.generate();
  const { paragraphs } = (
    await studio.pool.query('select paragraphs from shot_sources where shot_id = $1', [second.id])
  ).rows[0] as { paragraphs: number[] };
  const nextId = await importNext(story, (text) => {
    text.splice((paragraphs[0] ?? 0) - 1, paragraphs.length);
  });
  const { plan, effects } = await compare(story, nextId);
  expect(effects[`shot:${second.id}`]).toMatchObject({ unusable: 1 });
  const { records } = await rescript(
    episode.id,
    nextId,
    plan.changes.map((one) => ({
      key: one.key,
      choice: one.key === `shot:${second.id}` ? 'follow' : 'keep',
    })),
  );
  const left = await settings.shotJobs(first.id);
  expect((await settings.readShot(first.id)).segment.id).toBe(first.segment.id);
  expect(left.retired.map((one) => one.jobId)).toEqual([jobId]);
  expect((await undo(records[0]?.id ?? '')).statusCode).toBe(200);
  expect((await settings.shotJobs(second.id)).selection?.jobId).toBe(jobId);
});

test('合成的一段正在生成时，不能分开；做好之后就可以', async () => {
  const story = await newMerged();
  const { episode, first, nextId, decide } = story;
  await settings.submitVideo(await settings.readShot(first.id));
  const refused = await tryPreview(episode.id, nextId, await decide());
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'not_ready']);
  expect(refused.json().message).toContain('正在生成视频');
  await completeJobs(studio);
  await rescript(episode.id, nextId, await decide());
});

test('因为停着的视频不能换、不能撤销时，写明能去哪里处理；取消之后就可以', async () => {
  const { episode, first, nextId, decide } = await newMerged();
  const hold = async (shotId: string) => {
    const { id } = await settings.submitVideo(await settings.readShot(shotId));
    const set = { provider_status: 'paused' as const, paused_at: new Date() };
    await studio.db.updateTable('jobs').set(set).where('id', '=', id).execute();
    return id;
  };
  const held = await hold(first.id);
  const decisions = await decide();
  const refused = await tryPreview(episode.id, nextId, decisions);
  expect([refused.statusCode, refused.json().place]).toEqual([409, 'held']);
  expect(refused.json().message).toContain('镜头 1、2 合成了一段，有视频因为余额不足停着');
  await me.send('POST', `/api/jobs/${held}/cancel`);
  const { records } = await rescript(episode.id, nextId, decisions);

  // 换剧本时新加的镜头，视频还停着：没有花钱，取消就能撤销。
  const added = shotWith(await shotsOf(episode), '那只黑猫又回来了');
  const waiting = await hold(added.id);
  const [record] = await recordsOf(episode.id);
  expect(record?.undo).toEqual({
    can: false,
    turnsReal: [],
    why: expect.stringContaining(`镜头 ${added.number} 有视频因为余额不足停着`),
    place: 'held',
  });
  const late = await undo(records[0]?.id ?? '');
  expect([late.statusCode, late.json().place]).toEqual([409, 'held']);
  // 页面会在前面写“没有撤销：”，这里不再写一遍。
  expect(late.json().message).toBe(record?.undo?.why);
  await me.send('POST', `/api/jobs/${waiting}/cancel`);
  expect((await undo(records[0]?.id ?? '')).statusCode).toBe(200);
});

test('确认、撤销和提交视频同时发生：后到的等先到的做完，不会为不再用的段花钱', async () => {
  const story = await newMerged();
  const { episode, first, segment, nextId, decide } = story;
  const spentOn = async () =>
    (await studio.pool.query('select id from jobs where segment_id = $1', [segment.id])).rows
      .length;
  const decisions = await decide();

  // 先在提交：确认要等它，之后发现正在生成，一处都不改。
  const seen = await preview(episode.id, nextId, decisions);
  const whole = await settings.readShot(first.id);
  const [submitted, late] = await slowly(studio.pool, 'insert on jobs', () =>
    overlap(
      () => settings.trySubmitVideo(whole),
      () => tryConfirm(episode.id, nextId, decisions, seen),
    ),
  );
  expect([submitted.statusCode, late.statusCode]).toEqual([201, 409]);
  await completeJobs(studio);

  // 先在确认：提交要等它，之后发现这一段不再用，不花钱。
  const before = await spentOn();
  const again = await preview(episode.id, nextId, decisions);
  const [confirmed, refused] = await slowly(studio.pool, 'insert on shot_sources', () =>
    overlap(
      () => tryConfirm(episode.id, nextId, decisions, again),
      () => settings.trySubmitVideo(whole),
    ),
  );
  expect([confirmed.statusCode, refused.statusCode]).toEqual([201, 409]);
  expect(await spentOn()).toBe(before);

  // 撤销也一样：先在提交新镜头的视频，撤销就不成；先在撤销，提交就不成。
  const [record] = await recordsOf(episode.id);
  const fresh = shotWith(await shotsOf(episode), '那只黑猫又回来了');
  const [undone, lost] = await slowly(studio.pool, 'delete on shots', () =>
    overlap(
      () => undo(record?.id ?? ''),
      () => settings.trySubmitVideo(fresh),
    ),
  );
  expect([undone.statusCode, lost.statusCode < 500 && lost.statusCode >= 400]).toEqual([200, true]);
  const { records } = await rescript(episode.id, nextId, await decide());
  const next = shotWith(await shotsOf(episode), '那只黑猫又回来了');
  const [paid, kept] = await slowly(studio.pool, 'insert on jobs', () =>
    overlap(
      () => settings.trySubmitVideo(next),
      () => undo(records[0]?.id ?? ''),
    ),
  );
  expect([paid.statusCode, kept.statusCode]).toEqual([201, 409]);
  await completeJobs(studio);
  expect((await settings.shotJobs(next.id)).candidates).toHaveLength(1);
});

test('正好在换剧本时提交改到的镜头：等换完再看，不会按旧内容花钱', async () => {
  const story = await newProduced();
  const { episode } = story;
  const nextId = await importNext(story, (text) => {
    text[3] = (text[3] ?? '').replace('不', '怎么不');
  });
  const { changes } = (await compare(story, nextId)).plan;
  expect(changes).toMatchObject([{ kind: 'line', choices: ['follow', 'keep', 'own'] }]);
  const [change] = changes;
  const decisions = follow(changes);
  const seen = await preview(episode.id, nextId, decisions);
  const before = await shotsOf(episode);
  const count = async () =>
    (await studio.pool.query(`select id from jobs where kind = 'video'`)).rows.length;
  const jobs = await count();
  const quotes = await Promise.all(before.map((shot) => settings.preview(shot)));
  const edited = before.findIndex(({ id }) => change?.kind === 'line' && id === change.shotId);
  const shot = before[edited] as Shot;
  const [confirmed, late] = await slowly(studio.pool, 'insert on shot_sources', () =>
    overlap(
      () => tryConfirm(episode.id, nextId, decisions, seen),
      () =>
        me.send('POST', `/api/segments/${shot.segment.id}/videos`, {
          body: {
            requestId: crypto.randomUUID(),
            fingerprint: quotes[edited]?.quote?.fingerprint,
            scenario: 'success',
          },
        }),
    ),
  );
  expect([confirmed.statusCode, late.statusCode, late.json().error]).toEqual([
    201,
    409,
    'quote_changed',
  ]);
  expect(await count()).toBe(jobs);
});

test('标题删掉：两场合成一场，空了的那一场去掉；撤销之后回来，和原来一样', async () => {
  const story = await newProduced();
  const { episode } = story;
  const before = await readRows(studio.db, episode.id);
  const nextId = await importNext(story, (text) => {
    text.splice(6, 1);
  });
  const { plan, effects } = await compare(story, nextId);
  expect(plan.changes).toMatchObject([{ kind: 'moved', cause: 'heading', old: [7, 8, 9, 10] }]);
  const [moved] = plan.changes;
  // 换了地点，这几段的候选都会过期。
  expect(effects[moved?.key ?? '']?.candidates).toBeGreaterThan(0);
  const { summary } = await preview(episode.id, nextId, follow(plan.changes));
  expect(summary.scenes).toEqual([
    { label: '第 2 场 · 末班车厢 · 夜，内景', what: ['标题删掉了，里面也没有镜头了，去掉'] },
  ]);
  const { records } = await rescript(episode.id, nextId, follow(plan.changes));
  const { scenes } = await settings.readEpisode(episode.id);
  expect(scenes.map((scene) => scene.location.name)).toEqual(['旧站台']);
  expect(scenes[0]?.shots).toHaveLength(before.shots.length);

  expect((await undo(records[0]?.id ?? '')).statusCode).toBe(200);
  const plain = (rows: object[]) =>
    rows.map((row) => ({ ...row, version: undefined, save_id: undefined }));
  const after = await readRows(studio.db, episode.id);
  expect(plain(after.scenes)).toEqual(plain(before.scenes));
  expect(plain(after.shots)).toEqual(plain(before.shots));
  expect((await stagesOf(episode)).every(([, stage]) => stage === 'selected')).toBe(true);
});

test('中间加了标题：建新的一场，后面的镜头挪进去', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const nextId = await importNext(story, (text) => {
    text.splice(9, 0, '1-3 医院天台 清晨 外');
  });
  const { plan } = await compare(story, nextId);
  expect(plan.changes).toMatchObject([{ kind: 'added', choices: ['follow', 'keep', 'own'] }]);
  const shot = shotWith(await shotsOf(episode), '忽然全灭了');
  await rescript(episode.id, nextId, follow(plan.changes));
  const { scenes } = await settings.readEpisode(episode.id);
  expect(scenes.map((scene) => scene.location.name)).toEqual(['旧站台', '末班车厢', '医院天台']);
  expect(scenes[2]?.shots[0]?.id).toBe(shot.id);
});

const readStage = async (sceneId: string): Promise<Stage> =>
  (await settings.send('GET', `/api/scenes/${sceneId}/stage`)).json();
async function arrange(sceneId: string): Promise<Stage> {
  const { version, people } = await readStage(sceneId);
  const response = await settings.send('PATCH', `/api/scenes/${sceneId}/stage`, {
    body: change(version, { people: people.map((one) => ({ ...one, x: one.x + 0.5 })) }),
  });
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  return response.json();
}

test('去掉的一场摆过舞台：撤销之后回来，和原来一样', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const [, second] = (await settings.readEpisode(episode.id)).scenes;
  const { version, saveId, people, shots } = await arrange(second?.id ?? '');
  const nextId = await importNext(story, (text) => {
    text.splice(6, 1);
  });
  const { plan } = await compare(story, nextId);
  const { records } = await rescript(episode.id, nextId, follow(plan.changes));
  expect((await settings.send('GET', `/api/scenes/${second?.id}/stage`)).statusCode).toBe(404);
  expect((await undo(records[0]?.id ?? '')).statusCode).toBe(200);
  expect(await readStage(second?.id ?? '')).toMatchObject({
    ...{ arranged: true, version, saveId, people, shots },
  });
});

test('去掉的一场出过空景：撤销之后还是它的，选的那张也还在', async () => {
  const story = await newEpisode();
  const { episode, work } = story;
  const [, second] = (await settings.readEpisode(episode.id)).scenes;
  const sceneId = second?.id ?? '';
  // 任务和选用直接写库，出图由 openings.test.ts 查。
  const made = await studio.db
    .insertInto('jobs')
    .values({
      ...{ request_id: crypto.randomUUID(), request_item: 'front 1', work_id: work.id },
      ...{ kind: 'image', image_target: 'plate', scene_id: sceneId, simulated: true },
      ...{ model: 'self-hosted-h3-image', model_label: '自部署 H3-Image', shot_number: null },
      input: JSON.stringify({ title: '空景', plate: { side: 'front', from: '', time: '' } }),
      ...{ estimated_cents: 0, cost_cents: 0, cost_state: 'settled', status: 'succeeded' },
      created_by: (await studio.db.selectFrom('users').select('id').executeTakeFirstOrThrow()).id,
    })
    .returning(['id', 'created_by'])
    .executeTakeFirstOrThrow();
  await studio.db
    .insertInto('picture_choices')
    .values({
      ...{ work_id: work.id, scene_id: sceneId, side: 'front', job_id: made.id },
      chosen_by: made.created_by,
    })
    .execute();
  const nextId = await importNext(story, (text) => {
    text.splice(6, 1);
  });
  const { plan } = await compare(story, nextId);
  const { records } = await rescript(episode.id, nextId, follow(plan.changes));
  const read = () =>
    studio.db
      .selectFrom('jobs')
      .leftJoin('picture_choices as choice', 'choice.job_id', 'jobs.id')
      .select(['jobs.scene_id', 'choice.scene_id as chosen_for'])
      .where('jobs.id', '=', made.id)
      .executeTakeFirst();
  expect(await read()).toEqual({ scene_id: null, chosen_for: null });
  expect((await undo(records[0]?.id ?? '')).statusCode).toBe(200);
  expect(await read()).toEqual({ scene_id: sceneId, chosen_for: sceneId });
});

test('新加的一场摆过舞台之后，不能再撤销，写明原因', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const nextId = await importNext(story, (text) => {
    text.splice(9, 0, '1-3 医院天台 清晨 外');
  });
  const { plan } = await compare(story, nextId);
  const { records } = await rescript(episode.id, nextId, follow(plan.changes));
  const added = (await settings.readEpisode(episode.id)).scenes[2];
  const noted = await settings.send('PATCH', `/api/scenes/${added?.id}/stage`, {
    body: change(1, { note: '两个人都靠着栏杆' }),
  });
  expect([noted.statusCode, noted.body]).toEqual([200, expect.anything()]);
  const refused = await undo(records[0]?.id ?? '');
  expect([refused.statusCode, refused.body]).toEqual([409, expect.stringContaining('舞台')]);
});

test('两个窗口先后确认：后一个说明别处改过，不说主人漏了', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const [first, second] = [
    await importNext(story, (text) => {
      text[3] = '阿栀：你怎么还站在雨里，不进去躲一躲？';
    }),
    await importNext(story, (text) => {
      text[4] = '陆沉：走吧。';
    }),
  ];
  const mine = await compare(story, second);
  const decisions = follow(mine.plan.changes);
  const seen = await preview(episode.id, second, decisions);
  await rescript(episode.id, first, follow((await compare(story, first)).plan.changes));

  const late = await tryConfirm(episode.id, second, decisions, seen);
  expect([late.statusCode, late.json().error]).toEqual([409, 'version_conflict']);
  const again = (seen?: string) => tryPreview(episode.id, second, decisions, seen);
  expect((await again(mine.fingerprint)).statusCode).toBe(409);
  // 看的就是最新的，真的漏了。
  expect((await again()).statusCode).toBe(400);
});

test('对照打开之后，别处刚存好的台词不会被盖掉：预览就停下，只有变过的那一处不一样', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const nextId = await importNext(story, (text) => {
    text[3] = '阿栀：你怎么还站在雨里，不进去躲一躲？';
    text[4] = '陆沉：我在等最后一班车，它不会来了。';
  });
  const opened = await compare(story, nextId);
  const decisions = follow(opened.plan.changes);
  const shot = shotWith(await shotsOf(episode), '你怎么还站在这里');
  await settings.saveShot(shot, {
    lines: shot.lines.map((line) => ({ ...line, text: '你怎么一个人在这里？' })),
  });

  const rows = await readRows(studio.db, episode.id);
  const late = await tryPreview(episode.id, nextId, decisions, opened.fingerprint);
  expect([late.statusCode, late.json().error]).toEqual([409, 'version_conflict']);
  expect(await readRows(studio.db, episode.id)).toEqual(rows);

  const now = await compare(story, nextId);
  const same = now.plan.changes.filter((change) =>
    opened.plan.changes.some((one) => JSON.stringify(one) === JSON.stringify(change)),
  );
  expect(now.plan.changes).toHaveLength(2);
  expect(same).toMatchObject([
    { kind: 'line', before: { text: '我在等最后一班车，它还没有来。' } },
  ]);
  // 不写看的是哪一份的，不能提交。
  const without = await me.send('POST', `/api/episodes/${episode.id}/rescript/preview`, {
    body: { scriptEpisodeId: nextId, decisions },
  });
  expect(without.statusCode).toBe(400);
});

test('有人一直在改同一集，主人同时换剧本：存好的每一句都还在，或者主人看过之后才换掉', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const nextId = await importNext(story, (text) => {
    text[3] = '阿栀：你怎么还站在雨里，不进去躲一躲？';
    text[8] = '陆沉：睡吧，到了站我叫你。';
  });
  const targets = (await shotsOf(episode)).filter((shot) => shot.lines.length > 0);
  const saved = new Map<string, string>();
  let isDone = false;
  let conflicts = 0;
  const agent = async () => {
    for (let time = 0; time < 40 && !isDone; time += 1) {
      const shot = await settings.readShot(targets[time % targets.length]?.id ?? '');
      const text = `别处写的第 ${time} 句。`;
      const lines = shot.lines.map((line) => ({ ...line, text }));
      const response = await settings.trySaveShot(shot, { lines });
      if (response.statusCode === 200) saved.set(shot.id, text);
      else expect(response.statusCode).toBe(409);
      await sleep(30);
    }
  };
  /** 看到是别处写的，就保持原样；没有人动过的才照新的改。 */
  const owner = async () => {
    while (!isDone) {
      const seen = await compare(story, nextId);
      const decisions = seen.plan.changes.map((one): RescriptDecision => {
        const isTouched = 'before' in one && JSON.stringify(one.before).includes('别处写的');
        return { key: one.key, choice: isTouched ? 'keep' : 'follow' };
      });
      const shown = await tryPreview(episode.id, nextId, decisions, seen.fingerprint);
      const response =
        shown.statusCode === 200
          ? await tryConfirm(episode.id, nextId, decisions, shown.json<RescriptPreview>())
          : shown;
      isDone = response.statusCode === 201;
      if (isDone) return;
      expect(response.statusCode).toBe(409);
      conflicts += 1;
    }
  };
  await Promise.all([agent(), owner()]);
  expect(conflicts).toBeGreaterThan(0);
  expect(saved.size).toBeGreaterThan(0);
  for (const [id, text] of saved) {
    expect((await settings.readShot(id)).lines.map((line) => line.text)).toEqual([text]);
  }
  expect(await recordsOf(episode.id)).toHaveLength(1);
});

test('换过剧本之后，画布上的剧本也是新的那份；撤销之后回到原来的', async () => {
  const story = await newEpisode();
  const { episode, oldId } = story;
  const nextId = await importNext(story, (text) => {
    text[2] = '雪落在生锈的站牌上，灯光忽明忽暗。';
  });
  const scriptOf = async () =>
    (await me.send('GET', `/api/episodes/${episode.id}/canvas`)).json<EpisodeCanvas>().script;
  expect((await scriptOf())?.id).toBe(oldId);
  const { records } = await rescript(
    episode.id,
    nextId,
    follow((await compare(story, nextId)).plan.changes),
  );
  expect(await scriptOf()).toMatchObject({
    id: nextId,
    excerpt: expect.stringContaining('雪落在生锈的站牌上'),
  });
  await undo(records[0]?.id ?? '');
  expect((await scriptOf())?.id).toBe(oldId);
});

test('要删的镜头正在生成时，写明有几个，不会看不出来', async () => {
  const story = await newProduced();
  const { episode } = story;
  const target = shotWith(await shotsOf(episode), '等最后一班车');
  await settings.submitVideo(target);
  const nextId = await importNext(story, (text) => {
    text.splice(4, 1);
  });
  const { plan, effects } = await compare(story, nextId);
  const decisions = plan.changes.map(
    (one): RescriptDecision => ({ key: one.key, choice: 'follow' }),
  );
  expect(effects[`shot:${target.id}`]?.active).toBe(1);
  expect((await preview(episode.id, nextId, decisions)).summary.expiring.active).toBe(1);
  await completeJobs(studio);
});

test('要删的镜头有停着的视频时，和正在生成的分开数', async () => {
  const story = await newProduced();
  const { episode } = story;
  const target = shotWith(await shotsOf(episode), '等最后一班车');
  const { id } = await settings.submitVideo(target);
  await studio.db
    .updateTable('jobs')
    .set({ provider_status: 'paused', paused_at: new Date() })
    .where('id', '=', id)
    .execute();
  const nextId = await importNext(story, (text) => {
    text.splice(4, 1);
  });
  const { plan, effects } = await compare(story, nextId);
  expect(effects[`shot:${target.id}`]).toMatchObject({ active: 0, held: 1 });
  const decisions = plan.changes.map(
    (one): RescriptDecision => ({ key: one.key, choice: 'follow' }),
  );
  const { summary } = await preview(episode.id, nextId, decisions);
  expect(summary.expiring).toMatchObject({ active: 0, held: 1 });
  await me.send('POST', `/api/jobs/${id}/cancel`);
});

test('一个镜头的动作有两处决定时，预览给出合起来的样子', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const shots = await shotsOf(episode);
  const [first, other] = [shotWith(shots, '灯光忽明忽暗'), shotWith(shots, '远处传来汽笛声')];
  // 让一个镜头照着两段。
  expect((await me.send('DELETE', `/api/shots/${other.id}`)).statusCode).toBe(204);
  const action = `${SCRIPT[2]}\n${SCRIPT[5]}`;
  await studio.pool.query('update shots set action = $1 where id = $2', [action, first.id]);
  await studio.pool.query('delete from shot_sources where shot_id = $1', [first.id]);
  await studio.pool.query(
    `insert into shot_sources (shot_id, work_id, paragraphs, lines, action)
      select id, work_id, '{3,6}', '[]', $2 from shots where id = $1`,
    [first.id, action],
  );
  const nextId = await importNext(story, (text) => {
    text[2] = '雨水顺着生锈的站牌往下淌，灯全灭了。';
    text[5] = '远处传来汽笛声，两个人同时站起来。';
  });
  const { plan } = await compare(story, nextId);
  const own = plan.changes.filter((one) => one.kind === 'action' && one.shotId === first.id);
  expect(own).toHaveLength(2);
  const written = action.replace('灯光忽明忽暗', '灯光刺眼');
  const decisions = plan.changes.map((one): RescriptDecision => {
    if (one.key === own[0]?.key) return { key: one.key, choice: 'own', own: { action: written } };
    return { key: one.key, choice: one.choices.includes('follow') ? 'follow' : 'keep' };
  });
  const after = '雨水顺着生锈的站牌往下淌，灯光刺眼。\n远处传来汽笛声，两个人同时站起来。';
  const { actions } = await preview(episode.id, nextId, decisions);
  expect(actions).toEqual([{ shotId: first.id, number: first.number, before: action, after }]);
  await rescript(episode.id, nextId, decisions);
  expect((await settings.readShot(first.id)).action).toBe(after);
});

test('studio 更新后表里加了列，以前换过的照旧能撤销：内容和原来一样，新的列用默认的', async () => {
  const story = await newEpisode();
  const { episode } = story;
  const before = await shotsOf(episode);
  const nextId = await importNext(story, (text) => {
    text[3] = '阿栀：走吧。';
    text.splice(4, 2);
  });
  await rescript(episode.id, nextId, followAll((await compare(story, nextId)).plan.changes));
  expect((await shotsOf(episode)).length).toBeLessThan(before.length);
  await studio.pool.query(`
    alter table shots add column added_later integer not null default 7;
    alter table lines add column added_later integer not null default 7`);
  try {
    const [record] = await recordsOf(episode.id);
    expect(record?.undo).toMatchObject({ can: true, why: '' });
    const undone = await undo(record?.id ?? '');
    expect(undone.statusCode, undone.body).toBeLessThan(300);
    const { rows } = await studio.pool.query(
      'select distinct added_later from lines union select added_later from shots',
    );
    expect(rows).toEqual([{ added_later: 7 }]);
  } finally {
    await studio.pool.query(`
      alter table shots drop column added_later;
      alter table lines drop column added_later`);
  }
  const contentOf = (shots: Shot[]) =>
    shots.map(({ id, action, durationMs, cast, lines }) => ({
      id,
      action,
      durationMs,
      cast,
      lines,
    }));
  expect(contentOf(await shotsOf(episode))).toEqual(contentOf(before));
});

test('能设停顿之前换过的：更新之后能撤销，停顿都是平常的；更新之后又改过停顿的，不能撤销', async () => {
  const setUp = async () => {
    const story = await newEpisode();
    const { episode } = story;
    const before = await shotsOf(episode);
    const nextId = await importNext(story, (text) => {
      text[3] = '阿栀：走吧。';
      text.splice(4, 2);
    });
    const { plan } = await compare(story, nextId);
    const { records } = await rescript(episode.id, nextId, followAll(plan.changes));
    const id = records[0]?.id ?? '';
    // 改成那时存下来的样子，里面没有停顿。
    const now = await readRows(studio.db, episode.id);
    const old = <T extends object>(rows: T[]) =>
      rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => !['pause_ms', 'delivery'].includes(key)),
        ),
      );
    const { rows } = await studio.pool.query('select before from rescripts where id = $1', [id]);
    const saved = { ...rows[0].before, lines: old(rows[0].before.lines) };
    const hash = hashOf({ ...now, lines: old(now.lines) } as typeof now);
    await studio.pool.query('alter table rescripts disable trigger user');
    await studio.pool.query('update rescripts set before = $1, after_hash = $2 where id = $3', [
      JSON.stringify(saved),
      hash,
      id,
    ]);
    await studio.pool.query('alter table rescripts enable trigger user');
    return { episode, before, id };
  };
  const one = await setUp();
  expect((await undo(one.id)).statusCode).toBeLessThan(300);
  const linesIn = (shots: Shot[]) => shots.map(({ id, lines }) => ({ id, lines }));
  expect(linesIn(await shotsOf(one.episode))).toEqual(linesIn(one.before));

  const two = await setUp();
  const shot = (await shotsOf(two.episode)).find(({ lines }) => lines.length > 0) as Shot;
  await settings.saveShot(shot, { lines: shot.lines.map((line) => ({ ...line, pauseMs: 900 })) });
  const refused = await undo(two.id);
  expect([refused.statusCode, refused.body]).toEqual([
    409,
    expect.stringContaining('之后又改过这一集'),
  ]);
});

test('删镜头先等着场，不会和换剧本互相等', async () => {
  const story = await newEpisode();
  const [shot] = await shotsOf(story.episode);
  if (!shot) throw new Error('没有镜头');
  const holder = await studio.pool.connect();
  try {
    await holder.query('begin');
    // 换剧本也是先锁场、再锁镜头。
    await holder.query('select id from scenes where id = $1 for update', [shot.scene.id]);
    const removing = me.send('DELETE', `/api/shots/${shot.id}`);
    const isWaiting = async () => {
      const { rows } = await studio.pool.query(
        `select 1 from pg_stat_activity
          where wait_event_type = 'Lock' and datname = current_database()`,
      );
      return rows.length > 0;
    };
    await expect.poll(isWaiting).toBe(true);
    await holder.query('select id from shots where id = $1 for update nowait', [shot.id]);
    await holder.query('commit');
    expect((await removing).statusCode).toBe(204);
  } finally {
    await holder.query('rollback');
    holder.release();
  }
});

// ---- 剧本页、顶栏 ----

test('换过之后，顶栏和剧本列表都认得现在用的是哪一份', async () => {
  const story = await newEpisode();
  const { episode, work, oldId } = story;
  const nextId = await importNext(story, (text) => {
    text[3] = '阿栀：你怎么还站在雨里，不进去躲一躲？';
  });
  await rescript(episode.id, nextId, follow((await compare(story, nextId)).plan.changes));
  const { scripts } = (await me.send('GET', `/api/works/${work.id}/summary`)).json<WorkSummary>();
  expect(scripts).toMatchObject([
    { id: nextId, state: 'confirmed', episodeId: episode.id, isCurrent: true },
    { id: oldId, state: 'confirmed', episodeId: episode.id, isCurrent: false },
  ]);
  expect((await me.readEpisode(nextId)).usedBy).toBe(episode.id);
  expect((await me.readEpisode(oldId)).usedBy).toBeNull();
});

// ---- 只拆几段 ----

test('交给模型只拆新加的几段：另存结果，不会当成整集的拆分稿；旧页面不会再交一次', async () => {
  const story = await newEpisode();
  const nextId = await importNext(story, (text) => {
    text.push('1-3 医院天台 清晨 外', '护士推开铁门。', '护士：病人醒了。');
  });
  const paragraphs = [11, 12, 13];
  const quoteUrl = `/api/script-episodes/${nextId}/partial-quote`;
  const quote = (await me.send('POST', quoteUrl, { body: { paragraphs } })).json<PartialQuote>();
  expect(quote).toMatchObject({
    estimatedCents: null,
    lastJobId: null,
    model: { simulated: true },
  });
  const body = {
    requestId: crypto.randomUUID(),
    paragraphs,
    lastJobId: null,
    fingerprint: quote.fingerprint,
  };
  const url = `/api/script-episodes/${nextId}/partial-split`;
  expect((await me.send('POST', url, { body })).statusCode).toBe(201);
  expect((await me.send('POST', url, { body })).statusCode).toBe(200);
  await runBreakdowns(studio);

  const stale = await me.send('POST', url, { body: { ...body, requestId: crypto.randomUUID() } });
  expect([stale.statusCode, stale.json().error]).toEqual([409, 'quote_changed']);
  const other = await me.send('POST', url, {
    body: { ...body, requestId: crypto.randomUUID(), paragraphs: [12] },
  });
  expect([other.statusCode, other.json().error]).toEqual([409, 'quote_changed']);

  const { plan, split } = await compare(story, nextId);
  expect(split.job).toMatchObject({ status: 'succeeded', paragraphs });
  const added = plan.changes.find((one) => one.kind === 'added');
  const proposal = split.proposals[added?.key ?? ''];
  expect(proposal?.shots).toMatchObject({
    skipped: [11],
    groups: [{ scene: { location: '医院天台', time: '清晨，外景' } }],
  });
  const shots = proposal?.shots.groups.flatMap((group) => group.shots) ?? [];
  expect(shots.flatMap((shot) => shot.lines)).toEqual([
    { character: { name: '护士' }, text: '病人醒了。', tone: '', offscreen: false },
  ]);
  // 剧本页看不到它，整集仍然可以拆。
  const page = await me.readEpisode(nextId);
  expect([page.job, page.breakdowns, page.jobs]).toEqual([null, [], []]);
  await me.submit(story.work.id, [nextId]);

  const decisions: RescriptDecision[] = [
    { key: added?.key ?? '', choice: 'own', own: proposal && { shots: proposal.shots } },
  ];
  await rescript(story.episode.id, nextId, decisions);
  const { scenes } = await settings.readEpisode(story.episode.id);
  expect(scenes.at(-1)?.location.name).toBe('医院天台');
});
