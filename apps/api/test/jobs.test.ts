import { setTimeout as sleep } from 'node:timers/promises';
import type { Job, Shot } from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { change, completeJobs, settingsClient } from './support.ts';

/** 只测提交、预算和取消，不启动后台进程，所以任务都停在排队中。 */
let studio: Studio;
let me: ReturnType<typeof settingsClient>;

beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterAll(() => studio.stop());

const simulatedOf = async (shot: Shot) => (await me.shotJobs(shot.id)).budget.spending.simulated;

test('没有预算上限的作品，模拟的配音和视频照样能提交', async () => {
  const silent = await me.newReadyShot({ budgetCents: null });
  const speaking = await me.newReadyShot({ budgetCents: null, texts: ['好。'] });
  for (const response of [
    await me.trySubmitVideo(silent.shot),
    await me.trySpeak(speaking.shot.id),
  ]) {
    expect([response.statusCode, response.body]).toEqual([201, expect.anything()]);
  }
  expect((await me.shotJobs(silent.shot.id)).jobs).toHaveLength(1);
});

test('刚好用完预算可以，多一分就不行', async () => {
  const exact = await me.newReadyShot({ budgetCents: 250 });
  await me.submitVideo(exact.shot);
  const over = await me.newReadyShot({ budgetCents: 249 });
  const response = await me.trySubmitVideo(over.shot);
  expect([response.statusCode, response.json().error]).toEqual([409, 'over_budget']);
  expect(response.json().message).toContain('这次要 2.50 元');
  expect(await simulatedOf(over.shot)).toEqual({ reservedCents: 0, settledCents: 0 });
});

test('同时提交很多个，合起来也不超过预算', async () => {
  const { shot } = await me.newReadyShot({ budgetCents: 1000 });
  const responses = await Promise.all(Array.from({ length: 12 }, () => me.trySubmitVideo(shot)));
  expect(responses.filter((response) => response.statusCode === 201)).toHaveLength(4);
  expect(responses.filter((response) => response.json().error === 'over_budget')).toHaveLength(8);
  expect(await simulatedOf(shot)).toEqual({ reservedCents: 1000, settledCents: 0 });
});

test('一次提交几句配音，预算不够时一句都不提交', async () => {
  const { shot } = await me.newReadyShot({ budgetCents: 2, texts: ['一。', '二。', '三。'] });
  const response = await me.trySpeak(shot.id);
  expect(response.json().error).toBe('over_budget');
  expect((await me.shotJobs(shot.id)).jobs).toEqual([]);
});

test('模拟和真实的花费分开：真实花费用完预算，不影响模拟；反过来也一样', async () => {
  const { shot, work } = await me.newReadyShot({ budgetCents: 250 });
  const job = await me.submitVideo(shot);
  // 现在还没有真实的模型，直接写一条真实的任务。
  const row = await studio.db
    .selectFrom('jobs')
    .selectAll()
    .where('id', '=', job.id)
    .executeTakeFirstOrThrow();
  await studio.db
    .insertInto('jobs')
    .values({
      request_id: crypto.randomUUID(),
      request_item: '',
      work_id: work.id,
      kind: 'video',
      model: row.model,
      model_label: 'MiniMax H3',
      simulated: false,
      video_mode: 'realtime',
      segment_id: row.segment_id,
      shot_id: row.shot_id,
      shot_number: 1,
      input: JSON.stringify(row.input),
      estimated_cents: 200,
      cost_cents: 200,
      cost_state: 'settled',
      status: 'failed',
      created_by: row.created_by,
    })
    .execute();
  const { budget, spending } = await me.shotJobs(shot.id);
  const expected = {
    simulated: { reservedCents: 250, settledCents: 0 },
    real: { reservedCents: 0, settledCents: 200 },
  };
  expect(budget).toEqual({ limitCents: 250, spending: expected });
  expect(spending).toEqual(expected);

  // 模拟的取消后，虽然真实的已经花了 200，模拟的仍然有完整的 250 可用。
  await me.post(`/api/jobs/${job.id}/cancel`);
  await me.submitVideo(shot);
});

test('同一个请求重复提交只有一个任务，预算只占一次，即使内容已经又改过', async () => {
  const { shot } = await me.newReadyShot();
  const { quote } = await me.preview(shot);
  const body = { requestId: crypto.randomUUID(), fingerprint: quote?.fingerprint };
  const url = `/api/segments/${shot.segment.id}/videos`;
  const together = await Promise.all([1, 2, 3].map(() => me.send('POST', url, { body })));
  await me.saveShot(shot, { action: '转身' });
  const later = await me.send('POST', url, { body });
  const ids = [...together, later].map((response) => response.json<Job>().id);
  expect(new Set(ids).size).toBe(1);
  expect(await simulatedOf(shot)).toEqual({ reservedCents: 250, settledCents: 0 });
});

