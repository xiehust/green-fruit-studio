import { readdir } from 'node:fs/promises';
import type {
  Character,
  Episode,
  ImagePurpose,
  Reference,
  ReferenceKind,
  Scene,
  SegmentPreview,
  Shot,
  Work,
  WorkSettings,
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
  };
}

/** 有记录的文件必须都在磁盘上，而且大小一致。返回记录和文件的数量。 */
export async function expectRecordsHaveFiles(studio: Studio) {
  const files = new Set(await readdir(studio.mediaDirectory));
  const records = await studio.db.selectFrom('media_files').select(['id', 'byte_size']).execute();
  for (const record of records) {
    expect(files).toContain(record.id);
    const content = await studio.media.read(record.id);
    const chunks = await content?.toArray();
    expect(Buffer.concat(chunks ?? [])).toHaveLength(record.byte_size);
  }
  return { records: records.length, files: files.size };
}
