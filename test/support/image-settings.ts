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

/** 像主人在“模型”页一样，添加 MiniMax，并选它出图。不给密钥的，只报价和提交，不会真的联系它。 */
export async function chooseImages(
  client: Client,
  {
    site = 'cn',
    key = 'sk-minimax-test-only',
    purposes = ['look_image', 'location_image'],
  }: { site?: MinimaxSite; key?: string; purposes?: readonly PicturePurpose[] } = {},
): Promise<Provider> {
  const provider = await call<Provider>(client, 'POST', '/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: 'MiniMax', protocol: 'minimax' },
    ...{ auth: 'bearer', region: site, key },
  });
  await pickForImages(client, provider, purposes);
  return provider;
}

/** 添加自己部署的 H3-Image，并选它出图。 */
export async function chooseOwnImages(
  client: Client,
  baseUrl: string,
  purposes: readonly PicturePurpose[] = ['look_image', 'location_image'],
): Promise<Provider> {
  const provider = await call<Provider>(client, 'POST', '/api/providers', {
    ...{ requestId: crypto.randomUUID(), name: '我的图片机器', protocol: 'self_hosted_h3_image' },
    ...{ auth: 'none', baseUrl },
  });
  await pickForImages(client, provider, purposes);
  return provider;
}

async function pickForImages(
  client: Client,
  provider: Provider,
  purposes: readonly PicturePurpose[],
) {
  const settings = await call<ModelSettings>(client, 'GET', '/api/model-settings');
  const model = settings.imageModels.find(({ protocol }) => protocol === provider.protocol);
  for (const purpose of purposes) {
    await call(client, 'PATCH', `/api/purposes/${purpose}`, {
      version: settings.purposes.find((one) => one.purpose === purpose)?.version,
      saveId: crypto.randomUUID(),
      image: { providerId: provider.id, modelId: model?.id },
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

/** 主人自己改过的提示词。 */
export const MANUAL = {
  description: '二十岁的女生，黑色长发',
  layout: '画一张角色三视图',
  finish: '纯浅灰色背景',
  avoid: '腰带',
};

/** 像界面一样给一个造型或地点出图。try 开头的返回整个回答，用来看失败的结果。 */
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
          thing: '头发',
          color: '深蓝',
          count: 1,
          ...changes,
        },
      });
    },
    pickSheet: (sheet: object | null) => client.send('POST', `${url}/sheet`, { body: { sheet } }),
    tryPlace: (jobId: string | undefined, slots: { purpose: string; replaces?: string }[]) =>
      client.send('POST', `${url}/chosen-images`, { body: { jobId, slots } }),
  };
}
