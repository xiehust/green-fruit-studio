import { readdir } from 'node:fs/promises';
import { transitions } from '@green-fruit/jobs';
import { readImageAsset } from '@green-fruit/models';
import {
  type Character,
  type Episode,
  estimateSpeechMs,
  type ImagePurpose,
  type Job,
  type JobStatus,
  type Reference,
  type ReferenceKind,
  type Scenario,
  type Scene,
  type SegmentPreview,
  type Shot,
  type ShotJobs,
  type Work,
  type WorkSettings,
} from '@green-fruit/shared';
import { expect } from 'vitest';
import { makeImage } from '../../../test/support/images.ts';
import type { Studio } from '../../../test/support/studio.ts';

type Client = Awaited<ReturnType<Studio['signedIn']>>;
const PATHS = { look: 'looks', location: 'locations' } as const;

/** 修改时提交的内容。每次调用都是一次新的保存。 */
export const change = (version: number, changes: object) => ({
  version,
  saveId: crypto.randomUUID(),
  ...changes,
});

/** 像界面一样操作角色、地点和镜头。默认每一步都要成功；要看失败的结果，用 try 开头的。 */
export function settingsClient(client: Client) {
  async function create<T>(url: string, body: object): Promise<T> {
    const response = await client.send('POST', url, {
      body: { requestId: crypto.randomUUID(), ...body },
    });
    expect([response.statusCode, response.body]).toEqual([201, expect.anything()]);
    return response.json();
  }
  const newWork = () =>
    create<Work>('/api/works', {
      name: '青果',
      aspectRatio: '9:16',
      styleType: 'anime',
      styleDescription: '二维赛璐璐',
    });
  const newCharacter = (workId: string, name = '阿栀') =>
    create<Character>(`/api/works/${workId}/characters`, { name, appearance: '左眼下有一颗痣' });
  const newLook = (characterId: string, name = '校服') =>
    create<Reference>(`/api/characters/${characterId}/looks`, { name, description: '白衬衫' });
  const newLocation = (workId: string, name = '旧站台') =>
    create<Reference>(`/api/works/${workId}/locations`, { name, description: '雨后，长椅生锈' });

  const urlOf = ({ kind, id }: { kind: ReferenceKind; id: string }) => `/api/${PATHS[kind]}/${id}`;

  async function tryUpload(
    target: { kind: ReferenceKind; id: string },
    purpose: ImagePurpose,
    {
      bytes,
      replaces,
      requestId = crypto.randomUUID(),
    }: { bytes?: Buffer; replaces?: string | undefined; requestId?: string } = {},
  ) {
    const query = new URLSearchParams({ requestId, purpose, ...(replaces ? { replaces } : {}) });
    return client.send('POST', `${urlOf(target)}/images?${query}`, {
      body: bytes ?? (await makeImage()),
      headers: { 'content-type': 'application/octet-stream' },
    });
  }
  async function upload(...args: Parameters<typeof tryUpload>): Promise<Reference> {
    const response = await tryUpload(...args);
    expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
    return response.json();
  }

  const read = async <T extends Reference>(target: T): Promise<Reference> =>
    (await client.send('GET', urlOf(target))).json();

  /** 确认“看到的”这些内容。 */
  const tryApprove = (seen: Reference, changes: object = {}) =>
    client.send('POST', `${urlOf(seen)}/approvals`, {
      body: {
        version: seen.version,
        ...(seen.character ? { characterVersion: seen.character.version } : {}),
        imageIds: seen.images.map((image) => image.id),
        ...changes,
      },
    });
  async function approve(seen: Reference): Promise<Reference> {
    const response = await tryApprove(seen);
    expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
    return response.json();
  }

  /** 传好全部必需图片，可以定稿的造型。 */
  async function readyLook(characterId: string, name?: string): Promise<Reference> {
    const look = await newLook(characterId, name);
    await upload(look, 'front');
    await upload(look, 'side');
    return upload(look, 'face');
  }

  const newEpisode = (workId: string, title = '') =>
    create<Episode>(`/api/works/${workId}/episodes`, { title });
  const newScene = (episodeId: string, locationId: string, time = '') =>
    create<Scene>(`/api/episodes/${episodeId}/scenes`, { locationId, time });
  const newShot = (sceneId: string) => create<Shot>(`/api/scenes/${sceneId}/shots`, {});
  const readShot = async (id: string): Promise<Shot> =>
    (await client.send('GET', `/api/shots/${id}`)).json();
  const readEpisode = async (id: string): Promise<Episode> =>
    (await client.send('GET', `/api/episodes/${id}`)).json();
  const trySaveShot = (seen: Shot, changes: object) =>
    client.send('PATCH', `/api/shots/${seen.id}`, { body: change(seen.version, changes) });
  async function saveShot(seen: Shot, changes: object): Promise<Shot> {
    const response = await trySaveShot(seen, changes);
    expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
    return response.json();
  }
  const preview = async (shot: Shot): Promise<SegmentPreview> =>
    (await client.send('GET', `/api/segments/${shot.segment.id}/preview`)).json();

  const post = async <T>(url: string, body: object = {}): Promise<T> => {
    const response = await client.send('POST', url, { body });
    expect([response.statusCode, response.body]).toEqual([
      expect.toBeOneOf([200, 201]),
      expect.anything(),
    ]);
    return response.json();
  };
  const shotJobs = async (shotId: string): Promise<ShotJobs> =>
    (await client.send('GET', `/api/shots/${shotId}/jobs`)).json();
  const readJob = async (id: string): Promise<Job> =>
    (await client.send('GET', `/api/jobs/${id}`)).json();

  /** 为这个镜头的全部台词提交配音。 */
  async function trySpeak(shotId: string, scenario: Scenario = 'success') {
    const { lines } = await shotJobs(shotId);
    return client.send('POST', `/api/shots/${shotId}/speech`, {
      body: {
        requestId: crypto.randomUUID(),
        lines: lines.map(({ lineId, fingerprint }) => ({ lineId, fingerprint })),
        scenario,
      },
    });
  }
  async function speak(...args: Parameters<typeof trySpeak>): Promise<ShotJobs> {
    const response = await trySpeak(...args);
    expect([response.statusCode, response.body]).toEqual([201, expect.anything()]);
    return response.json();
  }
  /** 按现在的报价提交视频。 */
  async function trySubmitVideo(shot: Shot, scenario: Scenario = 'success') {
    const { quote } = await preview(shot);
    return client.send('POST', `/api/segments/${shot.segment.id}/videos`, {
      body: {
        requestId: crypto.randomUUID(),
        fingerprint: quote?.fingerprint ?? '0'.repeat(64),
        scenario,
      },
    });
  }
  async function submitVideo(...args: Parameters<typeof trySubmitVideo>): Promise<Job> {
    const response = await trySubmitVideo(...args);
    expect([response.statusCode, response.body]).toEqual([201, expect.anything()]);
    return response.json();
  }

  /** 角色和地点都已定稿、选好音色、设好预算的镜头，可以直接提交。默认没有台词。 */
  async function newReadyShot({
    budgetCents = 100_000,
    texts = [],
  }: {
    budgetCents?: number | null;
    texts?: string[];
  } = {}) {
    const story = await newStory();
    if (budgetCents !== null) await setBudget(story.work.id, budgetCents);
    const character = await newCharacter(story.work.id);
    await client.send('PATCH', `/api/characters/${character.id}`, {
      body: change(1, { voiceId: 'simulated:young-woman-calm' }),
    });
    const look = await approve(await readyLook(character.id));
    const location = await approve(await upload(story.location, 'wide'));
    const shot = await saveShot(story.shot, {
      cast: [{ characterId: character.id, lookId: look.id }],
      action: '抬头',
      lines: texts.map((text) => ({
        id: crypto.randomUUID(),
        characterId: character.id,
        text,
        tone: '',
        offscreen: false,
      })),
    });
    return { ...story, character, look, location, shot };
  }
  /** 只有管理员能改预算，所以要用管理员登录的客户端。 */
  async function setBudget(workId: string, budgetLimitCents: number | null) {
    const { version } = (await client.send('GET', `/api/works/${workId}`)).json<Work>();
    const response = await client.send('PATCH', `/api/works/${workId}`, {
      body: change(version, { budgetLimitCents }),
    });
    expect([response.statusCode, response.body]).toEqual([200, expect.anything()]);
  }

  /** 一部作品，里面有一集、一场和一个空镜头。 */
  async function newStory() {
    const work = await newWork();
    const location = await newLocation(work.id);
    const episode = await newEpisode(work.id, '重逢');
    const scene = await newScene(episode.id, location.id, '雨夜');
    return { work, location, episode, scene, shot: await newShot(scene.id) };
  }

  const overview = async (workId: string): Promise<WorkSettings> =>
    (await client.send('GET', `/api/works/${workId}/settings`)).json();

  return {
    ...client,
    urlOf,
    newWork,
    newCharacter,
    newLook,
    newLocation,
    readyLook,
    tryUpload,
    upload,
    read,
    tryApprove,
    approve,
    overview,
    newEpisode,
    newScene,
    newShot,
    newStory,
    readShot,
    readEpisode,
    trySaveShot,
    saveShot,
    preview,
    post,
    shotJobs,
    readJob,
    trySpeak,
    speak,
    trySubmitVideo,
    submitVideo,
    newReadyShot,
    setBudget,
  };
}

