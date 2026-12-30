import type {
  ImageGeneration,
  ImageTarget,
  MinimaxSite,
  ModelSettings,
  PicturePurpose,
  Provider,
  Reference,
} from '@green-fruit/shared';
import { expect } from 'vitest';
import type { Studio } from './studio.ts';

type Client = Awaited<ReturnType<Studio['signedIn']>>;

/** 像主人在“模型”页一样，添加一个用服务器身份的 Bedrock，区域故意和图片的不同，并选它出图。 */
export async function chooseImages(
  client: Client,
  purposes: readonly PicturePurpose[] = ['look_image', 'location_image'],
): Promise<Provider> {
  const provider = await call<Provider>(client, 'POST', '/api/providers', {
    requestId: crypto.randomUUID(),
    name: `AWS ${crypto.randomUUID().slice(0, 8)}`,
    protocol: 'bedrock',
    auth: 'aws',
    region: 'us-east-1',
  });
  const settings = await call<ModelSettings>(client, 'GET', '/api/model-settings');
  await pickImages(client, settings, provider, purposes);
  return provider;
}

/** 添加 MiniMax，并选它出图。 */
export async function chooseMinimaxImages(
  client: Client,
  { site, key }: { site: MinimaxSite; key: string },
): Promise<Provider> {
  const provider = await call<Provider>(client, 'POST', '/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: 'MiniMax', protocol: 'minimax' },
    ...{ auth: 'bearer', region: site, key },
  });
  const settings = await call<ModelSettings>(client, 'GET', '/api/model-settings');
  await pickImages(client, settings, provider, ['look_image', 'location_image']);
  return provider;
}

async function pickImages(
  client: Client,
  { purposes: saved, imageModels }: ModelSettings,
  { id, protocol }: Provider,
  purposes: readonly PicturePurpose[],
) {
  const modelId = imageModels.find((model) => model.protocol === protocol)?.id;
  for (const purpose of purposes) {
    await call(client, 'PATCH', `/api/purposes/${purpose}`, {
      version: saved.find((one) => one.purpose === purpose)?.version,
      saveId: crypto.randomUUID(),
      image: { providerId: id, modelId },
    });
  }
}

export async function call<T>(
  client: Client,
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  body?: object,
): Promise<T> {
  const response = await client.send(method, url, body && { body });
  expect([url, response.statusCode, response.body]).toEqual([
    url,
    expect.toBeOneOf([200, 201]),
    expect.anything(),
  ]);
  return response.json();
}

const PATHS = { look: 'looks', location: 'locations' } as const;

/** 主人自己写的英文。 */
export const MANUAL = {
  description: 'young woman, (black hair:1.4)',
  layout: 'character sheet',
  finish: 'plain grey background',
  avoid: 'belt',
};

/** 整理提示词时模型回答的一样样东西。asked 是主人这一次要求改的。 */
export const parts = (...texts: string[]) =>
  texts.map((en) => ({ zh: `原文里的 ${en}`, en, asked: false }));
export const asked = (en: string) => ({ zh: `要求的 ${en}`, en, asked: true });
/** 整理一个造型时合格的回答。 */
export const WRITTEN = {
  realPerson: null as string | null,
  style: '',
  key: parts('young woman aged 20', '(black hair:1.4)', '(white shirt:1.4)'),
  rest: parts('small mole'),
  avoid: 'belt, text',
  assumedOrigin: true,
  figure: 'woman',
  outfit: 'skirt',
  hair: 'short',
};

/** 像界面一样给一个造型或地点出图，默认自动整理。try 开头的返回整个回答，用来看失败的结果。 */
export function imageClient(client: Client, { kind, id }: Pick<Reference, 'kind' | 'id'>) {
  const url = `/api/${PATHS[kind]}/${id}`;
  const read = () => call<ImageGeneration>(client, 'GET', `${url}/image-generation`);
  async function tryGenerate(changes: object = {}, target?: ImageTarget) {
    const { targets } = await read();
    const quote = targets.find((one) => one.target === target) ?? targets[0];
    return client.send('POST', `${url}/generated-images`, {
      body: {
        requestId: crypto.randomUUID(),
        fingerprint: quote?.fingerprint,
        target: quote?.target,
        manual: null,
        revise: null,
        carry: null,
        sheet: null,
        count: 1,
        ...changes,
      },
    });
  }
  async function generate(...args: Parameters<typeof tryGenerate>): Promise<ImageGeneration> {
    const response = await tryGenerate(...args);
    expect([response.statusCode, response.body]).toEqual([201, expect.anything()]);
    return response.json();
  }
  return {
    url,
    read,
    tryGenerate,
    generate,
    async tryRecolor(changes: object) {
      const { recolor, candidates } = await read();
      return client.send('POST', `${url}/recolored-images`, {
        body: {
          requestId: crypto.randomUUID(),
          fingerprint: recolor?.fingerprint,
          jobId: candidates[0]?.jobId,
          thing: 'hair',
          color: 'dark navy blue',
          count: 1,
          ...changes,
        },
      });
    },
    async tryWrite(changes: object = {}) {
      const { writer } = await read();
      return client.send('POST', `${url}/image-prompts`, {
        body: {
          requestId: crypto.randomUUID(),
          fingerprint: writer?.fingerprint ?? '0'.repeat(64),
          ...changes,
        },
      });
    },
    tryPlace: (jobId: string | undefined, slots: { purpose: string; replaces?: string }[]) =>
      client.send('POST', `${url}/chosen-images`, { body: { jobId, slots } }),
  };
}
