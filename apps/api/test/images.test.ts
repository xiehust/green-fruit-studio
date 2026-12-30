import { setTimeout as sleep } from 'node:timers/promises';
import { transitions } from '@green-fruit/jobs';
import { readImageAsset } from '@green-fruit/models';
import type { ImageGeneration, ModelSettings, Reference } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { chooseImages, imageClient, MANUAL } from '../../../test/support/image-settings.ts';
import { overlap, slowly } from '../../../test/support/overlap.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { chooseTextModel } from '../../../test/support/text-settings.ts';
import { cleanMedia } from '../src/clean-media.ts';
import { change, completeJobs, settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;
beforeEach(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(() => studio.stop());

async function newLook({ budgetCents = 10_000 as number | null } = {}) {
  const work = await me.newWork();
  if (budgetCents !== null) await me.setBudget(work.id, budgetCents);
  const character = await me.newCharacter(work.id);
  const look = await me.newLook(character.id);
  return { work, character, look, images: imageClient(me, look) };
}

/** 不启动后台进程，让排队中的图都出好。走真实的状态变化，图是真的底图。 */
async function finish() {
  const jobs = await studio.db
    .selectFrom('jobs')
    .select(['id', 'estimated_cents', 'image_target'])
    .where('status', '=', 'queued')
    .where('kind', '=', 'image')
    .execute();
  for (const { id, estimated_cents: cents, image_target: target } of jobs) {
    const isSheet = target === 'sheet';
    const bytes = await readImageAsset(isSheet ? 'sheets/woman-top-long.png' : 'styles/anime.jpg');
    const mediaId = crypto.randomUUID();
    await studio.media.write(mediaId, bytes);
    await transitions.startSubmitting(studio.db, id);
    await transitions.receiveResult(studio.db, id, bytes, cents);
    await transitions.saveResult(
      studio.db,
      { id, status: 'downloading', provider_job_id: null },
      {
        mediaId,
        byteSize: bytes.length,
        durationMs: null,
        ...(isSheet
          ? { contentType: 'image/png', width: 1800, height: 1200 }
          : { contentType: 'image/jpeg', width: 1024, height: 1024 }),
      },
    );
  }
}
const SLOTS = [{ purpose: 'front' }, { purpose: 'side' }, { purpose: 'face' }];
const idsOf = ({ images }: Reference) =>
  Object.fromEntries(images.map(({ purpose, id }) => [purpose, id]));

test('没有预算不能出图；一起提交的合起来不能超过预算；重复提交只算一次', async () => {
  const { work, images } = await newLook({ budgetCents: null });
  const refused = await images.tryGenerate();
  expect([refused.statusCode, refused.json().error]).toEqual([409, 'no_budget']);
  await me.setBudget(work.id, 150);
  const over = await images.tryGenerate({ count: 3 });
  expect([over.statusCode, over.json().error]).toEqual([409, 'over_budget']);
  expect((await images.read()).jobs).toEqual([]);

  const requestId = crypto.randomUUID();
  const { targets } = await images.read();
  const again = { requestId, count: 2, fingerprint: targets[0]?.fingerprint };
  expect((await images.tryGenerate(again)).statusCode).toBe(201);
  const repeated = await images.tryGenerate(again);
  expect(repeated.statusCode).toBe(200);
  expect(repeated.json<ImageGeneration>().jobs).toHaveLength(2);
});

test('看过报价之后，别处又出过图、换了模型，旧的报价不能再用', async () => {
  const { images } = await newLook();
  const old = (await images.read()).targets[0]?.fingerprint;
  await images.generate();
  const stale = await images.tryGenerate({ fingerprint: old });
  expect([stale.statusCode, stale.json().error]).toEqual([409, 'quote_changed']);
  const seen = (await images.read()).targets[0]?.fingerprint;
  await chooseImages(me);
  expect((await images.tryGenerate({ fingerprint: seen })).json().error).toBe('quote_changed');
});

test('报价之后，状态不明的有了结论，旧的报价也不能再用', async () => {
  const { images } = await newLook();
  await images.generate();
  const [job] = (await images.read()).jobs;
  await transitions.startSubmitting(studio.db, job?.id ?? '');
  await transitions.markUnknown(studio.db, job?.id ?? '', '断开');
  await images.generate();
  const old = (await images.read()).targets[0]?.fingerprint;
  await me.post(`/api/jobs/${job?.id}/resolve`, { action: 'charged' });
  expect((await images.tryGenerate({ fingerprint: old })).json().error).toBe('quote_changed');
});

test('真实的图不照着模拟的图画：全景跳过它，其他角度要先换掉', async () => {
  const work = await me.newWork();
  await me.setBudget(work.id, 10_000);
  const station = await me.newLocation(work.id, '旧站台');
  const one = imageClient(me, station);
  await one.generate({}, 'wide');
  await finish();
  await one.tryPlace((await one.read()).candidates[0]?.jobId, [{ purpose: 'wide' }]);
  const two = imageClient(me, await me.newLocation(work.id, '天台'));
  expect((await two.read()).targets[0]?.basis).toBe('照着“旧站台”的画风');
  await chooseImages(me);
  expect((await two.read()).targets[0]?.basis).toBe('照着自带的画风图');
  expect((await one.read()).targets[1]?.problem).toContain('是模拟的图');
});

test('同时提交两次，只有一次成功', async () => {
  const { images } = await newLook();
  const fingerprint = (await images.read()).targets[0]?.fingerprint;
  const both = await Promise.all([
    images.tryGenerate({ fingerprint }),
    images.tryGenerate({ fingerprint }),
  ]);
  expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([201, 409]);
  expect((await images.read()).jobs).toHaveLength(1);
});

test('正好在改描述的时候出图：等改完再看，内容变了就不提交', async () => {
  const { look, images } = await newLook();
  await chooseTextModel(me, { baseUrl: 'https://models.example.com/v1' });
  await chooseImages(me);
  const { targets, writer } = await images.read();
  const submissions = [
    () => images.tryGenerate({ fingerprint: targets[0]?.fingerprint }),
    () => images.tryWrite({ fingerprint: writer?.fingerprint }),
  ];
  for (const [index, submit] of submissions.entries()) {
    const { version } = (await me.send('GET', `/api/looks/${look.id}`)).json<Reference>();
    const [saved, late] = await slowly(studio.pool, 'update of description on looks', () =>
      overlap(
        () =>
          me.send('PATCH', `/api/looks/${look.id}`, {
            body: { version, saveId: crypto.randomUUID(), description: `灰色大衣 ${index}` },
          }),
        submit,
      ),
    );
    expect([saved.statusCode, late.statusCode]).toEqual([200, 409]);
    expect(late.json().error).toBe('quote_changed');
  }
  expect((await images.read()).jobs).toEqual([]);
});

test('出图和配音、视频、定稿、改描述、放进图位一起来：不会互相等死', async () => {
  const { shot, look, character, location } = await me.newReadyShot({
    budgetCents: 1_000_000,
    texts: ['好。'],
  });
  await studio.pool.query(`create function test_linger() returns trigger language plpgsql as
    $$ begin perform pg_sleep(0.03); return new; end $$`);
  const slow = ['characters', 'looks', 'locations', 'jobs', 'approved_references'];
  for (const table of [...slow, 'reference_images']) {
    await studio.pool.query(`create trigger test_linger before insert or update on ${table}
      for each row execute function test_linger()`);
  }
  const edit = async (url: string, changes: object) => {
    const { version } = (await me.send('GET', url)).json();
    return me.send('PATCH', url, { body: change(version, changes) });
  };
  const approve = async (url: string, round: number) => {
    const response = await edit(url, { description: `第 ${round} 种样子` });
    return response.statusCode === 200 ? me.tryApprove(response.json()) : response;
  };
  const [images, places] = [imageClient(me, look), imageClient(me, location)];
  await images.generate();
  await finish();
  const place = async () => {
    const { images: now }: Reference = (await me.send('GET', images.url)).json();
    const slots = SLOTS.map(({ purpose }) => {
      const replaces = now.find((image) => image.purpose === purpose)?.id;
      return { purpose, ...(replaces && { replaces }) };
    });
    const { candidates } = await images.read();
    return images.tryPlace(candidates.at(-1)?.jobId, slots);
  };
  const statuses: number[] = [];
  let made = 0;
  for (let round = 0; round < 8; round += 1) {
    const acts = [
      () => images.tryGenerate(),
      () => places.tryGenerate(),
      () => me.trySpeak(shot.id),
      () => me.trySubmitVideo(shot),
      () => approve(images.url, round),
      () => approve(places.url, round),
      () => edit(`/api/characters/${character.id}`, { appearance: `第 ${round} 种长相` }),
      place,
    ];
    const responses = await Promise.all(
      acts.map(async (act, index) => {
        await sleep(((index * 37 + round * 53) % 10) * 12);
        return act();
      }),
    );
    statuses.push(...responses.map((response) => response.statusCode));
    made += responses.slice(0, 2).filter((one) => one.statusCode === 201).length;
    await finish();
    await completeJobs(studio);
  }
  expect(statuses.filter((status) => status >= 500)).toEqual([]);
  expect(made).toBeGreaterThan(0);
}, 60_000);

test('正在出图时定稿、改描述、提交视频：等出图提交完，都成；正在定稿时出图：等定稿写完', async () => {
  const { shot, look } = await me.newReadyShot({ budgetCents: 1_000_000 });
  const images = imageClient(me, look);
  const edited = await me.send('PATCH', images.url, {
    body: change(look.version, { description: '换了一种样子' }),
  });
  const [made, others] = await slowly(studio.pool, 'insert on jobs', () =>
    overlap(
      () => images.tryGenerate(),
      () =>
        Promise.all([
          me.tryApprove(edited.json()),
          me.send('PATCH', `/api/characters/${look.character?.id}`, {
            body: change(look.character?.version ?? 0, { appearance: '高个子' }),
          }),
        ]),
    ),
  );
  expect(made.statusCode).toBe(201);
  for (const { statusCode } of others) expect([200, 409]).toContain(statusCode);

  // 视频要用定稿：出图只锁一会儿，视频等它提交完照样成。
  const [again, video] = await slowly(studio.pool, 'insert on jobs', () =>
    overlap(
      () => images.tryGenerate(),
      () => me.trySubmitVideo(shot),
    ),
  );
  expect([again.statusCode, video.statusCode]).toEqual([201, 201]);
  const latest: Reference = (await me.send('GET', images.url)).json();
  const now = await me.send('PATCH', images.url, {
    body: change(latest.version, { description: '又换了一种样子' }),
  });
  const [approved, after] = await slowly(studio.pool, 'insert on approved_references', () =>
    overlap(
      () => me.tryApprove(now.json()),
      () => images.tryGenerate(),
    ),
  );
  expect([approved.statusCode, after.statusCode]).toEqual([200, 201]);
});

test('提示词里有中文、称呼，或者描述要求像真人，都不提交', async () => {
  const { work, character, look, images } = await newLook();
  await me.newCharacter(work.id, 'Rose');
  for (const [changes, words] of [
    [{ manual: { ...MANUAL, description: '年轻女人' } }, '年轻女人'],
    [{ manual: { ...MANUAL, description: 'Rose, young woman' } }, 'Rose'],
    [{ manual: { ...MANUAL, avoid: '腰带' } }, '腰带'],
    [{ manual: { ...MANUAL, layout: 'looks like a famous actress' } }, '虚构'],
    [{ manual: { ...MANUAL, description: ' ' } }, '请写要画什么'],
    [{ sheet: { figure: 'man', outfit: 'skirt', hair: 'long' } }, '裙子'],
    [{ target: 'wide', sheet: null }, '不能'],
    [{ scenario: 'link_expired' }, '不能模拟'],
  ] as const) {
    const response = await images.tryGenerate(changes);
    expect([response.statusCode, response.json().message]).toEqual([
      400,
      expect.stringContaining(words),
    ]);
  }
  await me.send('PATCH', `/api/characters/${character.id}`, {
    body: { version: 1, saveId: crypto.randomUUID(), appearance: '长得像某某明星' },
  });
  const state = await images.read();
  expect(state.sourceProblem).toContain('角色的“关键外貌”里写着“长得像某某明星”');
  expect(state.targets[0]?.problem).toBe(state.sourceProblem);
  expect((await images.tryGenerate()).statusCode).toBe(409);
  await me.post(`/api/looks/${look.id}/disable`);
  expect((await images.read()).targets[0]?.problem).toContain('停用');
  expect(await studio.db.selectFrom('jobs').select('id').execute()).toEqual([]);
});

test('整套放进图位才裁开；只换一格；随时能换回来，还是原来那张', async () => {
  const { look, images } = await newLook();
  await images.generate({ count: 2 });
  await finish();
  const [second, first] = (await images.read()).candidates;
  const whole = await images.tryPlace(first?.jobId, SLOTS);
  expect(whole.statusCode).toBe(200);
  const before = await me.read(look);
  const sizes = before.images.map(({ purpose, width, height }) => [purpose, width, height]);
  expect(sizes).toEqual([
    ['front', 474, 1108],
    ['side', 448, 1108],
    ['face', 774, 1200],
  ]);
  const old = idsOf(before);

  // 看到的不是现在这张，就不换。
  const unseen = await images.tryPlace(second?.jobId, [{ purpose: 'face' }]);
  expect([unseen.statusCode, unseen.json().error]).toEqual([409, 'version_conflict']);
  const swap = await images.tryPlace(second?.jobId, [
    { purpose: 'face', replaces: old.face ?? '' },
  ]);
  const mixed = idsOf(swap.json());
  expect(mixed).toMatchObject({ front: old.front, side: old.side });
  expect(mixed.face).not.toBe(old.face);
  expect((await images.read()).candidates.map(({ placed }) => placed.toSorted())).toEqual([
    ['face'],
    ['front', 'side'],
  ]);

  const back = await images.tryPlace(first?.jobId, [
    { purpose: 'face', replaces: mixed.face ?? '' },
  ]);
  expect(idsOf(back.json())).toEqual(old);
  // 已经在用的再放一次，没有影响。
  expect((await images.tryPlace(first?.jobId, SLOTS)).statusCode).toBe(200);
});

test('三格里有一格刚被别人换过，一格都不放', async () => {
  const { look, images } = await newLook();
  await me.upload(look, 'side');
  await images.generate();
  await finish();
  const [candidate] = (await images.read()).candidates;
  expect((await images.tryPlace(candidate?.jobId, SLOTS)).statusCode).toBe(409);
  expect((await me.read(look)).images.map(({ purpose }) => purpose)).toEqual(['side']);
});

test('只能放自己出成功的图，放进对得上的图位', async () => {
  const { work, images } = await newLook();
  await images.generate();
  const [waiting] = (await images.read()).jobs;
  expect((await images.tryPlace(waiting?.id, SLOTS)).statusCode).toBe(404);
  await finish();
  const [candidate] = (await images.read()).candidates;
  expect((await images.tryPlace(candidate?.jobId, [{ purpose: 'wide' }])).statusCode).toBe(400);
  const others = [
    imageClient(me, await me.newLook((await me.newCharacter(work.id, '陆沉')).id)),
    imageClient(me, await me.newLocation(work.id)),
  ];
  for (const other of others) {
    const placed = await other.tryPlace(candidate?.jobId, [{ purpose: 'front' }]);
    expect(placed.statusCode).toBe(404);
    expect((await other.tryRecolor({ jobId: candidate?.jobId })).statusCode).toBe(404);
  }
});

test('没放进图位的图一直留着，清理时不删；裁出来又换下的可以清理，再放时重新裁', async () => {
  const { look, images } = await newLook();
  await images.generate({ count: 2 });
  await finish();
  const [second, first] = (await images.read()).candidates;
  await images.tryPlace(first?.jobId, SLOTS);
  const old = idsOf(await me.read(look));
  await images.tryPlace(
    second?.jobId,
    SLOTS.map(({ purpose }) => ({ purpose, replaces: old[purpose] ?? '' })),
  );
  const now = new Date(Date.now() + 2 * 24 * 60 * 60_000);
  expect(await cleanMedia(studio.db, studio.media, { remove: true, now })).toEqual({
    unused: 3,
    withoutRecord: 0,
  });
  for (const { image } of (await images.read()).candidates) {
    expect((await me.send('GET', `/api/media/${image.id}`)).statusCode).toBe(200);
  }
  const current = idsOf(await me.read(look));
  const back = await images.tryPlace(
    first?.jobId,
    SLOTS.map(({ purpose }) => ({ purpose, replaces: current[purpose] ?? '' })),
  );
  expect(back.statusCode).toBe(200);
});

test('删掉造型之后，任务和花费都留着', async () => {
  const { work, look, images } = await newLook();
  await images.generate();
  await finish();
  expect((await me.send('DELETE', me.urlOf(look))).statusCode).toBe(204);
  const { jobs } = (await me.send('GET', `/api/works/${work.id}/jobs`)).json();
  expect(jobs).toMatchObject([
    { kind: 'image', text: '阿栀 · 校服 · 三视图', reference: null, costCents: 56 },
  ]);
});

test('首页：状态不明的列出来，能直接去；换回以前的图也算改过', async () => {
  const { look, images } = await newLook();
  await images.generate({ count: 2 });
  const [job] = (await images.read()).jobs;
  await transitions.startSubmitting(studio.db, job?.id ?? '');
  await transitions.markUnknown(studio.db, job?.id ?? '', '连接断开');
  const home = async () =>
    (await me.send('GET', '/api/home?monthStart=2020-01-01T00:00:00Z')).json();
  const before = await home();
  expect(before.todos.items[0]).toMatchObject({
    kind: 'job',
    why: 'unknown',
    job: { kind: 'image', shotNumber: null, reference: { kind: 'look', id: look.id } },
  });
  await finish();
  const [candidate] = (await images.read()).candidates;
  await images.tryPlace(candidate?.jobId, SLOTS);
  expect(Date.parse((await home()).works[0].changedAt)).toBeGreaterThan(
    Date.parse(before.works[0].changedAt),
  );
});

test('整理提示词：没有选文字模型时说明；单独选了就用它，没有选就跟着拆剧本', async () => {
  const { images } = await newLook();
  expect((await images.read()).writer).toBeNull();
  expect((await images.tryWrite()).statusCode).toBe(409);
  // 不联网：这里只提交，没有后台进程。
  const baseUrl = 'https://models.example.com/v1';
  const splitting = await chooseTextModel(me, { baseUrl });
  expect((await images.read()).writer?.label).toContain('fake-model');
  const own = await me.post<{ id: string }>(`/api/providers/${splitting.providerId}/models`, {
    requestId: crypto.randomUUID(),
    name: 'prompt-model',
  });
  await me.send('PATCH', '/api/purposes/image_prompt', {
    body: { version: 1, saveId: crypto.randomUUID(), modelId: own.id },
  });
  const { writer } = await images.read();
  expect(writer).toMatchObject({ label: expect.stringContaining('prompt-model'), cents: null });

  expect((await images.tryWrite()).statusCode).toBe(201);
  const twice = await images.tryWrite();
  expect([twice.statusCode, twice.json().message]).toEqual([
    409,
    expect.stringContaining('正在整理'),
  ]);
});

test('两个图片用途各选各的；对不上、停用、用着的都说明', async () => {
  const provider = await chooseImages(me, ['look_image']);
  const settings = async () => (await me.send('GET', '/api/model-settings')).json<ModelSettings>();
  const { purposes, imageModels } = await settings();
  expect(purposes.map(({ purpose, image }) => [purpose, image?.providerId ?? null])).toEqual([
    ['split_script', null],
    ['image_prompt', null],
    ['look_image', provider.id],
    ['location_image', null],
  ]);
  expect(imageModels).toMatchObject([
    { protocol: 'minimax', region: '国内站', cents: { look_image: 18, location_image: 18 } },
    {
      protocol: 'bedrock',
      region: 'us-west-2',
      retiresOn: '2027-05-09',
      cents: { look_image: 56 },
    },
  ]);
  const { work, images } = await newLook();
  expect((await images.read()).model.simulated).toBe(false);
  const place = imageClient(me, await me.newLocation(work.id));
  expect((await place.read()).model.simulated).toBe(true);

  const choose = (image: object | null, version = 1) =>
    me.send('PATCH', '/api/purposes/location_image', {
      body: { version, saveId: crypto.randomUUID(), image },
    });
  const modelId = imageModels.find(({ protocol }) => protocol === 'bedrock')?.id;
  expect((await choose({ providerId: provider.id, modelId: 'none' })).statusCode).toBe(404);
  expect((await choose({ providerId: crypto.randomUUID(), modelId })).statusCode).toBe(404);
  const text = await chooseTextModel(me, { baseUrl: 'https://models.example.com/v1' });
  expect((await choose({ providerId: text.providerId, modelId })).statusCode).toBe(400);
  expect((await choose({ providerId: provider.id, modelId }, 7)).statusCode).toBe(409);
  // 正在用着的不能删。
  const removed = await me.send('DELETE', `/api/providers/${provider.id}`);
  expect([removed.statusCode, removed.json().message]).toEqual([
    409,
    expect.stringContaining('默认模型'),
  ]);
  await me.post(`/api/providers/${provider.id}/disable`);
  expect((await choose({ providerId: provider.id, modelId })).statusCode).toBe(409);
  // 选了但用不了时说明原因，不悄悄换成模拟的。
  const state = await images.read();
  expect(state.model.simulated).toBe(false);
  expect(state.targets[0]?.problem).toContain('已经停用');
  expect((await images.tryGenerate()).statusCode).toBe(409);
});