test('配音也一样；同一句台词同时从两处提交，只有一处成功', async () => {
  const { shot } = await me.newReadyShot({ texts: ['一。', '二。'] });
  const responses = await Promise.all([me.trySpeak(shot.id), me.trySpeak(shot.id)]);
  expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409]);
  expect(responses.find((response) => response.statusCode === 409)?.json().error).toBe('not_ready');
  expect((await me.shotJobs(shot.id)).jobs).toHaveLength(2);
});

test('看过报价之后内容变了就不提交，要看过新的报价', async () => {
  const { shot, work } = await me.newReadyShot({ texts: ['好。'] });
  const seen = await me.shotJobs(shot.id);
  const [line] = shot.lines;
  const changed = await me.saveShot(shot, { lines: [{ ...line, text: '行。' }] });
  const stale = await me.send('POST', `/api/shots/${shot.id}/speech`, {
    body: {
      requestId: crypto.randomUUID(),
      lines: seen.lines.map(({ lineId, fingerprint }) => ({ lineId, fingerprint })),
    },
  });
  expect([stale.statusCode, stale.json().error]).toEqual([409, 'quote_changed']);

  const silent = await me.saveShot(changed, { lines: [] });
  const { quote } = await me.preview(silent);
  // 不只是镜头，作品的画风变了也算。
  const { version } = (await me.send('GET', `/api/works/${work.id}`)).json();
  await me.send('PATCH', `/api/works/${work.id}`, {
    body: change(version, { styleDescription: '二维水墨' }),
  });
  const video = await me.send('POST', `/api/segments/${shot.segment.id}/videos`, {
    body: { requestId: crypto.randomUUID(), fingerprint: quote?.fingerprint },
  });
  expect([video.statusCode, video.json().error]).toEqual([409, 'quote_changed']);
  expect((await me.shotJobs(shot.id)).jobs).toEqual([]);
});

test('看过报价之后只改了别名：提示词没变就照常提交，变了就要重新看', async () => {
  const { shot, character } = await me.newReadyShot();
  const submitWith = (fingerprint: string | undefined) =>
    me.send('POST', `/api/segments/${shot.segment.id}/videos`, {
      body: { requestId: crypto.randomUUID(), fingerprint },
    });
  const alias = (version: number, aliases: string[]) =>
    me.send('PATCH', `/api/characters/${character.id}`, { body: change(version, { aliases }) });
  const { quote } = await me.preview(shot);
  expect((await alias(2, ['小栀'])).statusCode).toBe(200);
  expect((await submitWith(quote?.fingerprint)).statusCode).toBe(201);

  await me.saveShot(shot, { action: '栀子抬头' });
  const before = await me.preview(shot);
  await alias(3, ['小栀', '栀子']);
  const after = await me.preview(shot);
  expect(after.request?.prompt).not.toBe(before.request?.prompt);
  expect((await submitWith(before.quote?.fingerprint)).json().error).toBe('quote_changed');
  expect((await submitWith(after.quote?.fingerprint)).statusCode).toBe(201);
});

test('别的页面刚配好音，没刷新的页面不会再花一次钱', async () => {
  const { shot } = await me.newReadyShot({ texts: ['好。'] });
  const { lines } = await me.shotJobs(shot.id);
  await me.speak(shot.id);
  await completeJobs(studio);
  const stale = await me.send('POST', `/api/shots/${shot.id}/speech`, {
    body: {
      requestId: crypto.randomUUID(),
      lines: lines.map(({ lineId, fingerprint }) => ({ lineId, fingerprint })),
    },
  });
  expect([stale.statusCode, stale.json().error]).toEqual([409, 'quote_changed']);
  // 看到已经有配音、仍然要重做的，照常可以。
  await me.speak(shot.id);
});

test('不能生成时不提交，并说明缺什么', async () => {
  const { shot, character } = await me.newReadyShot({ texts: ['好。'] });
  const video = await me.trySubmitVideo(shot);
  expect(video.json()).toMatchObject({
    error: 'not_ready',
    message: '现在不能生成：镜头 1 有 1 句台词还没有配音',
  });
  await me.send('PATCH', `/api/characters/${character.id}`, { body: change(2, { voiceId: null }) });
  const speech = await me.trySpeak(shot.id);
  expect(speech.json()).toMatchObject({ error: 'not_ready', message: '阿栀还没有选音色' });
});

