import type { LibraryMusic, Music, MusicPiece, MusicStudio, Provider } from '@green-fruit/shared';
import { expect } from 'vitest';
import { call } from './image-settings.ts';
import type { Studio } from './studio.ts';

type Client = Awaited<ReturnType<Studio['signedIn']>>;

export const LYRICS = '[主歌]\n晚风绕过窗台\n把信纸吹开\n\n[副歌]\n等你靠岸';
const NAMES = {
  self_hosted_yue2: '我的唱歌机器',
  self_hosted_stable_audio: '我的配乐机器',
} as const;
export const SONG_MODEL = 'self-hosted-yue2';
export const SCORE_MODEL = 'self-hosted-stable-audio';

/** 像主人在“模型”页一样，填上一台音乐机器的地址。 */
export const addMusicMachine = (
  client: Client,
  protocol: keyof typeof NAMES,
  baseUrl: string,
): Promise<Provider> =>
  call(client, 'POST', '/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: NAMES[protocol], protocol },
    ...{ auth: 'none', baseUrl },
  });

/** 像“音乐”页一样出歌、选用。try 开头的返回整个回答。 */
export function musicClient(client: Client, workId: string) {
  const url = `/api/works/${workId}/music`;
  const read = () => call<MusicStudio>(client, 'GET', url);
  const trySing = (changes: object = {}) =>
    client.send('POST', `${url}/pieces`, {
      body: {
        ...{ requestId: crypto.randomUUID(), makes: 'song', model: SONG_MODEL, cents: 0 },
        ...{ name: '信纸', lyrics: LYRICS, style: 'Mandarin, piano ballad, 72 BPM', count: 1 },
        ...changes,
      },
    });
  const tryCompose = (changes: object = {}) =>
    client.send('POST', `${url}/pieces`, {
      body: {
        ...{ requestId: crypto.randomUUID(), makes: 'score', model: SCORE_MODEL, cents: 0 },
        ...{ name: '紧张', description: 'tense low strings', seconds: 5, count: 1 },
        ...changes,
      },
    });
  const settled = async (): Promise<MusicStudio> => {
    const isBusy = ({ status }: { status: string }) =>
      ['queued', 'submitting', 'downloading'].includes(status);
    await expect
      .poll(
        async () => {
          const { pieces, musics } = await read();
          return (
            pieces.some(({ job }) => isBusy(job)) ||
            musics.some(({ partsJob }) => partsJob && isBusy(partsJob))
          );
        },
        { timeout: 40_000 },
      )
      .toBe(false);
    return read();
  };
  return {
    url,
    read,
    trySing,
    tryCompose,
    settled,
    choose: (piece: MusicPiece | undefined, name?: string) =>
      call<Music>(client, 'POST', `${url}/choices`, {
        jobId: piece?.job.id,
        ...(name ? { name } : {}),
      }),
    cancel: async (jobId: string | undefined) => {
      await call(client, 'POST', `/api/jobs/${jobId}/cancel`);
      return read();
    },
    remove: async (musicId: string) =>
      expect((await client.send('DELETE', `/api/musics/${musicId}`)).statusCode).toBe(204),
    tryParts: (music: Pick<LibraryMusic, 'id'> | undefined, changes: object = {}) =>
      client.send('POST', `/api/musics/${music?.id}/parts`, {
        body: { requestId: crypto.randomUUID(), ...changes },
      }),
    upload: async (bytes: Buffer, name = '自己的歌') => {
      const query = new URLSearchParams({ requestId: crypto.randomUUID(), name });
      const response = await client.send('POST', `/api/works/${workId}/musics?${query}`, {
        body: bytes,
        headers: { 'content-type': 'application/octet-stream' },
      });
      expect([response.statusCode, response.body]).toEqual([201, expect.anything()]);
      return response.json<Music>();
    },
  };
}
