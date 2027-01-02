import {
  type Approval,
  englishSourceOf,
  type OpenedSegmentPreview,
  type ScenePlace,
  type Shot,
} from '@green-fruit/shared';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { connectAgent } from '../../../test/support/agent.ts';
import { giveOpening } from '../../../test/support/openings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import type { UndoStep } from '../src/agent/undo.ts';
import { settingsClient } from './support.ts';

/** “舞台”去掉之后（ADR 0037）：以前存下的都原样留着，用得上的照样用，用不上的说得清。 */
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
beforeAll(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterAll(() => studio.stop());
vi.setConfig({ testTimeout: 60_000 });

const url = (shot: Shot) => `/api/segments/${shot.segment.id}`;
const preview = async (shot: Shot): Promise<OpenedSegmentPreview> =>
  (await me.send('GET', `${url(shot)}/preview`)).json();
async function write(shot: Shot, blocking: string) {
  const { segment } = await me.readShot(shot.id);
  const body = { version: segment.version, saveId: crypto.randomUUID(), blocking };
  expect((await me.send('PATCH', url(shot), { body })).statusCode).toBe(200);
}

test('读写舞台、出空景和开场图的接口都没有了；旧链接找得到那一场在哪里', async () => {
  const { shot, location } = await me.newReadyShot();
  const scene = `/api/scenes/${shot.scene.id}`;
  for (const path of ['stage', 'stage/contact-sheet', 'pictures', 'pictures/contact-sheet']) {
    expect((await me.send('GET', `${scene}/${path}`)).statusCode, path).toBe(404);
  }
  expect((await me.send('POST', `${scene}/pictures`, { body: {} })).statusCode).toBe(404);
  const read = async (id: string): Promise<ScenePlace> =>
    (await me.send('GET', `/api/scenes/${id}/place`)).json();
  expect(await read(shot.scene.id)).toEqual({ episodeId: shot.episode.id, shotId: shot.id });
  const empty = await me.newScene(shot.episode.id, location.id);
  expect(await read(empty.id)).toEqual({ episodeId: shot.episode.id, shotId: null });
  const missing = await me.send('GET', `/api/scenes/${crypto.randomUUID()}/place`);
  expect(missing.statusCode).toBe(404);
});

test('站位靠什么告诉模型：空的、写了的、只有英文的、只发英文的、两样都发的、照白模的', async () => {
  const { shot } = await me.newReadyShot({ texts: [] });
  const standing = async () => (await preview(shot)).standing;
  expect(await standing()).toBe('empty');
  await write(shot, '阿栀在左侧，朝右。');
  expect(await standing()).toBe('text');

  for (const protocol of ['self_hosted_h3', 'self_hosted_magi']) {
    await me.post('/api/providers', {
      ...{ requestId: crypto.randomUUID(), name: protocol, protocol },
      ...{ auth: 'none', baseUrl: 'http://127.0.0.1:9' },
    });
  }
  const pick = (videoModel: string, replaces: string | null) =>
    me.post(`${url(shot)}/video-model`, { videoModel, replaces });
  const writeEnglish = async () => {
    const now = await me.readShot(shot.id);
    const source = englishSourceOf(now, { time: now.scene.time, blocking: now.segment.blocking });
    const english = { text: 'She stands on the left, facing right.', sound: 'rain', source };
    await me.saveShot(now, { english });
  };
  await pick('self-hosted-h3', null);
  await writeEnglish();
  expect(await standing()).toBe('english');
  // 改了那一句，英文就对不上了，变回只发那一句中文。
  await write(shot, '');
  expect(await standing()).toBe('empty');
  await writeEnglish();
  expect(await standing()).toBe('englishOnly');
  await write(shot, '阿栀在左侧，朝右。');
  expect(await standing()).toBe('text');
  await write(shot, '');
  await writeEnglish();

  await me.post(`${url(shot)}/previz`, {
    ...{ requestId: crypto.randomUUID(), replaces: null },
    code: "person('阿栀', { at: [0, 0] }); camera(1, { look: [0, 1, 0], distance: 4 })",
  });
  expect(await standing()).toBe('previz');
  await pick('self-hosted-magi-2', 'self-hosted-h3');
  expect(await standing()).toBe('empty');
});

/** agent 以前做的一步，照那时候存下的样子写进去。 */
async function giveActivity(shot: Shot, undo: UndoStep[] | null): Promise<string> {
  const agent = await connectAgent(studio);
  await agent.leave();
  const { id: session } = await studio.db
    .selectFrom('agent_sessions')
    .select('id')
    .orderBy('connected_at', 'desc')
    .limit(1)
    .executeTakeFirstOrThrow();
  const id = crypto.randomUUID();
  await studio.db
    .insertInto('agent_activities')
    .values({
      ...{ id, session_id: session, work_id: shot.work.id, episode_id: shot.episode.id },
      ...{
        tool: 'save_previz',
        status: 'done',
        summary: '摆了这一场的舞台',
        quote: '',
        answer: '',
      },
      target: JSON.stringify({ page: 'stage', id: shot.scene.id }),
      undo: undo && JSON.stringify(undo),
    })
    .execute();
  return id;
}

test('以前记下的“摆了舞台”“选了开场图”照样能改回去；之后又换过的不硬改', async () => {
  const { shot } = await me.newReadyShot();
  const before = (await me.readShot(shot.id)).segment;
  await write(shot, '阿栀在左侧，朝右。');
  const after = (await me.readShot(shot.id)).segment;
  const stage = { sceneId: shot.scene.id, saveId: crypto.randomUUID() };
  const undo = (id: string) => me.send('POST', `/api/agent/activities/${id}/undo`);
  const arranged = await giveActivity(shot, [
    {
      ...{ kind: 'edit', what: 'segments', id: after.id, saveId: after.saveId },
      ...{ before: { blocking: before.blocking }, beforeSaveId: before.saveId },
    },
    { kind: 'stage', ...stage, before: {}, beforeSaveId: shot.scene.id },
  ]);
  const undone = await undo(arranged);
  expect([undone.statusCode, undone.body]).toEqual([200, expect.anything()]);
  expect((await me.readShot(shot.id)).segment.blocking).toBe('');

  const first = await giveOpening(studio, shot);
  const choice = () =>
    studio.db
      .selectFrom('picture_choices')
      .select(['id', 'job_id', 'basis'])
      .where('shot_id', '=', shot.id)
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirstOrThrow();
  const old = await choice();
  const second = await giveOpening(studio, shot);
  const step: UndoStep = {
    ...{ kind: 'pick', sceneId: shot.scene.id, item: { kind: 'opening', shotId: shot.id } },
    ...{ jobId: second.jobId, before: first.jobId, choiceId: old.id },
  };
  const picked = await undo(await giveActivity(shot, [step]));
  expect([picked.statusCode, picked.body]).toEqual([200, expect.anything()]);
  expect(await choice()).toMatchObject({ job_id: first.jobId, basis: old.basis });
  expect((await preview(shot)).opening?.number).toBe(1);
  const late = await undo(await giveActivity(shot, [step]));
  expect([late.statusCode, late.body]).toEqual([409, expect.stringContaining('又选过别的图')]);
});

test('更新之前提的、还在等批准的开场图：写明为什么不能批准，点了就作废，什么都不提交', async () => {
  const { shot } = await me.newReadyShot();
  const activityId = await giveActivity(shot, null);
  const key = shot.id;
  const { id } = await studio.db
    .insertInto('agent_approvals')
    .values({
      ...{ work_id: shot.work.id, activity_id: activityId, kind: 'submit', cents: 0 },
      requests: JSON.stringify([
        {
          url: `/api/scenes/${shot.scene.id}/pictures`,
          body: { requestId: crypto.randomUUID(), items: [], count: 1 },
          seen: {
            kind: 'pictures',
            sceneId: shot.scene.id,
            items: [{ key, name: '镜头 1 的开场图' }],
          },
        },
      ]),
      ...{ targets: [`picture:${shot.scene.id}:${key}`], items: '[]', details: '[]' },
      fingerprint: 'a'.repeat(64),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const read = async (): Promise<Approval> => (await me.send('GET', `/api/approvals/${id}`)).json();
  const { fingerprint, changes } = await read();
  expect(changes).toEqual(['镜头 1 的开场图：“舞台”去掉了，不再出空景和开场图']);
  const refused = await me.send('POST', `/api/approvals/${id}/approve`, { body: { fingerprint } });
  expect([refused.statusCode, refused.body]).toEqual([409, expect.stringContaining('舞台')]);
  expect((await read()).status).toBe('void');
});