test('提交、取消和结算都不改作品的版本，正在编辑作品不会冲突', async () => {
  const { shot, work } = await me.newReadyShot();
  const read = async () => (await me.send('GET', `/api/works/${work.id}`)).json();
  const before = await read();
  const job = await me.submitVideo(shot);
  await me.post(`/api/jobs/${job.id}/cancel`);
  expect(await read()).toEqual(before);
});

test('排队中的可以取消并释放预算；重复取消没有影响；最终状态不能取消', async () => {
  const { shot } = await me.newReadyShot({ budgetCents: 250 });
  const job = await me.submitVideo(shot);
  for (let count = 0; count < 2; count += 1) {
    const cancelled = await me.post<Job>(`/api/jobs/${job.id}/cancel`);
    expect(cancelled).toMatchObject({ status: 'cancelled', costCents: 0, costState: 'released' });
    expect(cancelled.events.at(-1)?.by).toBe('owner');
    expect(cancelled.events).toHaveLength(2);
  }
  // 预算真的回来了。
  const again = await me.submitVideo(shot);
  for (const action of ['retry-download', 'resolve']) {
    const response = await me.send('POST', `/api/jobs/${again.id}/${action}`, {
      body: { action: 'not_submitted' },
    });
    expect([action, response.statusCode, response.json().error]).toEqual([
      action,
      409,
      'job_moved_on',
    ]);
  }
});

test('任务的内容、记录和用过的文件不能改，任务也不能删除', async () => {
  const { shot } = await me.newReadyShot();
  const { id } = await me.submitVideo(shot);
  const { db } = studio;
  for (const attempt of [
    () => db.deleteFrom('jobs').where('id', '=', id).execute(),
    () => studio.pool.query(`update jobs set input = '{}' where id = $1`, [id]),
    () => studio.pool.query('update jobs set estimated_cents = 0 where id = $1', [id]),
    () => studio.pool.query(`update job_events set message = '' where job_id = $1`, [id]),
    () => db.deleteFrom('job_events').where('job_id', '=', id).execute(),
  ]) {
    await expect(attempt()).rejects.toMatchObject({ code: '23001' });
  }
  // 费用和状态对不上的，数据库也不接受。
  await expect(
    studio.pool.query(`update jobs set status = 'succeeded' where id = $1`, [id]),
  ).rejects.toMatchObject({ code: '23514' });
});

test('每个镜头看到自己的花费，作品看到全部；镜头列表里也有', async () => {
  const { shot, scene, episode, work } = await me.newReadyShot();
  const other = await me.saveShot(await me.newShot(scene.id), { action: '起风', durationMs: 4000 });
  await me.submitVideo(shot);
  await me.submitVideo(shot);
  await me.submitVideo(other);
  const shots = (await me.readEpisode(episode.id)).scenes[0]?.shots;
  expect(shots?.map((one) => one.spending.simulated.reservedCents)).toEqual([500, 200]);
  expect((await me.shotJobs(other.id)).jobs).toHaveLength(1);
  const all = (await me.send('GET', `/api/works/${work.id}/jobs`)).json();
  expect(all.budget.spending.simulated.reservedCents).toBe(700);
  expect(all.jobs).toHaveLength(3);
});

test('不能替别的镜头的台词提交配音', async () => {
  const mine = await me.newReadyShot({ texts: ['好。'] });
  const theirs = await me.newReadyShot({ texts: ['好。'] });
  const { lines } = await me.shotJobs(theirs.shot.id);
  const response = await me.send('POST', `/api/shots/${mine.shot.id}/speech`, {
    body: {
      requestId: crypto.randomUUID(),
      lines: lines.map(({ lineId, fingerprint }) => ({ lineId, fingerprint })),
    },
  });
  expect(response.statusCode).toBe(409);
  expect((await me.shotJobs(theirs.shot.id)).jobs).toEqual([]);
});

