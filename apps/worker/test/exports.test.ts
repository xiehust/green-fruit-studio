import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectAudioVideo } from '@green-fruit/media';
import type { EpisodeExports, FinalExport, FinalView, Shot } from '@green-fruit/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { makeRecording } from '../../../test/support/recordings.ts';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startWorker, type Worker } from '../../../test/support/worker.ts';
import { openZip } from '../../../test/support/zip.ts';
import { cleanMedia } from '../../api/src/clean-media.ts';
import { expectRecordsHaveFiles, settingsClient } from '../../api/test/support.ts';

vi.setConfig({ testTimeout: 90_000 });
let studio: Studio;
let me: ReturnType<typeof settingsClient>;
let worker: Worker | null = null;
beforeEach(async () => {
  studio = await startStudio();
  me = settingsClient(await studio.signedIn('owner', 'admin'));
});
afterEach(async () => {
  await worker?.stop();
  worker = null;
  await studio.stop();
});
const start = async () => {
  worker = await startWorker(studio);
};

/** 一集几个镜头，配音和视频都做好，每个都选用。返回第一个镜头。 */
async function film(count: number, texts: string[] = ['你来了。']) {
  const { episode, scene, shot, character, look } = await me.newReadyShot({ texts });
  const shots = [shot];
  for (let index = 1; index < count; index += 1) {
    const cast = [{ characterId: character.id, lookId: look.id }];
    shots.push(await me.saveShot(await me.newShot(scene.id), { cast, action: `第 ${index} 个` }));
  }
  // 要能真的解码的文件，所以由真的后台来做。
  const maker = await startWorker(studio, { stepMs: 20 });
  await me.speak(shot.id);
  await idle();
  for (const one of shots) await me.submitVideo(await me.readShot(one.id));
  await idle();
  await maker.stop();
  for (const one of shots) await select(one);
  return { episode, shots };
}
/** 全部任务都做完了。 */
const idle = () =>
  expect
    .poll(
      async () => {
        const rows = await studio.db.selectFrom('jobs').select('status').execute();
        return rows.every(({ status }) => status === 'succeeded');
      },
      { timeout: 60_000 },
    )
    .toBe(true);
async function select(shot: Shot) {
  const { candidates, selection } = await me.shotJobs(shot.id);
  const body = { jobId: candidates[0]?.jobId, replaces: selection?.jobId ?? null };
  const response = await me.send('POST', `/api/segments/${shot.segment.id}/selection`, { body });
  expect(response.statusCode, response.body).toBeLessThan(300);
}
const view = async (episodeId: string): Promise<FinalView> =>
  (await me.send('GET', `/api/episodes/${episodeId}/final`)).json();
const submit = async (episodeId: string, input: object = {}) =>
  me.send('POST', `/api/episodes/${episodeId}/exports`, {
    body: {
      ...{ requestId: crypto.randomUUID(), kind: 'video' },
      fingerprint: (await view(episodeId)).fingerprint,
      ...input,
    },
  });
