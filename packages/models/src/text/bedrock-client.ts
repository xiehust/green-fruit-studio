import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import type { LookupFunction } from 'node:net';
import {
  BedrockRuntimeClient,
  type BedrockRuntimeClientConfig,
  BedrockRuntimeServiceException,
} from '@aws-sdk/client-bedrock-runtime';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { NotConnectedError, type Resolve } from './connection.ts';
import { ReportedError } from './failures.ts';

const CONNECT_TIMEOUT_MS = 10_000;

/** 只在测试时用：换成假的服务器和假的身份。 */
export type BedrockOverrides = Pick<BedrockRuntimeClientConfig, 'endpoint' | 'credentials'>;

export interface BedrockOptions {
  region: string;
  /** Bedrock API 密钥。为 null 时用服务器自己的 AWS 身份。 */
  key: string | null;
  overrides?: BedrockOverrides | undefined;
  resolve?: Resolve | undefined;
}

/**
 * 连上 Bedrock Runtime 发一次请求，文字和图片都用它。地址由 SDK 按区域得出，只会是 AWS 的地址，所以不用
 * 另外检查。服务器环境变量里的 AWS_ENDPOINT_URL 之类的设置不起作用，否则密钥会发到别处。不自动重试。
 *
 * 供应商明确回答的错误抛出 ReportedError，确定没有连上抛出 NotConnectedError，其他原样抛出。
 */
export async function withBedrock<T>(
  { region, key, overrides = {}, resolve }: BedrockOptions,
  use: (client: BedrockRuntimeClient) => Promise<T>,
): Promise<T> {
  let connected = false;
  const agents = trackedAgents(() => {
    connected = true;
  }, resolve);
  const client = new BedrockRuntimeClient({
    region,
    ignoreConfiguredEndpointUrls: true,
    ...overrides,
    // 填了密钥就只用密钥，不再去找服务器的身份。
    ...(key ? { token: { token: key }, authSchemePreference: ['httpBearerAuth'] } : {}),
    maxAttempts: 1,
    requestHandler: new NodeHttpHandler({
      ...agents,
      connectionTimeout: CONNECT_TIMEOUT_MS,
      requestTimeout: 0,
      socketTimeout: 0,
    }),
  });
  try {
    return await use(client);
  } catch (error) {
    const reported = reportedError(error);
    if (reported) throw reported;
    if (!connected) throw new NotConnectedError('没有连上', { cause: error });
    throw error;
  } finally {
    client.destroy();
    agents.httpAgent.destroy();
    agents.httpsAgent.destroy();
  }
}

/** 记下有没有连上过。没有连上，就确定没有执行。 */
function trackedAgents(onConnected: () => void, resolve?: Resolve) {
  const options = resolve ? { lookup: resolve as LookupFunction } : {};
  const httpAgent = new HttpAgent(options);
  const httpsAgent = new HttpsAgent(options);
  const agents: [HttpAgent, string][] = [
    [httpAgent, 'connect'],
    [httpsAgent, 'secureConnect'],
  ];
  for (const [agent, event] of agents) {
    const create = agent.createConnection.bind(agent);
    agent.createConnection = (options, callback) => {
      const socket = create(options, callback);
      socket?.once(event, onConnected);
      return socket;
    };
  }
  return { httpAgent, httpsAgent };
}

function reportedError(error: unknown): ReportedError | null {
  if (error instanceof BedrockRuntimeServiceException) {
    return new ReportedError(error.$metadata.httpStatusCode ?? null, [error.name], error.message);
  }
  // 服务器上没有 AWS 身份，或者身份已经过期，请求还没有发出。
  if (
    error instanceof Error &&
    /^(CredentialsProviderError|TokenProviderError)$/.test(error.name)
  ) {
    return new ReportedError(null, ['CredentialsProviderError'], error.message);
  }
  return null;
}