test('正好在改的时候提交：等改完再看，内容变了就不提交', async () => {
  const { shot, scene } = await me.newReadyShot({ budgetCents: 10_000, texts: ['好。'] });
  await me.speak(shot.id);
  await completeJobs(studio);
  const spent = async () => (await me.shotJobs(shot.id)).jobs.length;
  const before = await spent();
  let quoted = await me.preview(shot);
  const submitVideo = () =>
    me.send('POST', `/api/segments/${shot.segment.id}/videos`, {
      body: {
        requestId: crypto.randomUUID(),
        fingerprint: quoted.quote?.fingerprint,
        scenario: 'success',
      },
    });
  const refused = [409, 'quote_changed'];
  const [saved, late] = await slowly(studio.pool, 'update of action on shots', () =>
    overlap(() => me.trySaveShot(shot, { action: '低头' }), submitVideo),
  );
  expect([saved.statusCode, late.statusCode, late.json().error]).toEqual([200, ...refused]);

  // 改了这一场的时间，提示词也变。
  quoted = await me.preview(shot);
  const [moved, lateAgain] = await slowly(studio.pool, 'update of time on scenes', () =>
    overlap(
      () =>
        me.send('PATCH', `/api/scenes/${scene.id}`, {
          body: change(scene.version, { time: '清晨' }),
        }),
      submitVideo,
    ),
  );
  expect([moved.statusCode, lateAgain.json().error]).toEqual([200, 'quote_changed']);

  // 配音也一样，看的是台词。
  const [reworded, unspoken] = await slowly(studio.pool, 'update of version on shots', () =>
    overlap(
      async () => {
        const now = await me.readShot(shot.id);
        const lines = now.lines.map((line) => ({ ...line, text: '不好。' }));
        return me.trySaveShot(now, { lines });
      },
      () => me.trySpeak(shot.id),
    ),
  );
  expect([reworded.statusCode, unspoken.json().error]).toEqual([200, 'quote_changed']);
  expect(await spent()).toBe(before);

  // 反过来，先在提交的，保存等它提交完，两边都成。
  await me.speak(shot.id);
  await completeJobs(studio);
  const now = await me.readShot(shot.id);
  const [submitted, after] = await slowly(studio.pool, 'insert on jobs', () =>
    overlap(
      () => me.trySubmitVideo(now),
      () => me.trySaveShot(now, { action: '抬头' }),
    ),
  );
  expect([submitted.statusCode, after.statusCode]).toEqual([201, 200]);
});

test('正好在换音色、重新定稿、换选用的配音时提交：等写完再看，不按旧的花钱', async () => {
  const story = await me.newReadyShot({ budgetCents: 10_000, texts: ['好。'] });
  const { shot, character } = story;
  const lineId = shot.lines[0]?.id;
  const voice = async (voiceId: string) => {
    const { characters } = await me.overview(story.work.id);
    const version = characters.find(({ id }) => id === character.id)?.version ?? 0;
    return me.send('PATCH', `/api/characters/${character.id}`, {
      body: change(version, { voiceId }),
    });
  };
  const jobs = async () => (await me.shotJobs(shot.id)).jobs.length;
  // 换音色和配音：提交的人看到的是旧音色的报价。
  const { lines } = await me.shotJobs(shot.id);
  const speak = () =>
    me.send('POST', `/api/shots/${shot.id}/speech`, {
      body: {
        requestId: crypto.randomUUID(),
        lines: lines.map((line) => ({ lineId: line.lineId, fingerprint: line.fingerprint })),
        scenario: 'success',
      },
    });
  const [voiced, late] = await slowly(studio.pool, 'update of voice_id on characters', () =>
    overlap(() => voice('simulated:young-man-cool'), speak),
  );
  expect([voiced.statusCode, late.json().error]).toEqual([200, 'quote_changed']);
  expect(await jobs()).toBe(0);

  // 做好两次配音，下面换选用的那一次。
  for (const _ of [1, 2]) {
    await me.speak(shot.id);
    await completeJobs(studio);
  }
  const [newer, older] = (await me.shotJobs(shot.id)).lines[0]?.takes ?? [];
  const select = (jobId: string | undefined, replaces: string | null) =>
    me.send('POST', `/api/lines/${lineId}/selection`, { body: { jobId, replaces } });
  expect((await select(newer?.jobId, null)).statusCode).toBe(204);
  const before = await jobs();

  /** 看过报价之后，一边慢慢地写 when，一边提交视频。 */
  const race = async (
    when: string,
    write: () => Promise<{ statusCode: number }>,
  ): Promise<unknown[]> => {
    const { quote } = await me.preview(shot);
    expect(quote).not.toBeNull();
    const [written, submitted] = await slowly(studio.pool, when, () =>
      overlap(write, () =>
        me.send('POST', `/api/segments/${shot.segment.id}/videos`, {
          body: {
            requestId: crypto.randomUUID(),
            fingerprint: quote?.fingerprint,
            scenario: 'success',
          },
        }),
      ),
    );
    return [written.statusCode, submitted.statusCode, submitted.json().error];
  };
  expect(
    await race('insert on selections', () => select(older?.jobId, newer?.jobId ?? null)),
  ).toEqual([204, 409, 'quote_changed']);
  for (const reference of [story.look, story.location]) {
    const url = `/api/${reference.kind === 'look' ? 'looks' : 'locations'}/${reference.id}`;
    const response = await me.send('PATCH', url, {
      body: change(reference.version, { description: '换了一种样子' }),
    });
    expect(response.statusCode).toBe(200);
    expect(
      await race('insert on approved_references', () => me.tryApprove(response.json())),
    ).toEqual([200, 409, 'quote_changed']);
  }
  expect(await jobs()).toBe(before);

  // 反过来，先在提交的，换音色和定稿等它提交完，都成。
  const { version, id } = story.look;
  const changed = await me.send('PATCH', `/api/looks/${id}`, {
    body: change(version + 1, { description: '又换了一种样子' }),
  });
  const [submitted, [approved, again]] = await slowly(studio.pool, 'insert on jobs', () =>
    overlap(
      () => me.trySubmitVideo(shot),
      () => Promise.all([me.tryApprove(changed.json()), voice('simulated:young-woman-calm')]),
    ),
  );
  expect([submitted.statusCode, approved.statusCode, again.statusCode]).toEqual([201, 200, 200]);
});

