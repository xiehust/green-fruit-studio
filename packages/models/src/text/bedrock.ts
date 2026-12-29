import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import type { LookupFunction } from 'node:net';
import {
  BedrockRuntimeClient,
  type BedrockRuntimeClientConfig,
  BedrockRuntimeServiceException,
  type ContentBlockDelta,
  ConverseStreamCommand,
  type ConverseStreamCommandInput,
  type ConverseStreamOutput,
} from '@aws-sdk/client-bedrock-runtime';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { NotConnectedError, type Resolve } from './connection.ts';
import { ReportedError } from './failures.ts';
import { portableSchema } from './json.ts';
import { type Call, count, type Protocol, type Reply } from './protocol.ts';

const CONNECT_TIMEOUT_MS = 10_000;

/** 只在测试时用：换成假的服务器和假的身份。 */
export type BedrockOverrides = Pick<BedrockRuntimeClientConfig, 'endpoint' | 'credentials'>;

/**
 * Amazon Bedrock Runtime 的 ConverseStream：同一种写法能用上面的所有对话模型。
 * 地址由 SDK 按区域得出，只会是 AWS 的地址，所以不用另外检查。服务器环境变量里的 AWS_ENDPOINT_URL
 * 之类的设置不起作用，否则密钥会发到别处。
 */
export function bedrockProtocol(
  { region, model, key }: { region: string; model: string; key: string | null },
  overrides: BedrockOverrides = {},
  resolve?: Resolve,
): Protocol {
  return {
    levels: ['json_schema', 'prompt'],
    async send(call) {
      let connected = false;
      const onConnected = () => {
        connected = true;
      };
      const agents = trackedAgents(onConnected, resolve);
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
        const response = await client.send(new ConverseStreamCommand(requestInput(call, model)), {
          abortSignal: call.signal,
        });
        call.reply.requestId = response.$metadata.requestId ?? null;
        for await (const event of response.stream ?? []) {
          call.onBytes(JSON.stringify(event).length);
          readEvent(event, call);
        }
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
    },
  };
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

function requestInput(call: Call, model: string): ConverseStreamCommandInput {
  return {
    modelId: model,
    system: [{ text: call.system }],
    messages: [{ role: 'user', content: [{ text: call.user }] }],
    inferenceConfig: { maxTokens: call.maxOutputTokens },
    ...(call.level === 'json_schema'
      ? {
          outputConfig: {
            textFormat: {
              type: 'json_schema',
              structure: {
                jsonSchema: {
                  name: call.schema.name,
                  schema: JSON.stringify(portableSchema(call.schema.json)),
                },
              },
            },
          },
        }
      : {}),
  };
}

function readEvent(event: ConverseStreamOutput, call: Call): void {
  const { reply } = call;
  if (event.messageStart) reply.started = true;
  else if (event.contentBlockDelta) readDelta(event.contentBlockDelta.delta, call);
  else if (event.messageStop) reply.finish = readFinish(event.messageStop.stopReason ?? '');
  else if (event.metadata?.usage) {
    const { usage } = event.metadata;
    const fresh = count(usage.inputTokens);
    const outputTokens = count(usage.outputTokens);
    if (fresh === null || outputTokens === null) return;
    // inputTokens 不包括缓存的部分，要加起来。
    const cached = usage.cacheReadInputTokens ?? 0;
    reply.usage = {
      inputTokens: fresh + cached + (usage.cacheWriteInputTokens ?? 0),
      outputTokens,
      cachedInputTokens: cached,
    };
  } else {
    // SDK 一般会把流里的错误直接抛出，这里以防没有。
    const problem = Object.values(event).find((one) => one instanceof Error);
    if (problem) throw problem;
  }
}

function readDelta(delta: ContentBlockDelta | undefined, call: Call): void {
  if (delta?.text) call.onText(delta.text);
  else call.onContent();
}

function readFinish(reason: string): Reply['finish'] {
  switch (reason) {
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'truncated';
    case 'refusal':
    case 'content_filtered':
    case 'guardrail_intervened':
      return 'refused';
    case 'malformed_model_output':
      return 'schema_not_matched';
    case 'end_turn':
    case 'stop_sequence':
      return 'complete';
    default:
      return 'stopped';
  }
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
