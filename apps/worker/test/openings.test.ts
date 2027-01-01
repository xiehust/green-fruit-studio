import { composeStill } from '@green-fruit/media';
import { encodeTrack, stageTrack } from '@green-fruit/previz';
import { drawStills } from '@green-fruit/previz/node';
import type {
  AgentOverview,
  Approval,
  PlateSide,
  SavedStage,
  ScenePictures,
  Shot,
  Stage,
} from '@green-fruit/shared';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import { type H3Image, startH3Image } from '../../../test/support/h3-image.ts';
import { chooseOwnImages } from '../../../test/support/image-settings.ts';
import { makeImage } from '../../../test/support/images.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker, type Worker } from '../../../test/support/worker.ts';
import { readSegment } from '../../api/src/segments.ts';
import { change, expectRecordsHaveFiles, settingsClient } from '../../api/test/support.ts';

/** 空景和开场图：真实的接口服务、数据库、文件和后台进程，只有机器是假的。 */
vi.setConfig({ testTimeout: 60_000 });
let machine: H3Image;
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let worker: Worker | null = null;

beforeEach(async () => {
  machine = await startH3Image();
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(async () => {
  await worker?.stop();
  worker = null;
  await studio.stop();
  await machine.stop();
});
const start = async (giveUpMs = 60_000) => {
  worker = await startWorker(studio, { env: { SELF_HOSTED_GIVE_UP_MS: String(giveUpMs) } });
};
const connect = async () => {
  await chooseOwnImages(await studio.signedIn('owner2', 'admin'), machine.url);
};

/** 一场三个镜头，两个定好稿的人：都在的，只写了第一个人的，只写了第二个人的。 */
async function tell() {
  const story = await me.newReadyShot({ texts: [] });
  const [a] = story.shot.cast;
  const other = await me.newCharacter(story.work.id, '陆沉');
  const look = await me.approve(await me.readyLook(other.id, '大衣'));
  const b = { characterId: other.id, lookId: look.id };
  if (!a) throw new Error('要有人');
  const add = async (cast: Shot['cast'], size: Shot['size']) =>
    me.saveShot(await me.newShot(story.scene.id), { cast, size, action: '看着对方' });
  const shots = [
    await me.saveShot(story.shot, { cast: [a, b], size: 'wide', action: '阿栀伸手拉住陆沉' }),
    await add([a], 'close'),
    await add([b], 'close'),
  ] as const;
  return { ...story, a, b, shots, otherLook: look };
}
type Story = Awaited<ReturnType<typeof tell>>;
const url = ({ scene }: Story) => `/api/scenes/${scene.id}/pictures`;
const read = async (story: Story): Promise<ScenePictures> =>
  (await me.send('GET', url(story))).json();
const post = (story: Story, body: object) => me.send('POST', url(story), { body });
async function draw(
  story: Story,
  { plate, shots = [], ...more }: { plate?: PlateSide; shots?: number[] } & Record<string, unknown>,
) {
  const { plates, openings } = await read(story);
  const items = [
    ...(plate
      ? [
          {
            kind: 'plate',
            side: plate,
            fingerprint: plates.find((one) => one.side === plate)?.fingerprint,
          },
        ]
      : []),
    ...shots.map((index) => ({
      ...{ kind: 'opening', shotId: openings[index]?.shotId },
      fingerprint: openings[index]?.fingerprint,
    })),
  ];
  const response = await post(story, { requestId: crypto.randomUUID(), items, count: 1, ...more });
  expect([response.statusCode, response.body]).toEqual([201, expect.anything()]);
}
async function settled(story: Story): Promise<ScenePictures> {
  await expect
    .poll(async () => (await read(story)).jobs.map(({ status }) => status), { timeout: 30_000 })
    .not.toEqual(
      expect.arrayContaining([expect.toBeOneOf(['queued', 'submitting', 'downloading'])]),
    );
  return read(story);
}
const choose = (story: Story, choice: object) =>
  me.send('POST', `${url(story)}/choice`, { body: choice });
const readStage = async ({ scene }: Story): Promise<Stage> =>
  (await me.send('GET', `/api/scenes/${scene.id}/stage`)).json();
async function arrange(story: Story, changes: object): Promise<SavedStage> {
  const { version } = await readStage(story);
  const response = await me.send('PATCH', `/api/scenes/${story.scene.id}/stage`, {
    body: change(version, changes),
  });
  expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  return response.json();
}

test('没有接上图片机器：写明为什么，什么都不能出，照样看得到谁会画进去', async () => {
  const story = await tell();
  const { model, problem, openings, plates } = await read(story);
  expect([model, problem]).toEqual([null, expect.stringContaining('照以前的办法拍')]);
  expect(openings.map((one) => one.problem)).toEqual([problem, problem, problem]);
  expect(openings[0]?.people.map(({ name }) => name)).toEqual(['阿栀', '陆沉']);
  // 正面先用地点的定稿图，不用另外出。
  expect(plates).toMatchObject([
    { side: 'front', current: { isLocation: true, view: null } },
    { side: 'back', current: null },
  ]);
  const refused = await post(story, {
    ...{ requestId: crypto.randomUUID(), count: 1 },
    items: [
      { kind: 'opening', shotId: openings[0]?.shotId, fingerprint: openings[0]?.fingerprint },
    ],
  });
  expect([refused.statusCode, refused.body]).toEqual([409, expect.stringContaining('图片机器')]);
});

test('整场一起出：小人贴在空景上当图1，后面是各人的定稿；选了才算，换一张、不用了都行', async () => {
  const story = await tell();
  await connect();
  await draw(story, { shots: [0, 1, 2] });
  await start();
  const made = await settled(story);
  expect(made.openings.map(({ candidates }) => candidates.length)).toEqual([1, 1, 1]);
  expect(made.jobs).toHaveLength(3);
  expect(made.jobs[0]).toMatchObject({
    ...{ free: true, costCents: 0, imageTarget: 'opening', shotId: null },
    stage: { sceneId: story.scene.id, shotId: expect.any(String) },
  });
  const wide = machine.drawn.find(({ images }) => images.length === 5);
  expect(wide?.size).toBe('768x1344');
  const [first] = wide?.images ?? [];
  const info = await sharp(first?.bytes ?? Buffer.alloc(0)).metadata();
  expect([info.width, info.height]).toEqual([768, 1344]);
  // 背景是空景，不是灰色的地面：四个角都是空景的颜色。
  const { data } = await sharp(first?.bytes ?? Buffer.alloc(0))
    .extract({ left: 0, top: 0, width: 20, height: 20 })
    .resize(1, 1)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const plate = await sharp(await makeImage())
    .resize(1, 1)
    .raw()
    .toBuffer();
  expect([...data].map((one, index) => Math.abs(one - (plate[index] ?? 0)) < 12)).toEqual([
    ...[true, true, true],
  ]);
  expect(wide?.prompt).toContain('The tan mannequin on the left becomes 阿栀');
  expect(wide?.prompt).toContain('The navy mannequin on the right becomes 陆沉');
  expect(wide?.prompt).toContain('<Picture 2> and <Picture 3>');
  expect(wide?.prompt).toContain('Exactly two people');
  expect(wide?.prompt).toContain('阿栀伸手拉住陆沉');
  expect(wide?.prompt).not.toMatch(/图\d/);
  await expectRecordsHaveFiles(studio);

  // 镜头自己的进度和花费不受影响：那里说的是配音和视频。
  const { jobs, candidates } = await me.shotJobs(story.shots[0].id);
  expect([jobs, candidates]).toEqual([[], []]);

  const [opening] = made.openings;
  const jobId = opening?.candidates[0]?.jobId;
  const own = { kind: 'opening', shotId: opening?.shotId };
  const picked = (await choose(story, { ...own, jobId, replaces: null })).json<ScenePictures>();
  expect(picked.openings[0]).toMatchObject({ chosen: jobId, changes: [] });
  // 别处已经选过，拿着旧的不能再选。
  const late = await choose(story, { ...own, jobId: null, replaces: null });
  expect(late.statusCode).toBe(409);
  const none = await choose(story, {
    ...{ ...own, jobId: null, replaces: picked.openings[0]?.choiceId },
  });
  expect(none.json<ScenePictures>().openings[0]).toMatchObject({ chosen: null });
});

test('照站位拍得到、没有写出场的人也画进去，造型照离得最近的镜头', async () => {
  const story = await tell();
  await connect();
  const { shots } = await readStage(story);
  const third = shots[2];
  // 从阿栀的肩后拍陆沉。
  await arrange(story, {
    shots: [
      {
        ...third,
        camera: {
          ...third?.camera,
          angle: -76,
          distance: 3,
          height: 1.6,
          aimHeight: 1.4,
          lens: 35,
        },
      },
    ],
  });
  const { openings } = await read(story);
  expect(openings[2]?.people).toEqual([
    expect.objectContaining({ name: '阿栀', isExtra: true }),
    expect.objectContaining({ name: '陆沉', isExtra: false }),
  ]);
  await draw(story, { shots: [2], note: '手里的伞是收着的' });
  await start();
  await settled(story);
  expect(machine.drawn[0]?.prompt).toContain('becomes 阿栀');
  expect(machine.drawn[0]?.prompt).toContain('Exactly two people');
  expect(machine.drawn[0]?.prompt).toContain('Also: 手里的伞是收着的');
});

test('图片机器停用之后：说明是停用了，不能再出；出好的照样能看、能选', async () => {
  const story = await tell();
  await connect();
  await draw(story, { shots: [0] });
  await start();
  await settled(story);
  const { providers } = (await me.send('GET', '/api/model-settings')).json();
  const { id } = providers.find(
    ({ protocol }: { protocol: string }) => protocol === 'self_hosted_h3_image',
  );
  await me.post(`/api/providers/${id}/disable`, {});
  const { problem, model, openings } = await read(story);
  expect([model, problem]).toEqual([
    null,
    '图片机器“我的图片机器”停用了，不能再出。已经出好的照样能看、能选',
  ]);
  const [first] = openings;
  const own = { kind: 'opening', shotId: first?.shotId };
  const chosen = await choose(story, {
    ...own,
    ...{ jobId: first?.candidates[0]?.jobId, replaces: null },
  });
  expect(chosen.statusCode).toBe(200);
  expect((await read(story)).openings[0]?.chosen).toBe(first?.candidates[0]?.jobId);
});

test('对着两个人、只拍得到一个的：送去的站位图和页面上的是同一个机位', async () => {
  const story = await tell();
  await connect();
  const stage = await readStage(story);
  const [first] = stage.shots;
  if (!first) throw new Error('要有镜头');
  const camera = {
    ...first.camera,
    angle: 60,
    distance: 1.1,
    aimHeight: 1.35,
    height: 1.5,
    lens: 50,
  };
  const saved = await arrange(story, { shots: [{ ...first, camera }] });
  const [own] = saved.shots;
  if (!own) throw new Error('要有镜头');
  expect(own.camera.aims).toHaveLength(2);
  const { openings } = await read(story);
  expect(openings[0]?.people).toHaveLength(1);
  await draw(story, { shots: [0] });
  await start();
  await settled(story);

  const sent = await readPixels(machine.drawn[0]?.images[0]?.bytes);
  // 网页上画的：全场的人都给，机位照大家的中间。
  const { width, height } = sent.info;
  const [figures] = await drawStills(
    [encodeTrack(stageTrack(saved.people, own, saved.aspectRatio))],
    { width, height, isCutout: true },
  );
  const plate = openings[0]?.plate;
  if (!figures || !plate) throw new Error('没有画出来');
  const shown = await readPixels(
    await composeStill(
      studio.media.localPath(plate.mediaId),
      plate.crop,
      { width, height },
      {
        ...{ data: figures, width, height },
      },
    ),
  );
  // 藏起来的人只差一点边和影子，别的地方一样。
  const different = sent.data.filter(
    (value, index) => Math.abs(value - (shown.data[index] ?? 0)) > 24,
  ).length;
  expect(different / sent.data.length).toBeLessThan(0.02);
});
const readPixels = (bytes: Uint8Array | undefined) =>
  sharp(bytes ?? Buffer.alloc(0))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

test('哪样变了说哪样，旧的都留着；再选一次就是看过了；只动不在画面里的人不算', async () => {
  const story = await tell();
  await connect();
  await draw(story, { shots: [0, 1] });
  await start();
  const made = await settled(story);
  const own = { kind: 'opening', shotId: made.openings[0]?.shotId };
  const jobId = made.openings[0]?.candidates[0]?.jobId;
  await choose(story, { ...own, jobId, replaces: null });

  const stage = await readStage(story);
  const [a, b] = stage.people;
  const [wide, close] = stage.shots;
  // 镜头 2 只拍得到阿栀，陆沉怎么动都不影响它。先把机位定住，不跟着人重新排。
  await arrange(story, { shots: [wide, close] });
  await arrange(story, { people: [{ ...b, x: (b?.x ?? 0) + 0.3 }] });
  const moved = await read(story);
  expect(moved.openings[0]?.changes).toEqual(expect.arrayContaining(['陆沉的站位改过']));
  expect(moved.openings[1]?.candidates[0]?.changes).toEqual([]);

  const pose = { ...wide, actors: [{ characterId: a?.characterId, pose: 'reach' }] };
  await arrange(story, { shots: [pose] });
  expect((await read(story)).openings[0]?.changes).toContain('阿栀的姿势改过');
  const { choiceId } = (await read(story)).openings[0] ?? {};
  const again = await choose(story, { ...own, jobId, replaces: choiceId });
  expect(again.json<ScenePictures>().openings[0]).toMatchObject({ chosen: jobId, changes: [] });
  // 候选自己还是和出的时候比。
  expect(again.json<ScenePictures>().openings[0]?.candidates[0]?.changes).not.toEqual([]);

  await arrange(story, {
    shots: [{ ...pose, camera: { ...wide?.camera, angle: 20 } }],
  });
  expect((await read(story)).openings[0]?.changes).toEqual(['机位改过']);
  await arrange(story, {
    shots: [{ ...pose, camera: wide?.camera, plate: { crop: { x: 0, y: 0, width: 0.4 } } }],
  });
  expect((await read(story)).openings[0]?.changes).toEqual(['取景框改过']);
});

test('空景：正面照着地点的定稿，反方向照着正面；换了正面，照着它的都说明；反打的镜头用反方向的', async () => {
  const story = await tell();
  await connect();
  const { shots } = await readStage(story);
  await arrange(story, { shots: [{ ...shots[0], camera: { ...shots[0]?.camera, angle: 175 } }] });
  expect((await read(story)).openings[0]?.problem).toContain('先出反方向的空景');
  await draw(story, { plate: 'back', count: 2 });
  await start();
  const made = await settled(story);
  expect(machine.drawn[0]?.prompt).toContain('seen from the opposite side');
  expect(machine.drawn[0]?.size).toBe('1536x2720');
  const back = made.plates[1];
  expect(back?.candidates).toHaveLength(2);
  const picked = await choose(story, {
    ...{ kind: 'plate', side: 'back', replaces: null },
    jobId: back?.candidates[1]?.jobId,
  });
  const after = picked.json<ScenePictures>();
  expect(after.plates[1]?.current).toMatchObject({ mediaId: back?.candidates[1]?.mediaId });
  expect(after.openings[0]).toMatchObject({ problem: null, plate: { side: 'back' } });

  await draw(story, { plate: 'front' });
  const front = (await settled(story)).plates[0];
  expect(front).toMatchObject({ chosen: null, current: { isLocation: true } });
  const swapped = await choose(story, {
    ...{ kind: 'plate', side: 'front', replaces: null },
    jobId: front?.candidates[0]?.jobId,
  });
  expect(swapped.json<ScenePictures>().plates[1]?.changes).toEqual(['正面的空景换过']);
});

test('照着一张只改一处：只带那一张；它还算照着原来的站位出的', async () => {
  const story = await tell();
  await connect();
  await draw(story, { shots: [0] });
  await start();
  const jobId = (await settled(story)).openings[0]?.candidates[0]?.jobId;
  const { shots } = await readStage(story);
  await arrange(story, { shots: [{ ...shots[0], camera: { ...shots[0]?.camera, angle: 15 } }] });
  await draw(story, { shots: [0], reviseJobId: jobId, note: '阿栀的手再高一点' });
  const { candidates } = (await settled(story)).openings[0] ?? { candidates: [] };
  expect(machine.drawn[1]?.images).toHaveLength(1);
  expect(machine.drawn[1]?.prompt).toContain('change only this: 阿栀的手再高一点');
  expect(candidates[1]).toMatchObject({
    number: 2,
    note: '阿栀的手再高一点',
    changes: ['机位改过'],
  });
});

test('看过之后又变了、又出过的，旧页面不能再交；重复点一次只出一次；镜头删掉的不再画', async () => {
  const story = await tell();
  await connect();
  const { openings } = await read(story);
  const items = [
    { kind: 'opening', shotId: openings[0]?.shotId, fingerprint: openings[0]?.fingerprint },
  ];
  const body = { requestId: crypto.randomUUID(), items, count: 2 };
  const both = await Promise.all([post(story, body), post(story, body)]);
  expect(both.every(({ statusCode }) => statusCode <= 201)).toBe(true);
  expect((await read(story)).jobs).toHaveLength(2);
  const stale = await post(story, { ...body, requestId: crypto.randomUUID() });
  expect([stale.statusCode, stale.json()]).toMatchObject([409, { error: 'quote_changed' }]);

  await me.send('DELETE', `/api/shots/${story.shots[0].id}`);
  await start();
  await expect
    .poll(async () =>
      (await studio.db.selectFrom('jobs').select('status').execute()).map((one) => one.status),
    )
    .toEqual(['failed', 'failed']);
  expect(machine.drawn).toEqual([]);
});

test('归档的作品：不能出，还没交出去的先不画，取回来再接着', async () => {
  const story = await tell();
  await connect();
  await draw(story, { shots: [0] });
  await me.send('POST', '/api/works/archive', { body: { workIds: [story.work.id] } });
  const { openings } = await read(story);
  const refused = await post(story, {
    ...{ requestId: crypto.randomUUID(), count: 1 },
    items: [
      { kind: 'opening', shotId: openings[1]?.shotId, fingerprint: openings[1]?.fingerprint },
    ],
  });
  expect([refused.statusCode, refused.json()]).toMatchObject([409, { error: 'work_archived' }]);
  await start();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(machine.drawn).toEqual([]);
  await me.send('POST', '/api/works/restore', { body: { workIds: [story.work.id] } });
  expect((await settled(story)).openings[0]?.candidates).toHaveLength(1);
});

test('机器没有开：等着，开了接着画，站位图只贴一次', async () => {
  const story = await tell();
  await connect();
  await machine.turnOff();
  await draw(story, { shots: [0] });
  await start();
  await expect
    .poll(async () => (await read(story)).jobs[0]?.stall, { timeout: 20_000 })
    .toBe('off');
  await machine.reconnect();
  expect((await settled(story)).openings[0]?.candidates).toHaveLength(1);
  const materials = await studio.db
    .selectFrom('job_files')
    .select('position')
    .where('role', '=', 'material')
    .where('position', '=', 1)
    .execute();
  expect(materials).toHaveLength(1);
});

test('定稿撤回了、没有定过稿的人不能出，说得出是谁', async () => {
  const story = await tell();
  await connect();
  const stranger = await me.newCharacter(story.work.id, '黑衣人');
  const look = await me.newLook(stranger.id);
  await me.saveShot(await me.readShot(story.shots[0].id), {
    cast: [story.a, story.b, { characterId: stranger.id, lookId: look.id }],
  });
  expect((await read(story)).openings[0]?.problem).toBe('黑衣人的造型还没有定稿');
});

const overview = async (workId: string): Promise<AgentOverview> =>
  (await me.send('GET', `/api/agent?workId=${workId}`)).json();

test('agent：报价、提一份、主人批准才出；对照着看；主人说了才能选，能改回去', async () => {
  const story = await tell();
  await connect();
  const agent = await connectAgent(studio);
  const images = [{ sceneId: story.scene.id, note: '衣服不要反光' }];
  const quoted = await agent.use('quote', { images });
  expect(quoted.text).toContain('镜头 1、2、3 的开场图，每样 1 张，用主人自己的机器画');
  expect(quoted.text).toContain('平常禁止画开场图');
  expect(quoted.data.pictures[0].openings[0]).toMatchObject({
    ...{ number: 1, people: ['阿栀', '陆沉'], existing: 0, plate: 'front' },
  });
  const asked = await agent.use('generate', { images, owner_words: '开场图出一遍' });
  expect(asked.text).toContain('提了一份等主人批准');
  expect((await read(story)).jobs).toEqual([]);
  const approval: Approval = (
    await me.send('GET', `/api/approvals/${asked.data.approvalId}`)
  ).json();
  expect(approval).toMatchObject({ free: true, what: '做 3 张图', changes: [] });
  expect(approval.items[0]).toMatchObject({
    ...{ name: '镜头 1 · 开场图', target: { page: 'stage', id: story.scene.id } },
    how: expect.stringContaining('画阿栀、陆沉'),
  });

  // 提了之后主人又挪了人：说得出变了什么，改回去就又能批准。
  const { people, version } = await readStage(story);
  await arrange(story, { people: [{ ...people[1], facing: 90 }] });
  const changed: Approval = (await me.send('GET', `/api/approvals/${approval.id}`)).json();
  expect(changed.changes).toContain('镜头 1 的开场图：陆沉的站位改过');
  expect(version).toBe(1);
  await arrange(story, { people: [people[1]] });
  const approved = await me.send('POST', `/api/approvals/${approval.id}/approve`, {
    body: { fingerprint: approval.fingerprint },
  });
  expect([approved.statusCode, approved.body]).toEqual([200, expect.anything()]);
  await start();
  const made = await settled(story);
  expect(made.jobs).toHaveLength(3);
  expect(machine.drawn[0]?.prompt).toContain('Also: 衣服不要反光');

  const seen = await agent.use('view_candidates', { sceneId: story.scene.id, numbers: [1, 2] });
  expect(seen.data.openings).toHaveLength(2);
  expect(seen.text).toContain(
    `从上到下：镜头 1，从左到右：站位图、第 1 张（jobId ${seen.data.openings[0].candidates[0].jobId}）`,
  );
  expect((await sharp(seen.image ?? Buffer.alloc(0)).metadata()).width).toBeGreaterThan(400);
  const [own] = seen.data.openings;
  const { jobId, number } = own.candidates[0];
  const wish = { sceneId: story.scene.id, shot: 1, jobId, number };
  const silent = await agent.tryUse('choose_candidate', { pictures: [wish] });
  expect(silent.isError).toBe(true);
  const wrong = await agent.tryUse('choose_candidate', {
    ...{ pictures: [{ ...wish, number: 2 }], owner_words: '就用第一张' },
  });
  expect([wrong.isError, wrong.text]).toEqual([true, expect.stringContaining('对不上')]);
  const picked = await agent.use('choose_candidate', {
    ...{ pictures: [wish], owner_words: '就用第一张' },
  });
  expect(picked.text).toContain('你提交时照旧不用它');
  expect((await read(story)).openings[0]?.chosen).toBe(jobId);
  const [activity] = (await overview(story.work.id)).activities;
  expect(activity).toMatchObject({
    ...{ summary: '镜头 1 的开场图选了第 1 张', undo: 'yes' },
    target: { page: 'stage', id: story.scene.id },
  });
  const undone = await me.send('POST', `/api/agent/activities/${activity?.id}/undo`);
  expect([undone.statusCode, undone.body]).toEqual([200, expect.anything()]);
  expect((await read(story)).openings[0]?.chosen).toBeNull();

  const again = await agent.tryUse('quote', { images: [{ sceneId: story.scene.id }] });
  expect(again.text).toContain('每个镜头都出过了');
  const back = await agent.use('quote', { images: [{ sceneId: story.scene.id, plate: 'back' }] });
  expect(back.text).toContain('反方向的空景，每样 1 张');
});

test('不在画面里的人动了，等主人批准的那一份照样能批准；看得到的人动了才作废', async () => {
  const story = await tell();
  await connect();
  const stage = await readStage(story);
  const [, close] = stage.shots;
  const seen = (await read(story)).openings[1]?.people.map(({ characterId }) => characterId);
  expect(seen).toHaveLength(1);
  // 先把机位定住，不跟着人重新排。
  await arrange(story, { shots: [close] });
  const before = (await read(story)).openings[1]?.fingerprint;
  const [own, other] = [true, false].map((isSeen) =>
    stage.people.find(({ characterId }) => seen?.includes(characterId) === isSeen),
  );
  await arrange(story, { people: [{ ...other, x: (other?.x ?? 0) + 0.4, color: 'red' }] });
  expect((await read(story)).openings[1]?.fingerprint).toBe(before);
  await arrange(story, { people: [{ ...own, facing: 200 }] });
  expect((await read(story)).openings[1]?.fingerprint).not.toBe(before);
});

test('选了这一场自己的空景：送去的只有它和人的定稿，地点的图、描述和光线都不带，写明光线照它；agent 看得到候选', async () => {
  const story = await tell();
  await connect();
  const { location } = story;
  const { description, images } = await me.read(location);
  await studio.pool.query(`update scenes set time = '阴天的灰光' where id = $1`, [story.scene.id]);
  await start();
  await draw(story, { shots: [0] });
  await settled(story);
  const before = machine.drawn.at(-1);
  expect(before?.prompt).not.toContain('alone decides the light');

  await draw(story, { plate: 'front', count: 2, note: '黄昏残阳' });
  await settled(story);
  const agent = await connectAgent(studio);
  const sceneId = story.scene.id;
  const all = await agent.use('view_candidates', { sceneId });
  expect(all.text).toContain('空景的候选不在这张图里，再填 plate（front）看');
  const seen = await agent.use('view_candidates', { sceneId, plate: 'front' });
  const ids = seen.data.plates[0].candidates.map((own: { jobId: string }) => own.jobId);
  expect(seen.text).toContain(
    `从上到下：地点的定稿图（照着它画的）；第 1 张（jobId ${ids[0]}）；第 2 张（jobId ${ids[1]}）`,
  );
  expect(seen.data.plates).toMatchObject([{ side: 'front', using: '地点的定稿图' }]);
  const { height } = await sharp(seen.image ?? Buffer.alloc(0)).metadata();
  expect(height).toBeGreaterThan(3 * 360);
  const one = await agent.use('view_candidates', { sceneId, plate: 'front', numbers: [2] });
  expect(one.text).toMatch(/；第 2 张（jobId [^）]+）。.*还有第 1 张，numbers 写它们再看/);
  for (const wrong of [
    { sceneId, plate: 'front', numbers: [9] },
    { sceneId, plate: 'back' },
    { plate: 'front' },
  ]) {
    expect((await agent.tryUse('view_candidates', wrong)).isError).toBe(true);
  }
  const [, picked] = seen.data.plates[0].candidates;
  await agent.use('choose_candidate', {
    pictures: [{ sceneId, plate: 'front', jobId: picked.jobId, number: picked.number }],
    owner_words: '用黄昏那张',
  });
  await agent.leave();

  machine.drawn.length = 0;
  await draw(story, { shots: [0] });
  await settled(story);
  const [own] = machine.drawn;
  expect(own?.prompt).toContain('alone decides the light');
  expect(own?.prompt).not.toContain('阴天');
  if (description) expect(own?.prompt).not.toContain(description);
  expect(own?.images).toHaveLength(before?.images.length ?? 0);
  const { rows } = await studio.pool.query(
    `select jobs.input::text as input from jobs where image_target = 'opening'
      order by created_at desc limit 1`,
  );
  for (const { id } of images) expect(rows[0]?.input).not.toContain(id);

  // 反方向的照着它画，场里写的光线也不带。
  machine.drawn.length = 0;
  await draw(story, { plate: 'back' });
  await settled(story);
  expect(machine.drawn[0]?.prompt).not.toContain('阴天');
});

test('看得到的都选得了：空景出了 8 张，指名看最前面两张，也给 jobId；开场图和空景都照编号从小到大排', async () => {
  const story = await tell();
  const sceneId = story.scene.id;
  await connect();
  await start();
  for (let round = 0; round < 2; round += 1) {
    await draw(story, { plate: 'front', count: 4 });
    await settled(story);
  }
  const agent = await connectAgent(studio);
  const numbersOf = (list: { number: number }[]) => list.map(({ number }) => number);
  const seen = await agent.use('view_candidates', { sceneId, plate: 'front', numbers: [2, 1] });
  const plates = seen.data.plates[0].candidates;
  expect(numbersOf(plates)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(seen.text).toMatch(
    new RegExp(`第 1 张（jobId ${plates[0].jobId}）；第 2 张（jobId ${plates[1].jobId}）`),
  );
  expect(seen.text).toContain('以每一格上面写着的为准');
  await agent.use('choose_candidate', {
    pictures: [{ sceneId, plate: 'front', jobId: plates[0].jobId, number: 1 }],
    owner_words: '用第一张',
  });
  // 没有指名时，选中的旧的那张也在图里，所以数据里也有。
  const usual = await agent.use('view_candidates', { sceneId, plate: 'front' });
  expect(usual.text).toContain(`第 1 张（jobId ${plates[0].jobId}，选中的）；第 6 张`);
  expect(numbersOf(usual.data.plates[0].candidates)).toEqual([1, 3, 4, 5, 6, 7, 8]);

  await draw(story, { shots: [0], count: 4 });
  await settled(story);
  const opened = await agent.use('view_candidates', { sceneId, numbers: [1] });
  const own = opened.data.openings[0].candidates;
  expect(numbersOf(own)).toEqual([1, 2, 3, 4]);
  expect(opened.text).toMatch(
    new RegExp(`从左到右：站位图、第 2 张（jobId ${own[1].jobId}）、第 3 张.*、第 4 张`),
  );
  expect(opened.text).toContain('镜头 1 还有第 1 张没有放进来');
  await agent.leave();
});

test('画面里的人比舞台上多：写了一共几个就照它，要写明是谁；选好之后拍的也照它；agent 提的、批准的都一样', async () => {
  const story = await tell();
  await connect();
  const { openings, plates } = await read(story);
  const item = { kind: 'opening', shotId: openings[1]?.shotId };
  const items = [{ ...item, fingerprint: openings[1]?.fingerprint }];
  const send = (more: object) =>
    post(story, { requestId: crypto.randomUUID(), items, count: 1, ...more });
  for (const [more, why] of [
    [{ peopleCount: 3 }, '写明是谁'],
    [{ peopleCount: 0, note: '没有人' }, ''],
    [
      {
        ...{ peopleCount: 2, note: '多一个' },
        items: [{ kind: 'plate', side: 'front', fingerprint: plates[0]?.fingerprint }],
      },
      '空景里没有人',
    ],
  ] as const) {
    const wrong = await send(more);
    expect([wrong.statusCode, wrong.body]).toEqual([400, expect.stringContaining(why)]);
  }
  const fewer = await post(story, {
    ...{ requestId: crypto.randomUUID(), count: 1, peopleCount: 1, note: '只要一个' },
    items: [
      { kind: 'opening', shotId: openings[0]?.shotId, fingerprint: openings[0]?.fingerprint },
    ],
  });
  expect([fewer.statusCode, fewer.body]).toEqual([400, expect.stringContaining('就有 2 个人')]);

  const agent = await connectAgent(studio);
  const images = [
    { sceneId: story.scene.id, shots: [2], note: '左右各有一个一样的人', peopleCount: 3 },
  ];
  const bad = await agent.tryUse('quote', { images: [{ ...images[0], note: '' }] });
  expect([bad.isError, bad.text]).toEqual([true, expect.stringContaining('镜头 2：')]);
  await agent.use('quote', { images });
  const asked = await agent.use('generate', { images, owner_words: '要三个一样的' });
  const approval: Approval = (
    await me.send('GET', `/api/approvals/${asked.data.approvalId}`)
  ).json();
  expect(approval.items[0]?.how).toContain('一共 3 个人');
  const approved = await me.send('POST', `/api/approvals/${approval.id}/approve`, {
    body: { fingerprint: approval.fingerprint },
  });
  expect(approved.statusCode).toBe(200);
  await agent.leave();
  await start();
  const [made] = (await settled(story)).openings[1]?.candidates ?? [];
  expect(made).toMatchObject({ peopleCount: 3, note: '左右各有一个一样的人' });
  expect(machine.drawn.at(-1)?.prompt).toContain('Exactly three people in the picture');

  // 在它上面改一处，没有另外写的还是三个人。
  await draw(story, { shots: [1], note: '手再高一点', reviseJobId: made?.jobId });
  const [, revised] = (await settled(story)).openings[1]?.candidates ?? [];
  expect(revised?.peopleCount).toBe(3);

  const chosen = await me.send('POST', `${url(story)}/choice`, {
    body: { ...item, jobId: made?.jobId, replaces: null },
  });
  expect(chosen.statusCode).toBe(200);
  const { rows } = await studio.pool.query(`select segment_id from shots where id = $1`, [
    item.shotId,
  ]);
  const own = await readSegment(studio.db, rows[0].segment_id);
  expect(own.opening?.peopleCount).toBe(3);
});

test('空镜头：出场里没有人的，别的镜头里的人不站进来，照空景取景、画上写的物件；整场都没有人的也能定机位、出图', async () => {
  const story = await tell();
  await connect();
  const bare = await me.saveShot(await me.newShot(story.scene.id), {
    ...{ cast: [], size: 'close', action: '地上一把断刀' },
  });
  const seen = (await read(story)).openings.find(({ shotId }) => shotId === bare.id);
  expect(seen).toMatchObject({ people: [], problem: null });
  await start();
  await draw(story, { shots: [3], note: '地上一把断刀' });
  await settled(story);
  const drawn = machine.drawn.at(-1);
  expect(drawn?.images).toHaveLength(1);
  expect(drawn?.prompt).toContain('Also: 地上一把断刀');
  expect(drawn?.prompt).toContain('Nobody in the picture');
  expect(drawn?.prompt).not.toMatch(/mannequin|阿栀|陆沉/);

  // 整场都没有人。
  const scene = await me.newScene(story.episode.id, story.location.id);
  const alone = await me.saveShot(await me.newShot(scene.id), { cast: [], action: '风吹竹简' });
  const other = { ...story, scene };
  const stage = await readStage(other);
  expect(stage).toMatchObject({ people: [], arranged: false });
  const [shot] = stage.shots;
  await arrange(other, { shots: [{ ...shot, camera: { ...shot?.camera, distance: 3.3 } }] });
  const after = await readStage(other);
  expect(after.shots[0]?.camera.distance).toBe(3.3);
  await draw(other, { shots: [0], note: '散落的竹简' });
  const made = await settled(other);
  expect(made.openings[0]).toMatchObject({ shotId: alone.id, people: [] });
  expect(made.openings[0]?.candidates).toHaveLength(1);
  expect(machine.drawn.at(-1)?.prompt).toContain('Nobody in the picture');
});

test('没有接上机器时，agent 得到同样的说明；写错编号、两样一起写的都不做', async () => {
  const story = await tell();
  const agent = await connectAgent(studio);
  const sceneId = story.scene.id;
  expect((await agent.use('quote', { images: [{ sceneId }] })).text).toContain('还没有接上');
  for (const [image, why] of [
    [{ sceneId, shots: [9] }, '没有镜头 9，有：1、2、3'],
    [{ sceneId, plate: 'front', shots: [1] }, '只填一样'],
    [{ sceneId, lookId: story.a.lookId }, '只填'],
  ] as const) {
    const { isError, text } = await agent.tryUse('quote', { images: [image] });
    expect([isError, text]).toEqual([true, expect.stringContaining(why)]);
  }
});