test('提交、定稿、改角色、存镜头、一批一起来：不会互相等死', async () => {
  const { shot, work, character, look, location, scene } = await me.newReadyShot({
    texts: ['好。'],
  });
  const other = await me.approve(await me.readyLook((await me.newCharacter(work.id, '陆沉')).id));
  const second = await me.saveShot(await me.newShot(scene.id), {
    action: '低头',
    cast: [{ characterId: other.character?.id, lookId: other.id }],
  });
  await studio.pool.query(`create function test_linger() returns trigger language plpgsql as
    $$ begin perform pg_sleep(0.02); return new; end $$`);
  const slow = ['shots', 'characters', 'looks', 'locations', 'jobs', 'approved_references'];
  for (const table of slow) {
    await studio.pool.query(`create trigger test_linger before insert or update on ${table}
      for each row execute function test_linger()`);
  }
  const url = { character: 'characters', look: 'looks', location: 'locations' };
  const edit = async (kind: keyof typeof url, id: string, changes: object) => {
    const { version } = (await me.send('GET', `/api/${url[kind]}/${id}`)).json();
    return me.send('PATCH', `/api/${url[kind]}/${id}`, { body: change(version, changes) });
  };
  const approve = async (kind: 'look' | 'location', id: string, round: number) => {
    const response = await edit(kind, id, { description: `第 ${round} 种` });
    return response.statusCode === 200 ? me.tryApprove(response.json()) : response;
  };
  const statuses: number[] = [];
  let submitted = 0;
  for (let round = 0; round < 8; round += 1) {
    const videos = [shot, second].map((one) => () => me.trySubmitVideo(one));
    const batch = async () => {
      const options = { scope: { kind: 'scene', id: scene.id }, remakeExpired: true };
      const quote = (await me.send('POST', '/api/batches/quote', { body: options })).json();
      const body = { ...options, requestId: crypto.randomUUID(), fingerprint: quote.fingerprint };
      return quote.fingerprint ? me.send('POST', '/api/batches', { body }) : null;
    };
    const acts = [
      ...videos,
      batch,
      () => me.trySpeak(shot.id),
      () => approve('look', look.id, round),
      () => approve('look', other.id, round),
      () => approve('location', location.id, round),
      () => edit('character', character.id, { appearance: `第 ${round} 种` }),
      () => edit('character', other.character?.id ?? '', { aliases: [`别名${round}`] }),
      async () => me.trySaveShot(await me.readShot(second.id), { action: `动作 ${round}` }),
    ];
    const responses = await Promise.all(
      acts.map(async (act, index) => {
        await sleep(((index * 37 + round * 53) % 10) * 8);
        return act();
      }),
    );
    for (const response of responses) if (response) statuses.push(response.statusCode);
    submitted += responses.slice(0, 4).filter((one) => one?.statusCode === 201).length;
    await completeJobs(studio);
  }
  expect(statuses.filter((status) => status >= 500)).toEqual([]);
  expect(submitted).toBeGreaterThan(0);
}, 60_000);