async function exportOf(episodeId: string): Promise<{ id: string }> {
  const response = await submit(episodeId);
  expect(response.statusCode, response.body).toBe(201);
  return response.json();
}
const list = async (episodeId: string): Promise<EpisodeExports> => {
  const response = await me.send('GET', `/api/episodes/${episodeId}/exports`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
};
async function until(
  episodeId: string,
  id: string,
  isReady: (one: FinalExport) => boolean,
): Promise<FinalExport> {
  let found: FinalExport | undefined;
  await expect
    .poll(
      async () => {
        found = (await list(episodeId)).exports.find((one) => one.id === id);
        return found !== undefined && isReady(found);
      },
      { timeout: 60_000, interval: 100 },
    )
    .toBe(true);
  return found as FinalExport;
}
const has = (status: FinalExport['status']) => (one: FinalExport) => {
  if (one.status !== status) expect(['queued', 'running']).toContain(one.status);
  return one.status === status;
};
/** 先记下做好了，再删目录，所以要等一下。 */
const workspaces = () =>
  readdir(join(studio.media.localPath(crypto.randomUUID()), '../.exports')).catch(() => []);

test('导出一集：大小、长度都对，能下载；之后改过的写明哪里不一样；删掉之后文件也没有了', async () => {
  const { episode, shots } = await film(2);
  const { cut, timeline } = await view(episode.id);
  const query = new URLSearchParams({ requestId: crypto.randomUUID(), name: '雨夜' });
  const music = await me.send('POST', `/api/works/${timeline.workId}/musics?${query}`, {
    body: await makeRecording({ format: 'mp3', seconds: 12 }),
    headers: { 'content-type': 'application/octet-stream' },
  });
  const [picture] = timeline.shots.map((one) => one.picture);
  if (picture?.kind !== 'video') throw new Error('没有视频');
  const save = (version: number, changes: object) =>
    me.send('PATCH', `/api/episodes/${episode.id}/final-cut`, {
      body: { version, saveId: crypto.randomUUID(), ...changes },
    });
  const trim = { shotId: shots[0]?.id, jobId: picture.jobId, headMs: 0, tailMs: 1000 };
  const saved = await save(cut.version, {
    shots: [{ ...trim, ownSound: false }],
    music: {
      ...{ musicId: music.json().id, fromMs: 1000, volume: 50, ducks: true, fadesOut: true },
    },
    fadesIn: true,
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const { id } = await exportOf(episode.id);
  const waiting = await list(episode.id);
  expect(waiting.workerRunning).toBe(false);
  expect(waiting.space.freeBytes).toBeGreaterThan(waiting.space.neededBytes.video);
  expect(waiting.exports).toMatchObject([{ id, status: 'queued', file: null, changes: [] }]);
  // 途中要用的，清理和删音乐都不会动。
  const later = new Date(Date.now() + 48 * 60 * 60 * 1000);
  await cleanMedia(studio.db, studio.media, { remove: true, now: later });

  await start();
  const done = await until(episode.id, id, has('succeeded'));
  expect(done).toMatchObject({
    ...{ progress: 1, durationMs: 9000, changes: [], problem: '' },
    shots: [
      { number: 1, candidate: 1, note: '模拟的画面' },
      { number: 2, candidate: 1, note: '模拟的画面' },
    ],
  });
  await expect.poll(workspaces).toEqual([]);
  const file = await studio.db
    .selectFrom('media_files')
    .select(['width', 'height', 'duration_ms', 'content_type'])
    .where('id', '=', done.file?.mediaId ?? '')
    .executeTakeFirst();
  expect(file).toMatchObject({ width: 1080, height: 1920, content_type: 'video/mp4' });
  expect(Math.abs((file?.duration_ms ?? 0) - 9000)).toBeLessThan(100);

  const download = await me.send('GET', `/api/exports/${id}/download`);
  expect(download.statusCode).toBe(200);
  expect(download.rawPayload.length).toBe(done.file?.byteSize);
  const name = decodeURIComponent(
    /filename\*=UTF-8''(.+)$/.exec(String(download.headers['content-disposition']))?.[1] ?? '',
  );
  expect(name).toMatch(/^.+ 第1集 \d{8}-\d{4}\.mp4$/);
  expect((await studio.browser().send('GET', `/api/exports/${id}/download`)).statusCode).toBe(401);

  await save(saved.json().version, { music: null, labeled: false });
  await me.saveShot(await me.readShot(shots[1]?.id ?? ''), { durationMs: 4000 });
  expect((await list(episode.id)).exports[0]?.changes).toEqual([
    '裁切或长短变了：镜头 2',
    '背景音乐变了',
    '“AI 生成”的标识变了',
  ]);
  await cleanMedia(studio.db, studio.media, { remove: true, now: later });
  await expectRecordsHaveFiles(studio);
  expect((await me.send('DELETE', `/api/exports/${id}`)).statusCode).toBe(204);
  expect((await list(episode.id)).exports).toEqual([]);
  expect((await me.send('GET', `/api/media/${done.file?.mediaId}`)).statusCode).toBe(404);
  await expectRecordsHaveFiles(studio);
});

test('素材包：镜头裁好、统一好，没有声音；每句配音和整集的声音都对得上；有字幕、原片和说明', async () => {
  const { episode, shots } = await film(2);
  const { cut, timeline } = await view(episode.id);
  const [first] = timeline.shots;
  if (first?.picture.kind !== 'video') throw new Error('没有视频');
  const query = new URLSearchParams({ requestId: crypto.randomUUID(), name: '../雨夜.mp3' });
  const music = await me.send('POST', `/api/works/${timeline.workId}/musics?${query}`, {
    body: await makeRecording({ format: 'mp3', seconds: 4 }),
    headers: { 'content-type': 'application/octet-stream' },
  });
  const saved = await me.send('PATCH', `/api/episodes/${episode.id}/final-cut`, {
    body: {
      ...{ version: cut.version, saveId: crypto.randomUUID() },
      shots: [
        {
          ...{ shotId: shots[0]?.id, jobId: first.picture.jobId, headMs: 0, tailMs: 1000 },
          ownSound: false,
        },
      ],
      // 画面上不显示字幕，素材包里也要有。
      captions: { ...cut.captions, shown: false },
      music: {
        ...{ musicId: music.json().id, fromMs: 1000, volume: 50 },
        ducks: true,
        fadesOut: true,
      },
    },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const response = await submit(episode.id, { kind: 'pack' });
  expect(response.statusCode, response.body).toBe(201);
  const { id } = response.json();
  // 上次断在存配音的途中：只写了一半的要重做，不能放进去。
  const directory = await studio.media.openWorkspace(id);
  for (const name of ['voice-0.wav', 'voices.wav', 'pack.zip', 'piece-0.mp4']) {
    await writeFile(join(directory, name), '半截');
  }
  await start();
  const done = await until(episode.id, id, has('succeeded'));
  expect(done).toMatchObject({ kind: 'pack', changes: [], problem: '' });
  await expect.poll(workspaces).toEqual([]);

  const download = await me.send('GET', `/api/exports/${id}/download`);
  expect(download.headers['content-type']).toBe('application/zip');
  expect(decodeURIComponent(String(download.headers['content-disposition']))).toMatch(
    /第1集 素材包 \d{8}-\d{4}\.zip/,
  );
  const files = await openZip(download.rawPayload);
  const [one, two] = timeline.shots.map(({ number }) => number);
  const [line] = first.lines;
  expect([...files.keys()]).toEqual([
    '说明.txt',
    `镜头/01 镜头${one}.mp4`,
    `镜头/02 镜头${two}.mp4`,
    '整集声音（没有音乐）.wav',
    '整集音乐.wav',
    '字幕.srt',
    `配音/01 镜头${one} ${line?.character} 你来了。.wav`,
    `原片/镜头${one} 候选1.mp4`,
    `原片/镜头${two} 候选1.mp4`,
    '原片/音乐 雨夜.wav',
  ]);
  expect(files.get('说明.txt')?.toString()).toContain(`${line?.character}：你来了。`);
  expect(files.get('字幕.srt')?.toString()).toContain('00:00:00,300 --> ');

  const unpacked = await mkdtemp(join(tmpdir(), 'green-fruit-pack-'));
  try {
    const save = async (name: string) => {
      const path = join(unpacked, crypto.randomUUID());
      await writeFile(path, files.get(name) ?? '');
      return path;
    };
    const clip = await inspectAudioVideo(await save(`镜头/01 镜头${one}.mp4`), 4000, '裁好的');
    expect(clip).toMatchObject({ width: 1080, height: 1920, durationMs: 4000 });
    for (const name of ['整集声音（没有音乐）.wav', '整集音乐.wav']) {
      expect(await inspectAudioVideo(await save(name))).toMatchObject({ durationMs: 9000 });
    }
    const voice = await save(`配音/01 镜头${one} ${line?.character} 你来了。.wav`);
    expect((await inspectAudioVideo(voice)).durationMs).toBeGreaterThan(500);
    // 配音放在整集里的那一刻，和单独的那一个是同一段。
    const whole = files.get('整集声音（没有音乐）.wav') ?? Buffer.alloc(0);
    const loudest = (bytes: Buffer, fromMs: number, toMs: number) => {
      let peak = 0;
      const start = bytes.indexOf('data') + 8;
      for (let at = fromMs * 48; at < toMs * 48; at += 1) {
        peak = Math.max(peak, Math.abs(bytes.readInt16LE(start + at * 4)));
      }
      return peak;
    };
    const { startMs = 0, endMs = 0 } = line ?? {};
    expect(loudest(whole, 0, startMs - 20)).toBeLessThan(50);
    expect(loudest(whole, startMs, endMs)).toBeGreaterThan(1000);
    expect(loudest(whole, endMs + 200, 8900)).toBeLessThan(50);
  } finally {
    await rm(unpacked, { recursive: true, force: true });
  }
  // 同一个编号换一种，不当成同一次。
  const requestId = crypto.randomUUID();
  expect((await submit(episode.id, { requestId, kind: 'pack' })).statusCode).toBe(201);
  expect((await submit(episode.id, { requestId, kind: 'video' })).json().error).toBe(
    'request_reused',
  );
});

test('强行结束之后接着做：做好的小段不重做，最后和没有中断过的一样长', async () => {
  const { episode } = await film(4);
  const { id } = await exportOf(episode.id);
  await start();
  const directory = join(studio.media.localPath(id), '../.exports', id);
  const isMade = async (name: string) =>
    (await stat(join(directory, name)).catch(() => null))?.mtimeMs;
  await expect.poll(() => isMade('piece-0.mp4'), { timeout: 30_000, interval: 10 }).toBeTruthy();
  await worker?.kill();
  const middle = (await list(episode.id)).exports[0];
  if (middle?.status === 'succeeded') return;
  expect(middle?.status).toBe('running');
  // 断电之后，名字对的也可能只写进去一半，要重编。
  const half = join(directory, 'piece-0.mp4');
  await writeFile(half, (await readFile(half)).subarray(0, 2000));

  await start();
  await expect.poll(() => isMade('piece-3.mp4'), { timeout: 30_000, interval: 10 }).toBeTruthy();
  const done = await until(episode.id, id, has('succeeded'));
  expect(done.durationMs).toBe(20_000);
  await expect.poll(workspaces).toEqual([]);
});

test('取消：还没有开始的当场取消，正在做的很快停下，做到一半的文件都删掉；正在做的不能删', async () => {
  const { episode } = await film(4);
  const first = await exportOf(episode.id);
  const second = await exportOf(episode.id);
  expect((await me.send('POST', `/api/exports/${second.id}/cancel`)).statusCode).toBe(204);
  expect((await list(episode.id)).exports[0]).toMatchObject({ status: 'cancelled' });
  await start();
  await until(episode.id, first.id, ({ status }) => status === 'running');
  expect((await me.send('DELETE', `/api/exports/${first.id}`)).statusCode).toBe(409);
  expect((await me.send('POST', `/api/exports/${first.id}/cancel`)).statusCode).toBe(204);
  const asked = Date.now();
  await until(episode.id, first.id, ({ status }) => status !== 'running');
  expect(Date.now() - asked).toBeLessThan(5000);
  const { exports } = await list(episode.id);
  expect(exports.map(({ status }) => status)).toEqual(['cancelled', 'cancelled']);
  await expect.poll(workspaces).toEqual([]);
  expect(await studio.db.selectFrom('export_files').selectAll().execute()).toEqual([]);
  for (const { id } of [first, second]) {
    expect((await me.send('DELETE', `/api/exports/${id}`)).statusCode).toBe(204);
  }
});

test('文件坏了、只剩一截、不见了：写明是哪个镜头还是音乐、怎么办，不带服务器上的路径，后面的照样做', async () => {
  const { episode, shots } = await film(2);
  const { timeline, cut } = await view(episode.id);
  const query = new URLSearchParams({ requestId: crypto.randomUUID(), name: '雨夜' });
  const music = await me.send('POST', `/api/works/${timeline.workId}/musics?${query}`, {
    body: await makeRecording(),
    headers: { 'content-type': 'application/octet-stream' },
  });
  const saved = await me.send('PATCH', `/api/episodes/${episode.id}/final-cut`, {
    body: {
      ...{ version: cut.version, saveId: crypto.randomUUID() },
      music: {
        ...{ musicId: music.json().id, fromMs: 0, volume: 50 },
        ...{ ducks: true, fadesOut: true },
      },
    },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const second = timeline.shots.find(({ shotId }) => shotId === shots[1]?.id);
  if (second?.picture.kind !== 'video') throw new Error('没有视频');
  const { number } = second;
  const voice = timeline.shots.flatMap(({ lines }) => lines)[0]?.speech?.mediaId ?? '';
  await start();

  /** 把一个文件弄坏，导出一次，再换回来，返回写了什么。 */
  const spoil = async (mediaId: string, change: (bytes: Buffer) => Buffer | null) => {
    const path = studio.media.localPath(mediaId);
    const bytes = await readFile(path);
    await rm(path);
    const changed = change(bytes);
    if (changed) await writeFile(path, changed);
    const { id } = await exportOf(episode.id);
    const { problem } = await until(episode.id, id, has('failed'));
    await rm(path, { force: true });
    await writeFile(path, bytes);
    expect(problem).not.toContain('/');
    return problem;
  };
  const video = second.picture.mediaId;
  expect(await spoil(video, (bytes) => Buffer.alloc(bytes.length, '坏'))).toContain(
    `镜头 ${number} 的视频读不出来，可能坏了。请到分镜页换一个候选`,
  );
  // 只剩一截的照样放得出来，所以要先查。
  expect(await spoil(video, (bytes) => bytes.subarray(0, bytes.length / 2))).toContain(
    `镜头 ${number} 的视频文件不完整`,
  );
  expect(await spoil(video, () => null)).toContain(`镜头 ${number} 的视频文件不见了`);
  expect(await spoil(voice, () => null)).toContain('镜头 1 有一段声音的文件不见了');
  expect(await spoil(music.json().mediaId, () => null)).toContain('背景音乐的文件不见了');
  await until(episode.id, (await exportOf(episode.id)).id, has('succeeded'));
});

test('FFmpeg 自己坏了：不怪镜头，也不让人重新生成', async () => {
  const { episode } = await film(1);
  const { id } = await exportOf(episode.id);
  const directory = await mkdtemp(join(tmpdir(), 'green-fruit-ffmpeg-'));
  try {
    // 启动时只看版本，看不出来。
    const script = '#!/bin/sh\n[ "$1" = -version ] && exit 0\necho 坏了 >&2\nexit 1\n';
    await writeFile(join(directory, 'ffmpeg'), script, { mode: 0o755 });
    worker = await startWorker(studio, { env: { PATH: `${directory}:${process.env.PATH}` } });
    const { problem } = await until(episode.id, id, has('failed'));
    expect(problem).toContain('FFmpeg 用不了，和镜头没有关系');
    expect(problem).not.toContain('镜头 1');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('要先登录；内容变了不导出；同一个请求只有一份；没有这一集、没有镜头时说明', async () => {
  const { episode } = await film(1);
  const stranger = studio.browser();
  const id = crypto.randomUUID();
  for (const [method, url] of [
    ['GET', `/api/episodes/${episode.id}/exports`],
    ['POST', `/api/episodes/${episode.id}/exports`],
    ['POST', `/api/exports/${id}/cancel`],
    ['DELETE', `/api/exports/${id}`],
  ] as const) {
    expect((await stranger.send(method, url, { body: {} })).statusCode, url).toBe(401);
  }
  const stale = await submit(episode.id, { fingerprint: '以前看的' });
  expect([stale.statusCode, stale.json().error]).toEqual([409, 'quote_changed']);
  const requestId = crypto.randomUUID();
  const both = await Promise.all([
    submit(episode.id, { requestId }),
    submit(episode.id, { requestId }),
  ]);
  expect(new Set(both.map((one) => one.json().id)).size).toBe(1);
  expect((await list(episode.id)).exports).toHaveLength(1);
  const other = await film(1);
  expect((await submit(other.episode.id, { requestId })).statusCode).toBe(409);
  expect((await me.send('GET', `/api/episodes/${id}/exports`)).statusCode).toBe(404);
  expect((await me.send('POST', `/api/exports/${id}/cancel`)).statusCode).toBe(404);
  expect((await me.send('GET', `/api/exports/${id}/download`)).statusCode).toBe(404);
});
