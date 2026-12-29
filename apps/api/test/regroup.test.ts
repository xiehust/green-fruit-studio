import type {
  BatchQuote,
  EpisodeProgress,
  Regrouped,
  RegroupPreview,
  Shot,
  ShotJobs,
} from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { change, completeJobs, settingsClient } from './support.ts';

/** 几个镜头合成一段、拆开：候选和选用不丢，不会一边改一边花钱。 */
let studio: Studio;
let me: ReturnType<typeof settingsClient>;

beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterAll(() => studio.stop());

/** 一场里几个能生成的镜头，每个多少秒。 */
async function newShots(lengths: number[], texts: string[] = []) {
  const story = await me.newReadyShot();
  const { character, look, scene } = story;
  const shots: Shot[] = [];
  for (const [index, length] of lengths.entries()) {
    const seen = index === 0 ? story.shot : await me.newShot(scene.id);
    const text = texts[index];
    shots.push(
      await me.saveShot(seen, {
        cast: [{ characterId: character.id, lookId: look.id }],
        action: `第 ${index + 1} 个动作`,
        durationMs: length * 1000,
        lines: text
          ? [
              {
                id: crypto.randomUUID(),
                characterId: character.id,
                text,
                tone: '',
                offscreen: false,
              },
            ]
          : [],
      }),
    );
  }
  return { ...story, shots };
}

const now = (shots: readonly Shot[]) => Promise.all(shots.map(({ id }) => me.readShot(id)));
/** 现在的段，和想要的分法，写成要提交的内容。sizes 是每段几个镜头。 */
async function inputFor(shots: readonly Shot[], sizes: number[]) {
  const segments = [...new Set((await now(shots)).map(({ segment }) => segment.id))];
  let from = 0;
  const groups = sizes.map((size) => {
    const group = shots.slice(from, from + size).map(({ id }) => id);
    from += size;
    return group;
  });
  return { segments, groups };
}
type Input = Awaited<ReturnType<typeof inputFor>>;
const tryRegroup = (body: Input) => me.send('POST', '/api/segments/regroup', { body });
const regroup = async (shots: readonly Shot[], sizes: number[]): Promise<Regrouped> =>
  me.post('/api/segments/regroup', await inputFor(shots, sizes));
const preview = async (shots: readonly Shot[], sizes: number[]): Promise<RegroupPreview> =>
  me.post('/api/segments/regroup/preview', await inputFor(shots, sizes));
/** 现在怎么分的，用镜头编号写。 */
const partsOf = async (shots: readonly Shot[]) => [
  ...new Set(
    (await now(shots)).map(({ segment }) => segment.shots.map((one) => one.number).join()),
  ),
];
const generate = async (shot: Shot): Promise<ShotJobs> => {
  await me.submitVideo(await me.readShot(shot.id));
  await completeJobs(studio);
  return me.shotJobs(shot.id);
};
const select = (segmentId: string, jobId: string | null, replaces: string | null = null) =>
  me.send('POST', `/api/segments/${segmentId}/selection`, { body: { jobId, replaces } });

