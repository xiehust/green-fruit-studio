import {
  type ContentBlockDelta,
  ConverseStreamCommand,
  type ConverseStreamCommandInput,
  type ConverseStreamOutput,
} from '@aws-sdk/client-bedrock-runtime';
import { type BedrockOverrides, withBedrock } from './bedrock-client.ts';
import type { Resolve } from './connection.ts';
import { portableSchema } from './json.ts';
import { type Call, count, type Protocol, type Reply } from './protocol.ts';

/** Amazon Bedrock Runtime 的 ConverseStream：同一种写法能用上面的所有对话模型。 */
export function bedrockProtocol(
  { region, model, key }: { region: string; model: string; key: string | null },
  overrides: BedrockOverrides = {},
  resolve?: Resolve,
): Protocol {
  return {
    levels: ['json_schema', 'prompt'],
    send: (call) =>
      withBedrock({ region, key, overrides, resolve }, async (client) => {
        const response = await client.send(new ConverseStreamCommand(requestInput(call, model)), {
          abortSignal: call.signal,
        });
        call.reply.requestId = response.$metadata.requestId ?? null;
        for await (const event of response.stream ?? []) {
          call.onBytes(JSON.stringify(event).length);
          readEvent(event, call);
        }
      }),
  };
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
