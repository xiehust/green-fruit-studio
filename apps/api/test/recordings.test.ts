import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Shot, ShotJobs } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { makeRecording } from '../../../test/support/recordings.ts';
import { ORIGIN, type Studio, startStudio } from '../../../test/support/studio.ts';
import { completeJobs, expectRecordsHaveFiles, settingsClient } from './support.ts';

let studio: Studio;
let me: ReturnType<typeof settingsClient>;
beforeEach(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(() => studio.stop());

const lineOf = async (shot: Shot) => (await me.shotJobs(shot.id)).lines[0] as ShotJobs['lines'][0];
async function upload(
  shot: Shot,
  bytes: Buffer,
  { requestId = crypto.randomUUID() as string, fingerprint = '' } = {},
) {
  const line = await lineOf(shot);
  const query = new URLSearchParams({ requestId, fingerprint: fingerprint || line.fingerprint });
  return me.send('POST', `/api/lines/${line.lineId}/recordings?${query}`, {
    body: bytes,
    headers: { 'content-type': 'application/octet-stream' },
  });
}
const saveText = async (shot: Shot, text: string) => {
  const latest = await me.readShot(shot.id);
  return me.saveShot(latest, { lines: latest.lines.map((line) => ({ ...line, text })) });
};

test('上传录音：没有预算也行，是一个成功的配音候选，不花钱，能用来生成视频', async () => {
  const { shot } = await me.newReadyShot({ budgetCents: null, texts: ['你来了。'] });
  expect((await upload(shot, await makeRecording({ format: 'm4a' }))).statusCode).toBe(204);
  const { lines, jobs, spending } = await me.shotJobs(shot.id);
  expect(lines[0]).toMatchObject({ pending: false, selection: null });
  expect(lines[0]?.takes).toMatchObject([
    { uploaded: true, simulated: false, costCents: 0, voice: '自己上传的录音', expired: false },
  ]);
  expect(lines[0]?.currentId).toBe(lines[0]?.takes[0]?.jobId);
  expect(jobs).toMatchObject([
    { status: 'succeeded', uploaded: true, costCents: 0, costState: 'settled', text: '你来了。' },
  ]);
  expect(jobs[0]?.events).toMatchObject([{ by: 'owner' }]);
  expect(spending.real).toEqual({ reservedCents: 0, settledCents: 0 });
  expect((await me.preview(shot)).problems).toEqual([]);
  const media = await me.send('GET', `/api/media/${lines[0]?.take?.mediaId}`);
  expect([media.statusCode, media.headers['content-type']]).toEqual([200, 'audio/wav']);
  await expectRecordsHaveFiles(studio);
});

test('重复的请求只有一个候选，也不再处理一遍', async () => {
  const { shot } = await me.newReadyShot({ texts: ['你来了。'] });
  const requestId = crypto.randomUUID();
  const bytes = await makeRecording();
  const { fingerprint } = await lineOf(shot);
  const both = await Promise.all([1, 2].map(() => upload(shot, bytes, { requestId, fingerprint })));
  expect(both.map(({ statusCode }) => statusCode)).toEqual([204, 204]);
  // 已经上传成功，之后台词又改了，重试仍然算成功。
  await saveText(shot, '你终于来了。');
  expect((await upload(shot, bytes, { requestId, fingerprint })).statusCode).toBe(204);
  expect((await lineOf(shot)).takes).toHaveLength(1);
});

test('台词改了就标为可能过期，确认后能继续用；换音色不影响录音', async () => {
  const { shot, character } = await me.newReadyShot({ texts: ['你来了。'] });
  await upload(shot, await makeRecording());
  await me.submitVideo(shot);
  await completeJobs(studio);
  const patchVoice = async (voiceId: string | null) => {
    const { version } = (await me.send('GET', `/api/characters/${character.id}`)).json();
    const body = { version, saveId: crypto.randomUUID(), voiceId };
    expect((await me.send('PATCH', `/api/characters/${character.id}`, { body })).statusCode).toBe(
      200,
    );
  };
  await patchVoice(null);
  expect((await lineOf(shot)).takes[0]?.expired).toBe(false);
  expect((await me.shotJobs(shot.id)).candidates[0]?.expired).toBe(false);

  await saveText(shot, '你终于来了。');
  const { lines, candidates } = await me.shotJobs(shot.id);
  expect(lines[0]?.takes[0]?.changes.map(({ what }) => what)).toEqual(['台词改了']);
  // 只说改了台词，不说成音色也换了。
  expect(candidates[0]?.changes.map(({ what }) => what).join()).not.toContain('音色');
  await me.send('POST', `/api/jobs/${candidates[0]?.jobId}/accept-changes`, {
    body: { fingerprint: candidates[0]?.changesFingerprint },
  });
  // 用的是录音，之后换角色的音色和它没有关系，不用再确认一次。
  await patchVoice('simulated:young-woman-calm');
  expect((await me.shotJobs(shot.id)).candidates[0]?.expired).toBe(false);
  expect(lines[0]?.take).toBeNull();
  const [take] = lines[0]?.takes ?? [];
  await me.send('POST', `/api/jobs/${take?.jobId}/accept-changes`, {
    body: { fingerprint: take?.changesFingerprint },
  });
  expect((await lineOf(shot)).take).not.toBeNull();
});

test('选用过生成的配音时，上传的不会自动换上，要自己选；换上后视频可能过期', async () => {
  const { shot } = await me.newReadyShot({ texts: ['你来了。'] });
  await me.speak(shot.id);
  await completeJobs(studio);
  await me.submitVideo(shot);
  await completeJobs(studio);
  const before = await lineOf(shot);
  const select = (jobId: string | undefined, replaces: string | null) =>
    me.send('POST', `/api/lines/${before.lineId}/selection`, { body: { jobId, replaces } });
  const generated = before.takes[0]?.jobId ?? null;
  await select(generated ?? undefined, null);
  await upload(shot, await makeRecording());
  const after = await lineOf(shot);
  expect(after.currentId).toBe(generated);
  expect((await select(after.takes[0]?.jobId, generated)).statusCode).toBe(204);
  expect((await lineOf(shot)).takes[0]?.uploaded).toBe(true);
  expect((await me.shotJobs(shot.id)).candidates[0]?.expired).toBe(true);
});

test('没看过最新的、文件不对、太大、这句台词不在了，都不收，也不留下文件', async () => {
  const { shot } = await me.newReadyShot({ texts: ['你来了。'] });
  const { files } = await expectRecordsHaveFiles(studio);
  const { fingerprint, lineId } = await lineOf(shot);
  await saveText(shot, '你终于来了。');
  const stale = await upload(shot, await makeRecording(), { fingerprint });
  expect([stale.statusCode, stale.json().error]).toEqual([409, 'quote_changed']);
  const wrong = await upload(shot, Buffer.from('不是录音'));
  expect([wrong.statusCode, wrong.json().error]).toEqual([400, 'unsuitable_recording']);
  expect(wrong.json().message).toContain('WAV、MP3 或 M4A');
  expect((await upload(shot, Buffer.alloc(30 * 1024 * 1024 + 1))).statusCode).toBe(413);
  const query = `requestId=${crypto.randomUUID()}&fingerprint=${fingerprint}`;
  const asJson = await me.send('POST', `/api/lines/${lineId}/recordings?${query}`, { body: {} });
  expect(asJson.statusCode).toBe(400);
  await me.saveShot(await me.readShot(shot.id), { lines: [] });
  const gone = await me.send('POST', `/api/lines/${lineId}/recordings?${query}`, {
    body: await makeRecording(),
    headers: { 'content-type': 'application/octet-stream' },
  });
  expect(gone.statusCode).toBe(409);
  expect((await expectRecordsHaveFiles(studio)).files).toBe(files);
  // 转换时用的临时文件也不留下。
  expect(await readdir(join(studio.mediaDirectory, '.tmp'))).toEqual([]);
});

test('没有登录、来自别的网站时不能上传', async () => {
  const { shot } = await me.newReadyShot({ texts: ['你来了。'] });
  const { lineId, fingerprint } = await lineOf(shot);
  const url = `/api/lines/${lineId}/recordings?requestId=${crypto.randomUUID()}&fingerprint=${fingerprint}`;
  const headers = { 'content-type': 'application/octet-stream' };
  const payload = await makeRecording();
  const post = (more: object, cookies = {}) =>
    studio.app.inject({ method: 'POST', url, headers: { ...headers, ...more }, cookies, payload });
  expect((await post({ origin: ORIGIN })).statusCode).toBe(401);
  const crossSite = await post({ origin: 'https://evil.example' }, Object.fromEntries(me.cookies));
  expect(crossSite.statusCode).toBe(403);
  expect((await lineOf(shot)).takes).toEqual([]);
});