test('合成一段再拆开：候选和选用原样回来；期间留着，写明拍的是哪几个镜头，不能选用', async () => {
  const { shots } = await newShots([5, 5]);
  const [first, second] = shots as [Shot, Shot];
  const [made] = (await generate(first)).candidates;
  await generate(second);
  await select(first.segment.id, made?.jobId ?? '');

  const before = await preview(shots, [2]);
  expect(before).toMatchObject({
    before: [{ cents: 250 }, { cents: 250 }],
    after: [{ shots: [{ number: 1 }, { number: 2 }], seconds: 10, cents: 500, simulated: true }],
    turnsReal: [],
    problems: [],
    gains: [],
  });
  expect(before.costs).toEqual([
    '镜头 1 的 1 个候选不能再选用，包括现在选用的那个，因为它们只拍了镜头 1。不会删除，拆开之后又能选',
    '镜头 2 的 1 个候选不能再选用，因为它们只拍了镜头 2。不会删除，拆开之后又能选',
    '以后有一处不满意，要整段一起重做，每个候选 5.00 元',
  ]);
  const { segments } = await regroup(shots, [2]);
  expect(segments).toEqual([
    { id: expect.any(String), shots: shots.map(({ id, number }) => ({ id, number })) },
  ]);
  expect(await me.shotJobs(first.id)).toMatchObject({
    candidates: [],
    selection: null,
    retired: [{ jobId: made?.jobId, shots: [{ number: 1, deleted: false }], selected: true }],
  });
  const refused = await select(first.segment.id, made?.jobId ?? '');
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    expect.stringContaining('不再用'),
  ]);

  const together = await generate(first);
  expect(together.candidates).toHaveLength(1);
  expect((await me.shotJobs(second.id)).candidates).toEqual(together.candidates);
  const back = await preview(shots, [1, 1]);
  expect(back.gains).toEqual([
    '镜头 1 以前这样分的时候做过 1 个候选，又能选了',
    '镜头 2 以前这样分的时候做过 1 个候选，又能选了',
  ]);
  await regroup(shots, [1, 1]);
  expect(await me.shotJobs(first.id)).toMatchObject({
    candidates: [{ jobId: made?.jobId, expired: false }],
    selection: { jobId: made?.jobId },
    retired: [{ shots: [{ number: 1 }, { number: 2 }], selected: false }],
  });
  expect((await me.readShot(first.id)).segment.id).toBe(first.segment.id);
  await regroup(shots, [2]);
  expect((await me.shotJobs(second.id)).candidates).toMatchObject([{ expired: false }]);
});

test('短镜头合起来省钱：各自要按最短的 4 秒算', async () => {
  const { shots } = await newShots([2, 2]);
  const { before, after } = await preview(shots, [2]);
  expect(before.map(({ cents }) => cents)).toEqual([200, 200]);
  expect(after.map(({ cents }) => cents)).toEqual([200]);
  await regroup(shots, [2]);
  expect((await me.preview(await me.readShot(shots[0]?.id ?? ''))).problems).toEqual([]);
  const { costs } = await preview(shots, [1, 1]);
  expect(costs).toContain(
    '镜头 1 只有 2 秒，模拟 MiniMax H3 一次最少 4 秒：生成之前要把时长改成 4 秒，多出的部分以后裁掉',
  );
});

test('不能合的说清楚：太长、造型不同、正在生成、不挨着、不在一场', async () => {
  const { shots, character, episode, location } = await newShots([8, 8, 5]);
  const [first, second, third] = shots as [Shot, Shot, Shot];
  const long = await preview(shots.slice(0, 2), [2]);
  expect(long.problems).toEqual([
    { text: '合起来有 16 秒，模拟 MiniMax H3 一次最多 15 秒', place: null },
  ]);
  const refused = await tryRegroup(await inputFor(shots.slice(0, 2), [2]));
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    '没有改：合起来有 16 秒，模拟 MiniMax H3 一次最多 15 秒',
  ]);

  const coat = await me.approve(await me.readyLook(character.id, '湿外套'));
  await me.saveShot(third, { cast: [{ characterId: character.id, lookId: coat.id }] });
  expect((await preview(shots.slice(1), [2])).problems).toEqual([
    { text: '阿栀在这几个镜头里的造型不同，一段里只能有一个', place: null },
  ]);

  const apart = await tryRegroup({
    segments: [first.segment.id, third.segment.id],
    groups: [[first.id, third.id]],
  });
  expect([apart.statusCode, apart.json().message]).toEqual([400, '只有挨着的镜头能合成一段']);
  const scene = await me.newScene(episode.id, location.id);
  const other = await me.newShot(scene.id);
  const across = await tryRegroup({
    segments: [third.segment.id, other.segment.id],
    groups: [[third.id, other.id]],
  });
  expect(across.statusCode).toBe(400);

  await me.saveShot(second, { durationMs: 5000 });
  await me.submitVideo(first);
  expect((await preview(shots.slice(0, 2), [2])).problems).toEqual([
    { text: '镜头 1 正在生成视频，等它有了结果再改，不然做好了也不能选用', place: null },
  ]);
  await completeJobs(studio);
  await regroup(shots.slice(0, 2), [2]);
  expect(await partsOf(shots)).toEqual(['1,2', '3']);
});