/** 媒体目录里的文件，不包括临时目录和小图。 */
export const mediaFiles = async (studio: Studio) =>
  (await readdir(studio.mediaDirectory)).filter((name) => !name.startsWith('.'));

/** 有记录的文件必须都在磁盘上，而且大小一致。返回记录和文件的数量。 */
export async function expectRecordsHaveFiles(studio: Studio) {
  const files = new Set(await mediaFiles(studio));
  const records = await studio.db.selectFrom('media_files').select(['id', 'byte_size']).execute();
  for (const record of records) {
    expect(files).toContain(record.id);
    const content = await studio.media.read(record.id);
    const chunks = await content?.toArray();
    expect(Buffer.concat(chunks ?? [])).toHaveLength(record.byte_size);
  }
  return { records: records.length, files: files.size };
}

/**
 * 让排队中的任务都成功，不启动后台进程。走的是真实的状态变化，只有文件内容是假的，
 * 真实的执行由 apps/worker 的测试负责。
 */
export async function completeJobs({ db, media }: Studio) {
  const jobs = await db
    .selectFrom('jobs')
    .selectAll()
    .where('status', '=', 'queued')
    .where('kind', 'in', ['speech', 'video'])
    .orderBy('created_at')
    .execute();
  for (const { id, kind, input, estimated_cents: cents } of jobs) {
    const mediaId = crypto.randomUUID();
    const bytes = Buffer.from(`假的${kind}`);
    await media.write(mediaId, bytes);
    const file = { mediaId, byteSize: bytes.length };
    const at = (status: JobStatus, provider_job_id: string | null) => ({
      id,
      status,
      provider_job_id,
    });
    await transitions.startSubmitting(db, id);
    if (kind === 'speech') {
      const durationMs = estimateSpeechMs((input as { text: string }).text);
      const audio = { contentType: 'audio/wav', durationMs, width: null, height: null } as const;
      await transitions.receiveResult(db, id, bytes, cents);
      await transitions.saveResult(db, at('downloading', null), { ...file, ...audio });
      continue;
    }
    const video = { contentType: 'video/mp4', durationMs: 5000, width: 768, height: 1366 } as const;
    const number = `test-${id}`;
    await transitions.saveProviderJobId(db, id, number);
    await transitions.startDownloading(db, at('submitted', number), cents);
    await transitions.saveResult(db, at('downloading', number), { ...file, ...video });
  }
}

/** 不启动后台进程，让排队中的图都出好。走真实的状态变化，图是真的底图。 */
export async function completeImages(studio: Studio) {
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
