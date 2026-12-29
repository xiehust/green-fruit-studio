import type { EpisodeProgress, Shot } from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { ORIGIN, type Studio, startStudio } from '../../../test/support/studio.ts';
import { completeJobs, settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;

beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterAll(() => studio.stop());

/** 一场里的几个镜头，各自生成好几个候选。写成数组的合成一段。 */
async function newShots(plan: readonly (number | number[])[]) {
  const story = await me.newReadyShot();
  const { character, look, scene, episode } = story;
  const shots: Shot[] = [];
  for (const [index] of plan.flat().entries()) {
    const seen = index === 0 ? story.shot : await me.newShot(scene.id);
    shots.push(
      await me.saveShot(seen, {
        cast: [{ characterId: character.id, lookId: look.id }],
        action: `第 ${index + 1} 个动作`,
        durationMs: 5000,
        lines: [],
      }),
    );
  }
  let at = 0;
  for (const part of plan) {
    const own = shots.slice(at, at + [part].flat().length);
    at += own.length;
    if (own.length > 1) await regroup(own, [own.map(({ id }) => id)]);
    for (let count = [part].flat()[0] ?? 0; count > 0; count -= 1) await generate(own[0]);
  }
  return { ...story, episode, shots: await Promise.all(shots.map(({ id }) => me.readShot(id))) };
}
const regroup = async (shots: readonly Shot[], groups: string[][]) => {
  const now = await Promise.all(shots.map(({ id }) => me.readShot(id)));
  const segments = [...new Set(now.map(({ segment }) => segment.id))];
  await me.post('/api/segments/regroup', { segments, groups });
};
async function generate(shot: Shot | undefined): Promise<string> {
  const { id } = await me.submitVideo(await me.readShot(shot?.id ?? ''));
  await completeJobs(studio);
  return id;
}
const progressOf = async (episodeId: string) =>
  (await me.send('GET', `/api/episodes/${episodeId}/progress`)).json<EpisodeProgress>().shots;
/** 页面上看到的：只有一个候选、可以一起选用的各段。 */
async function seen(episodeId: string, shots: readonly Shot[]) {
  const progress = await progressOf(episodeId);
  const jobOf = new Map(
    shots.flatMap(({ id, segment }) => {
      const jobId = progress.find(({ shotId }) => shotId === id)?.onlyCandidate;
      return jobId ? [[segment.id, jobId] as const] : [];
    }),
  );
  return [...jobOf].map(([segmentId, jobId]) => ({ segmentId, jobId }));
}
const selectOnly = (episodeId: string, choices: { segmentId: string; jobId: string }[]) =>
  me.send('POST', `/api/episodes/${episodeId}/selections`, { body: { choices } });
const select = (shot: Shot | undefined, jobId: string | null, replaces: string | null = null) =>
  me.send('POST', `/api/segments/${shot?.segment.id}/selection`, { body: { jobId, replaces } });
/** 每个镜头用的是哪个候选。 */
const chosen = async (shots: readonly Shot[]) =>
  Promise.all(shots.map(async ({ id }) => (await me.shotJobs(id)).selection?.jobId ?? null));
const countRows = async (shots: readonly Shot[]) =>
  (
    await studio.db
      .selectFrom('selections')
      .select('id')
      .where(
        'segment_id',
        'in',
        shots.map(({ segment }) => segment.id),
      )
      .execute()
  ).length;

test('只算没有选用过、只有一个、没有过期的；一起选用，合成一段的都用它，别的不动', async () => {
  const { episode, shots } = await newShots([1, [1, 0], 2, 1, 1, 1, 0]);
  const [, , , , expired, selected, withdrawn] = shots;
  await me.saveShot(await me.readShot(expired?.id ?? ''), { action: '转身走开' });
  const [own] = (await me.shotJobs(selected?.id ?? '')).candidates;
  await select(selected, own?.jobId ?? null);
  // 选用过又取消的，是人看过之后不要的，不能替他选回来。
  const [refused] = (await me.shotJobs(withdrawn?.id ?? '')).candidates;
  await select(withdrawn, refused?.jobId ?? null);
  await select(withdrawn, null, refused?.jobId);

  const choices = await seen(episode.id, shots);
  const [first, joined] = choices.map(({ jobId }) => jobId);
  expect(choices.map(({ segmentId }) => segmentId)).toEqual([
    shots[0]?.segment.id,
    shots[1]?.segment.id,
  ]);
  const before = await countRows(shots);
  const response = await selectOnly(episode.id, choices);
  expect([response.statusCode, response.body]).toEqual([204, '']);
  expect(await chosen(shots)).toEqual([first, joined, joined, null, null, own?.jobId, null, null]);
  expect(await seen(episode.id, shots)).toEqual([]);
  // 没收到回答，原样再发一次：不多记，也不算失败。
  expect((await selectOnly(episode.id, choices)).statusCode).toBe(204);
  expect(await countRows(shots)).toBe(before + 2);
  expect((await me.shotJobs(shots[0]?.id ?? '')).selection).toMatchObject({ by: 'owner' });
});

test.each<[string, (story: Awaited<ReturnType<typeof newShots>>) => Promise<unknown>, string]>([
  ['又做好了一个', ({ shots }) => generate(shots[1]), '镜头 2 现在有 2 个候选'],
  [
    '内容改过',
    async ({ shots }) => me.saveShot(await me.readShot(shots[1]?.id ?? ''), { action: '转身' }),
    '镜头 2 的候选可能过期了（动作改了）',
  ],
  [
    '选用过又取消',
    async ({ shots }) => {
      const [only] = (await me.shotJobs(shots[1]?.id ?? '')).candidates;
      await select(shots[1], only?.jobId ?? null);
      await select(shots[1], null, only?.jobId);
    },
    '镜头 2 刚取消过选用',
  ],
  [
    '选用了后来的一个',
    async ({ shots }) => select(shots[1], await generate(shots[1])),
    '镜头 2 在别处选用了另一个候选',
  ],
  [
    '合成了一段',
    ({ shots: [, a, b] }) => regroup([a, b] as Shot[], [[a?.id ?? '', b?.id ?? '']]),
    '有镜头刚合成一段、拆开或者删掉了',
  ],
])('看过之后%s：一个都不选用，写明是哪个镜头', async (_, happen, reason) => {
  const story = await newShots([1, 1, 1]);
  const { episode, shots } = story;
  const choices = await seen(episode.id, shots);
  expect(choices).toHaveLength(3);
  await happen(story);
  const before = await chosen(shots);
  const response = await selectOnly(episode.id, choices);
  expect(response.statusCode).toBe(409);
  expect(response.json().message).toContain(reason);
  expect(response.json().message).toContain('一个都没有选用');
  expect(await chosen(shots)).toEqual(before);
});

test('只认这一集的段和它自己的候选；没有登录不行；同一段不能写两次', async () => {
  const [mine, other] = [await newShots([1, 1]), await newShots([1])];
  const [first, second] = await seen(mine.episode.id, mine.shots);
  const [foreign] = await seen(other.episode.id, other.shots);
  if (!first || !second || !foreign) throw new Error('没有候选');
  const tries = [
    [first, foreign],
    [first, { segmentId: crypto.randomUUID(), jobId: first.jobId }],
    [first, { segmentId: second.segmentId, jobId: first.jobId }],
    [first, { segmentId: second.segmentId, jobId: foreign.jobId }],
  ];
  for (const choices of tries) {
    expect((await selectOnly(mine.episode.id, choices)).statusCode).toBe(409);
  }
  expect((await selectOnly(crypto.randomUUID(), [first])).statusCode).toBe(404);
  expect((await selectOnly(mine.episode.id, [first, first])).statusCode).toBe(400);
  expect((await selectOnly(mine.episode.id, [])).statusCode).toBe(400);
  const anonymous = await studio.app.inject({
    method: 'POST',
    headers: { origin: ORIGIN },
    url: `/api/episodes/${mine.episode.id}/selections`,
    payload: { choices: [first] },
  });
  expect(anonymous.statusCode).toBe(401);
  expect(await chosen([...mine.shots, ...other.shots])).toEqual([null, null, null]);
});

test('两个窗口同时点，或者同时在合成一段：不会多记，也不会选到不再用的段上', async () => {
  const { episode, shots } = await newShots([1, 1, 1]);
  const choices = await seen(episode.id, shots);
  const both = await Promise.all([1, 2].map(() => selectOnly(episode.id, choices)));
  expect(both.map(({ statusCode }) => statusCode)).toEqual([204, 204]);
  expect(await countRows(shots)).toBe(3);

  const again = await newShots([1, 1, 1]);
  const [, a, b] = again.shots;
  const wanted = await seen(again.episode.id, again.shots);
  const [answer] = await Promise.all([
    selectOnly(again.episode.id, wanted),
    regroup([a, b] as Shot[], [[a?.id ?? '', b?.id ?? '']]),
  ]);
  // 先到的先做：要么三个都选用了再合成，要么合成之后一个都不选用。
  expect(await countRows(again.shots)).toBe(answer.statusCode === 204 ? 3 : 0);
});

test('没收到回答、其实已经选用了，别处又取消了一个：说别的已经选用，不说一个都没有', async () => {
  const { episode, shots } = await newShots([1, 1, 1]);
  const choices = await seen(episode.id, shots);
  expect((await selectOnly(episode.id, choices)).statusCode).toBe(204);
  await select(shots[1], null, choices[1]?.jobId);
  const response = await selectOnly(episode.id, choices);
  expect(response.statusCode).toBe(409);
  expect(response.json().message).toContain('镜头 2 刚取消过选用。别的 2 段已经选用了');
  expect(response.json().message).not.toContain('一个都没有');
  expect(await chosen(shots)).toEqual([choices[0]?.jobId, null, choices[2]?.jobId]);
});