test('余额不足停着的，写明先充值、确认或取消，不说等它有结果', async () => {
  const { shots } = await newShots([5, 5]);
  const [first] = shots as [Shot, Shot];
  const job = await me.submitVideo(first);
  const problems = async (set: object) => {
    await studio.db.updateTable('jobs').set(set).where('id', '=', job.id).execute();
    return (await preview(shots, [2])).problems;
  };
  const now = new Date();
  expect(await problems({ provider_status: 'paused', paused_at: now })).toEqual([
    {
      text: '镜头 1 有视频因为余额不足停着，还没有交给供应商，等是等不到的。先取消它，或者充值、确认之后等它做好，再改',
      place: 'held',
    },
  ]);
  expect(await problems({ confirm_reasons: ['old'] })).toEqual([
    {
      text: '镜头 1 有视频停着，还没有交给供应商，等你确认要不要接着交。先确认或取消它，再改',
      place: 'held',
    },
  ]);
  await me.post(`/api/jobs/${job.id}/cancel`);
  expect((await preview(shots, [2])).problems).toEqual([]);
});

test('没收到回答时再试一次没有关系；别处改过的不会盖掉', async () => {
  const { shots } = await newShots([4, 4, 4]);
  const merge = await inputFor(shots, [2, 1]);
  const answers = await Promise.all([1, 2, 3].map(() => tryRegroup(merge)));
  expect(answers.map(({ statusCode }) => statusCode)).toEqual([200, 200, 200]);
  expect(new Set(answers.map(({ body }) => body)).size).toBe(1);
  // 旧页面看到的还是三段。
  const stale = await tryRegroup({ ...merge, groups: [shots.map(({ id }) => id)] });
  expect([stale.statusCode, stale.json().error]).toEqual([409, 'version_conflict']);
  expect(await partsOf(shots)).toEqual(['1,2', '3']);
  await regroup(shots, [1, 2]);
  expect(await partsOf(shots)).toEqual(['1', '2,3']);
  await regroup(shots, [3]);
  await regroup(shots, [2, 1]);
  expect(await partsOf(shots)).toEqual(['1,2', '3']);
  const missing = await tryRegroup({ segments: merge.segments, groups: [[crypto.randomUUID()]] });
  expect(missing.statusCode).toBe(409);
});

test('站位跟着第一个镜头走；模型选得不一样时用作品默认的；旧页面写的站位不会丢进旧的段', async () => {
  const { shots } = await newShots([4, 4]);
  const [first, second] = shots as [Shot, Shot];
  const write = (shot: Shot, blocking: string) =>
    me.send('PATCH', `/api/segments/${shot.segment.id}`, {
      body: change(shot.segment.version, { blocking }),
    });
  await write(first, '阿栀在左');
  await write(second, '阿栀在右');
  await me.post(`/api/segments/${second.segment.id}/video-model`, {
    videoModel: 'simulated:magi-2',
    replaces: null,
  });
  expect((await preview(shots, [2])).costs).toEqual([
    '镜头 2 写的开场站位用不上了：站位只管一段开头的第一帧。拆开之后还在',
    '各段用的视频模型不同，镜头 2 现在用模拟 MAGI-2。合起来之后都用作品默认的模拟 MiniMax H3',
    '以后有一处不满意，要整段一起重做，每个候选 4.00 元',
  ]);
  await regroup(shots, [2]);
  const merged = await me.readShot(second.id);
  expect(merged.segment).toMatchObject({ blocking: '阿栀在左', videoModel: null });
  const late = await write(second, '写到一半');
  expect([late.statusCode, late.json().message]).toEqual([409, expect.stringContaining('刷新')]);
  const picked = await me.send('POST', `/api/segments/${second.segment.id}/video-model`, {
    body: { videoModel: null, replaces: 'simulated:magi-2' },
  });
  expect(picked.statusCode).toBe(409);

  await write(merged, '阿栀在左，朝右看');
  await regroup(shots, [1, 1]);
  const [one, two] = await now(shots);
  expect([one?.segment.blocking, two?.segment.blocking]).toEqual(['阿栀在左，朝右看', '阿栀在右']);
  // 合之前打开的页面，不能用旧的版本盖掉。
  expect((await write(first, '旧页面')).statusCode).toBe(409);
});

