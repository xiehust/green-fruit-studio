import type { ModelSettings, Provider, TextModelSettings } from '@green-fruit/shared';
import { expect } from 'vitest';
import type { Studio } from './studio.ts';

type Client = Awaited<ReturnType<Studio['signedIn']>>;
const PRICES = { inputPerMillionCents: 1_000_000, outputPerMillionCents: 1_000_000 };

/** 像主人在“模型”页一样，填好一个不需要密钥的供应商和模型，并选它来拆剧本。 */
export async function chooseTextModel(
  client: Client,
  {
    baseUrl,
    prices = PRICES,
  }: {
    baseUrl: string;
    /** 默认每百万 token 一万元，这样几千个 token 也看得出花费。null 是没有填。 */
    prices?: Record<keyof typeof PRICES, number | null>;
  },
): Promise<TextModelSettings> {
  const send = async <T>(method: 'GET' | 'POST' | 'PATCH', url: string, body?: object) => {
    const response = await client.send(method, url, body && { body });
    expect([url, response.statusCode, response.body]).toEqual([
      url,
      expect.toBeOneOf([200, 201]),
      expect.anything(),
    ]);
    return response.json() as T;
  };
  const provider = await send<Provider>('POST', '/api/providers', {
    requestId: crypto.randomUUID(),
    name: `假供应商 ${crypto.randomUUID().slice(0, 8)}`,
    protocol: 'openai',
    auth: 'none',
    baseUrl,
  });
  const model = await send<TextModelSettings>('POST', `/api/providers/${provider.id}/models`, {
    requestId: crypto.randomUUID(),
    name: 'fake-model',
    ...prices,
  });
  const { purposes } = await send<ModelSettings>('GET', '/api/model-settings');
  await send('PATCH', '/api/purposes/split_script', {
    version: purposes[0]?.version,
    saveId: crypto.randomUUID(),
    modelId: model.id,
  });
  return model;
}