test('看过报价之后刚合成一段，旧报价一个都不提交，不会为不能选用的段花钱', async () => {
  const { shots, scene } = await newShots([4, 4]);
  const [first] = shots as [Shot, Shot];
  const { quote } = await me.preview(first);
  const scope = { kind: 'scene', id: scene.id };
  const batch = await me.post<BatchQuote>('/api/batches/quote', { scope });
  await regroup(shots, [2]);
  const single = await me.send('POST', `/api/segments/${first.segment.id}/videos`, {
    body: { requestId: crypto.randomUUID(), fingerprint: quote?.fingerprint },
  });
  expect([single.statusCode, single.json().message]).toEqual([
    409,
    expect.stringContaining('刷新'),
  ]);
  const many = await me.send('POST', '/api/batches', {
    body: { requestId: crypto.randomUUID(), scope, fingerprint: batch.fingerprint },
  });
  expect(many.json().error).toBe('quote_changed');
  expect((await me.shotJobs(first.id)).jobs).toEqual([]);
  const next = await me.post<BatchQuote>('/api/batches/quote', { scope });
  expect(next.items).toMatchObject([{ shots: [{ number: 1 }, { number: 2 }], cents: 400 }]);
});

test('各自选过的模型，合成一段再拆开之后都恢复；合着的时候又选过的，以后来选的为准', async () => {
  const { shots } = await newShots([5, 5, 5]);
  const [first, second] = shots as [Shot, Shot];
  const choose = async (shot: Shot, videoModel: string | null) => {
    const { segment } = await me.readShot(shot.id);
    const body = { videoModel, replaces: segment.videoModel };
    await me.post(`/api/segments/${segment.id}/video-model`, body);
  };
  const modelsNow = async () => (await now(shots)).map(({ segment }) => segment.videoModel);
  const own = [null, 'simulated:magi-2', 'simulated:MiniMax-H3'];
  await choose(second, 'simulated:magi-2');
  await choose(shots[2] as Shot, 'simulated:MiniMax-H3');
  expect(await modelsNow()).toEqual(own);
  const prices = (await preview(shots.slice(0, 2), [2])).before.map(({ cents }) => cents);

  // 一次合三个，也可以先合两个再加一个；怎么拆都回到各自选的。
  await regroup(shots, [3]);
  expect(await modelsNow()).toEqual([null, null, null]);
  const back = await preview(shots, [1, 1, 1]);
  expect(back.after.map(({ modelLabel }) => modelLabel)).toEqual([
    '模拟 MiniMax H3',
    '模拟 MAGI-2',
    '模拟 MiniMax H3',
  ]);
  expect(back.costs.join()).toContain('镜头 2 用模拟 MAGI-2');
  await regroup(shots, [1, 1, 1]);
  expect(await modelsNow()).toEqual(own);
  await regroup(shots, [2, 1]);
  await regroup(shots, [3]);
  await regroup(shots, [2, 1]);
  await regroup(shots, [1, 1, 1]);
  expect(await modelsNow()).toEqual(own);
  expect((await preview(shots.slice(0, 2), [2])).before.map(({ cents }) => cents)).toEqual(prices);

  await regroup(shots, [2, 1]);
  await choose(first, 'simulated:MiniMax-H3');
  expect((await preview(shots.slice(0, 2), [1, 1])).costs.join()).toContain(
    '镜头 2 以前用模拟 MAGI-2，合成一段之后又选了模拟 MiniMax H3，拆开之后用后来选的',
  );
  await regroup(shots.slice(0, 2), [1, 1]);
  expect((await modelsNow()).slice(0, 2)).toEqual(['simulated:MiniMax-H3', 'simulated:MiniMax-H3']);
});

test('提交视频时，正好在合成一段、拆开或者删掉镜头：后到的等先到的做完，不会两边都成', async () => {
  const merged = await newShots([4, 4]);
  const [first] = merged.shots as [Shot];
  const merge = await inputFor(merged.shots, [2]);
  const [done, late] = await slowly(studio.pool, 'insert on segments', () =>
    overlap(
      () => tryRegroup(merge),
      () => me.trySubmitVideo(first),
    ),
  );
  expect([done.statusCode, late.statusCode]).toEqual([200, 409]);

  const split = await inputFor(merged.shots, [1, 1]);
  const whole = await me.readShot(first.id);
  const [parted, lateWhole] = await slowly(studio.pool, 'update of segment_id on shots', () =>
    overlap(
      () => tryRegroup(split),
      () => me.trySubmitVideo(whole),
    ),
  );
  expect([parted.statusCode, lateWhole.statusCode]).toEqual([200, 409]);

  await regroup(merged.shots, [2]);
  const pair = await me.readShot(first.id);
  const [removed, lateRemoved] = await slowly(studio.pool, 'delete on shots', () =>
    overlap(
      () => me.send('DELETE', `/api/shots/${merged.shots[1]?.id}`),
      () => me.trySubmitVideo(pair),
    ),
  );
  expect([removed.statusCode, lateRemoved.statusCode]).toEqual([204, 409]);
  expect((await me.shotJobs(first.id)).jobs).toEqual([]);
});

test('合成一段、拆开或者删掉镜头时，正好在提交视频：后到的不成，写明在生成', async () => {
  const { shots } = await newShots([4, 4]);
  const [first, second] = shots as [Shot, Shot];
  const during = async (act: () => ReturnType<typeof tryRegroup>) => {
    const shot = await me.readShot(first.id);
    const [submitted, late] = await slowly(studio.pool, 'insert on jobs', () =>
      overlap(() => me.trySubmitVideo(shot), act),
    );
    expect([submitted.statusCode, late.statusCode]).toEqual([201, 409]);
    expect(late.json().message).toContain('正在生成视频');
    await completeJobs(studio);
  };
  const merge = await inputFor(shots, [2]);
  await during(() => tryRegroup(merge));
  await regroup(shots, [2]);
  const split = await inputFor(shots, [1, 1]);
  await during(() => tryRegroup(split));
  await during(() => me.send('DELETE', `/api/shots/${second.id}`));
  expect(await partsOf(shots)).toEqual(['1,2']);
});

test('合着的一段正在生成时不能删镜头；有了结果再删，剩下的镜头以前的候选还能选', async () => {
  const { shots } = await newShots([4, 4]);
  const [first, second] = shots as [Shot, Shot];
  const [made] = (await generate(first)).candidates;
  await regroup(shots, [2]);
  await me.submitVideo(await me.readShot(first.id));
  const remove = () => me.send('DELETE', `/api/shots/${second.id}`);
  const refused = await remove();
  expect([refused.statusCode, refused.json().message]).toEqual([
    409,
    expect.stringContaining('正在生成视频'),
  ]);
  await completeJobs(studio);
  expect((await remove()).statusCode).toBe(204);
  const { candidates } = await me.shotJobs(first.id);
  expect(candidates).toMatchObject([{ jobId: made?.jobId }]);
  const at = await me.readShot(first.id);
  expect((await select(at.segment.id, made?.jobId ?? '')).statusCode).toBeLessThan(300);
});

test('同一段里别的镜头缺配音，指给那个镜头；花费和记录在每个镜头都看得到，拆开之后也是', async () => {
  const { shots } = await newShots([4, 4], ['', '好。']);
  const [first, second] = shots as [Shot, Shot];
  await regroup(shots, [2]);
  const { problems, links } = await me.preview(await me.readShot(first.id));
  expect(problems).toEqual(['镜头 2 有 1 句台词还没有配音']);
  expect(links).toEqual([{ text: problems[0], kind: 'speech', id: second.id }]);
  await me.speak(second.id);
  await completeJobs(studio);
  await generate(first);
  const costs = async () =>
    Promise.all(
      shots.map(async ({ id }) => {
        const { spending, jobs } = await me.shotJobs(id);
        return [spending.simulated.settledCents, jobs.map((job) => job.shotNumbers.join())];
      }),
    );
  const expected = [
    [400, ['1,2']],
    [401, ['1,2', '2']],
  ];
  expect(await costs()).toEqual(expected);
  // 列表里按段写，合成一段的写整段的；拆开之后，一起花的只算在前面那个，加起来总是一样多。
  const listed = async () =>
    (await me.readEpisode(first.episode.id)).scenes
      .flatMap((scene) => scene.shots)
      .filter(({ id }) => shots.some((shot) => shot.id === id))
      .map(({ segmentSpending }) => segmentSpending.simulated.settledCents);
  expect(await listed()).toEqual([401, 401]);
  await regroup(shots, [1, 1]);
  expect(await costs()).toEqual(expected);
  expect(await listed()).toEqual([400, 1]);
});

test('从一段里删掉一个镜头：剩下的换回以前自己的那一段；全删掉之后，场也能删', async () => {
  const { shots, scene } = await newShots([4, 4]);
  const [first, second] = shots as [Shot, Shot];
  const [made] = (await generate(first)).candidates;
  await regroup(shots, [2]);
  await generate(first);
  await me.send('DELETE', `/api/shots/${second.id}`);
  expect(await me.shotJobs(first.id)).toMatchObject({
    candidates: [{ jobId: made?.jobId, expired: false }],
    retired: [
      {
        shots: [
          { number: 1, deleted: false },
          { number: 2, deleted: true },
        ],
      },
    ],
  });
  await me.send('DELETE', `/api/shots/${first.id}`);
  expect((await me.send('DELETE', `/api/scenes/${scene.id}`)).statusCode).toBe(204);
  const left = await studio.db
    .selectFrom('segments')
    .select('id')
    .where('scene_id', '=', scene.id)
    .execute();
  expect(left).toEqual([]);
});

test('随便合、随便拆很多次：每个镜头总在一段里，候选一个不少，分回原样时都能选', async () => {
  const { shots } = await newShots([2, 3, 2, 3, 2]);
  const jobIds = new Set<string>();
  /** 每种分法下，第一次做出的候选。 */
  const seen = new Map<string, string>();
  let seed = 7;
  const random = (max: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed % max;
  };
  for (let round = 0; round < 25; round += 1) {
    const sizes: number[] = [];
    let left = shots.length;
    while (left > 0) {
      const size = 1 + random(left);
      sizes.push(size);
      left -= size;
    }
    await regroup(shots, sizes);
    const parts = await now(shots);
    let from = 0;
    for (const size of sizes) {
      const own = parts.slice(from, from + size);
      from += size;
      const key = own.map(({ number }) => number).join();
      expect(own.map(({ segment }) => segment.shots.map((one) => one.number).join())).toEqual(
        own.map(() => key),
      );
      const [shot] = own as [Shot];
      const { candidates, retired } = await me.shotJobs(shot.id);
      const known = seen.get(key);
      if (known) expect(candidates).toMatchObject([{ jobId: known, expired: false }]);
      for (const { jobId } of [...candidates, ...retired]) expect(jobIds).toContain(jobId);
      const total = own.reduce((sum, one) => sum + one.durationMs, 0);
      if (known || total < 4000) continue;
      const [made] = (await generate(shot)).candidates;
      seen.set(key, made?.jobId ?? '');
      jobIds.add(made?.jobId ?? '');
    }
  }
  const all = await Promise.all(shots.map(({ id }) => me.shotJobs(id)));
  const kept = all.flatMap(({ candidates, retired }) =>
    [...candidates, ...retired].map(({ jobId }) => jobId),
  );
  expect(new Set(kept)).toEqual(jobIds);
  expect(jobIds.size).toBeGreaterThan(5);
});

test('原来用自己部署的，分法变了之后变成官方付费：合起来和拆开都写明会真的花钱', async () => {
  const { shots, work } = await newShots([5, 5]);
  const [first, second] = shots as [Shot, Shot];
  const { db } = studio;
  const setDefault = (video_model: string) =>
    db.updateTable('works').set({ video_model }).where('id', '=', work.id).execute();
  const setOwn = ({ segment }: Shot, video_model: string | null) =>
    db.updateTable('segments').set({ video_model }).where('id', '=', segment.id).execute();

  await setDefault('magi-2');
  await setOwn(second, 'self-hosted-magi-2');
  const merging = await preview(shots, [2]);
  expect(merging).toMatchObject({
    before: [{ free: false }, { free: true, cents: 0 }],
    after: [{ free: false, simulated: false }],
  });
  expect(merging.turnsReal).toEqual([
    '镜头 2 现在用自己部署的，不另外计费。改了之后用 MAGI-2，生成视频会真的花钱',
  ]);

  // 模拟的和自己部署的都有，各写一句。
  await setOwn(first, 'simulated:magi-2');
  expect((await preview(shots, [2])).turnsReal).toEqual([
    expect.stringContaining('镜头 1 现在用模拟的，不花钱'),
    expect.stringContaining('镜头 2 现在用自己部署的，不另外计费'),
  ]);

  // 合起来都用自己部署的，拆开之后换回以前选的官方。
  await setDefault('self-hosted-magi-2');
  await setOwn(first, 'magi-2');
  await setOwn(second, null);
  const free = await preview(shots, [2]);
  expect(free).toMatchObject({ after: [{ free: true }], turnsReal: [] });
  expect(free.costs.join()).toContain('要整段一起重做');
  expect(free.costs.join()).not.toMatch(/每个候选|0\.00 元/);
  await regroup(shots, [2]);
  expect((await preview(shots, [1, 1])).turnsReal).toEqual([
    '镜头 1 现在用自己部署的，不另外计费。改了之后用 MAGI-2，生成视频会真的花钱',
  ]);
});

test('台词在同一段的另一个镜头里：正在配音时，两个镜头都算正在做', async () => {
  const { shots, episode } = await newShots([5, 5], ['你来了。']);
  await regroup(shots, [2]);
  const read = async () => {
    const response = await me.send('GET', `/api/episodes/${episode.id}/progress`);
    return response.json<EpisodeProgress>().shots.map(({ stage, active }) => [stage, active]);
  };
  expect(await read()).toEqual([
    ['no_speech', null],
    ['no_speech', null],
  ]);
  await me.speak(shots[0]?.id ?? '');
  expect(await read()).toEqual([
    ['no_speech', 'busy'],
    ['no_speech', 'busy'],
  ]);
  await completeJobs(studio);
  expect(await read()).toEqual([
    ['not_generated', null],
    ['not_generated', null],
  ]);
});

test.each([
  ['magi-2', false, '付费'],
  ['self-hosted-magi-2', false, '生成好'],
  ['magi-2', true, '生成好'],
])(
  '视频还没有下载好时不能动，花过钱的才写已经付费：%s，模拟 %s',
  async (model, simulated, what) => {
    const { shots } = await newShots([5, 5]);
    const { id } = await me.submitVideo(shots[0] as Shot);
    await me.post(`/api/jobs/${id}/cancel`);
    // 任务用的模型不能改，所以照着它另记一条。
    const changes = {
      ...{ id: crypto.randomUUID(), request_id: crypto.randomUUID(), model, simulated },
      ...{ status: 'download_failed', cost_state: 'settled', provider_job_id: 'made' },
    };
    await studio.pool.query(
      `insert into jobs select (jsonb_populate_record(jobs, $2::jsonb)).* from jobs where id = $1`,
      [id, JSON.stringify(changes)],
    );
    expect((await preview(shots, [2])).problems).toEqual([
      { text: `镜头 1 有已经${what}、还没有下载好的视频，先到生成记录里处理好`, place: 'records' },
    ]);
  },
);
