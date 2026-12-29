# 文字模型接口调研：OpenAI 兼容、Anthropic Messages、Amazon Bedrock

所有链接的读取日期都是 **2026-12-29**，只用官方文档。

**没有实测。** 没有调用任何真实接口，实现只用照文档写的假服务器测试过。标记和 [MiniMax 调研](minimax-api.md)相同：不加标记的是文档写明的，【推断】是从文档推出来的，【没查到】是文档没有写。

## 结论

1. **三种接口都用流式。** 长输出不会因为一次等太久而超时，也能显示进度。
2. **Bedrock 用 ConverseStream，不用 InvokeModel。** 见[为什么用 Converse](#为什么用-converse)。
3. **格式约束不能只看“没有报错”。** DeepSeek 的 Anthropic 接口写明 `output_config` 只支持 `effort` [D3]，MiniMax 写明有的模型会忽略 `response_format` [M2]：它们不报错，只是不起作用。所以测试连接时要看输出是不是真的符合格式，并且每一级都在提示词里写明格式。
4. **请求里不带 `temperature`、`thinking` 和工具。** Claude 的新模型收到前两种会报错，也不能强制使用工具；不带时，新旧模型都能用。
5. **不自动重试。** 官方 SDK 默认会重试两次 [A3]，我们关掉了：中途断开的请求可能已经扣费，要不要再来一次由人决定。
6. **Anthropic SDK 1.x 默认用 `Authorization: Bearer` 发送密钥**，不再用 `x-api-key` [A6]。兼容服务两种都有，所以由主人选，我们自己写请求头。

## 三种接口对照

|              | OpenAI 兼容                                                            | Anthropic Messages                                                                       | Bedrock ConverseStream                                                                   |
| ------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 请求         | `POST {地址}/chat/completions` [O1]                                    | `POST {地址}/v1/messages` [A1]                                                           | `POST /model/{模型编号}/converse-stream` [B1]                                            |
| 鉴权         | `Authorization: Bearer`                                                | `x-api-key` 或 `Authorization: Bearer`，另加 `anthropic-version`                         | AWS 签名，或 `Authorization: Bearer` 加 Bedrock API 密钥 [B2]                            |
| 流式格式     | SSE，每段是 `choices[0].delta`，以 `data: [DONE]` 结束 [O1]            | SSE，`message_start` → 内容块 → `message_delta` → `message_stop`，中间可能有 `ping` [A1] | AWS 二进制事件流，`messageStart` → `contentBlockDelta` → `messageStop` → `metadata` [B1] |
| JSON Schema  | `response_format.type: json_schema`，可以要求 `strict` [O2]            | `output_config.format` [A2]                                                              | `outputConfig.textFormat`，格式要写成字符串 [B3]                                         |
| JSON 模式    | `response_format.type: json_object`，提示词里必须出现 JSON [O2]        | 没有                                                                                     | 没有，`textFormat` 只有 `json_schema` 一种 [B4]                                          |
| 输出上限     | `max_completion_tokens`；`max_tokens` 已弃用，新的推理模型不接受 [O1]  | `max_tokens`，必填                                                                       | `inferenceConfig.maxTokens`                                                              |
| 用量         | 要带 `stream_options.include_usage`，在最后一段；输入包括缓存部分 [O1] | 开头给输入，`message_delta` 给累计值；`input_tokens` 不包括缓存部分 [A1]                 | 在 `metadata` 里；缓存读写另列在 `cacheReadInputTokens` 和 `cacheWriteInputTokens` [B5]  |
| 写完了       | `stop`                                                                 | `end_turn`、`stop_sequence`                                                              | `end_turn`、`stop_sequence`                                                              |
| 超过上限     | `length`                                                               | `max_tokens`、`model_context_window_exceeded`                                            | `max_tokens`、`model_context_window_exceeded`                                            |
| 拒绝回答     | `delta.refusal`，或 `content_filter`                                   | `refusal`                                                                                | `content_filtered`、`guardrail_intervened` [B6]                                          |
| 写不出合格的 | 【没查到】                                                             | `schema_enforcement_failed`                                                              | HTTP 400，只能从错误信息的文字认出来 [B7]                                                |
| 请求编号     | 响应头 `x-request-id`                                                  | 响应头 `request-id`                                                                      | 响应头 `x-amzn-requestid`                                                                |

只有认识的停止原因才算写完，不认识的一律当成没写完。

我们返回的 `inputTokens` 统一为**全部输入，包括缓存部分**。

## 错误码

| 我们的分类        | OpenAI [O3]                                                          | Anthropic [A3]                                       | Bedrock [B8]                                                            |
| ----------------- | -------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------- |
| `unauthorized`    | 401、403                                                             | 401、403                                             | 403 `AccessDeniedException`，或者找不到身份                             |
| `model_not_found` | 404 `model_not_found`                                                | 404 `not_found_error`                                | 404 `ResourceNotFoundException`；编号写错，或没有用推理配置编号时是 400 |
| `rate_limited`    | 429、503                                                             | 429、529                                             | 429 `ThrottlingException`、`ModelNotReadyException`，503                |
| `rejected`        | 400、422、413；429 里余额和额度不足的几种（`insufficient_quota` 等） | 400、402、413；429 里 `enforced_spend_limit_reached` | 400 `ValidationException`                                               |
| `interrupted`     | 500，或开始回答之后出错                                              | 500、504，或开始回答之后出错                         | 500、408 `ModelTimeoutException`、424 `ModelErrorException`             |

- **状态码是 4xx，不等于模型没有运行。** AWS 写明 424 是“处理模型时出错” [B1]；Groq 写明，生成的内容不符合格式时返回 400，信息是 `Generated JSON does not match the expected schema` [G1]；错误编号 `json_validate_failed`【没查到】官方说明，也按这种情况处理。这些都归为 `interrupted`，不自动再发。能认出来的只有这几种，认不出的 400 仍然当成没有执行。
- 只有 400、404、415、422 和 501 才可能是不支持这一级格式约束，才会换一级再发。405、413 这类明确没有运行的归为 `rejected`；409 这类说不准的归为 `interrupted`。
- 余额不足也可能用 429 返回，但等多久都没有用，所以单独认出来，提示充值。
- 500 类错误文档没有写有没有扣费，按“可能已经扣费”处理。【推断】
- 供应商的错误原文一律不显示，只显示状态码和错误编号，因为里面可能有请求头。
- `schema_enforcement_failed` 可能照样收费 [A2]，Bedrock 上对应的 400 也按可能已经扣费提示。

## 格式约束怎样降级

先用 JSON Schema；对方返回 400 之类“没有接受请求”的错误时，换成 JSON 模式，再换成只在提示词里要求。这类错误发生在模型运行之前，不花钱。能用的那一级记在模型上，下次直接用。

- **各家支持的 JSON Schema 不同。** Anthropic 不接受 `oneOf`、数值范围、`maxItems` 和 `minItems` 大于 1，每个对象都要写 `additionalProperties: false` [A4]。Bedrock 类似，旧模型还最多只能有 12 个可选字段、16 处“可以是 null” [B3]。OpenAI 的严格模式要求每个字段都必填 [O2]。所以统一改成都接受的写法，去掉的限制写进说明文字，由我们自己核对。
- **格式里的字段最好都必填**，没有值时用 `null`。
- **第一次使用一种格式要先编译**：Anthropic 最长 180 秒 [A4]，Bedrock 约 90 秒，建议至少等 120 秒 [B3]。所以“没有动静”的上限定为 5 分钟，测试连接时为 150 秒。
- **Anthropic 和 Bedrock 上写不出合格内容时不降级**，因为这不是不支持，再试一次可能就好 [A2] [B7]。

## 为什么用 Converse

- **一种写法能用所有对话模型**：文档写明 Converse 对所有支持对话的模型都一样 [B1]。InvokeModel 要按每家模型各自的格式写请求、读回答，单是格式约束就有 `output_config.format` 和 `response_format` 两种写法 [B3]。主人要能用 Bedrock 上的任何模型，用 InvokeModel 就要为每家写一遍。
- 格式约束、停止原因和用量都有统一的字段。
- 代价：Claude 的少数新功能只有 InvokeModel 支持，例如对话中途的系统消息 [A5]。拆剧本用不到。
- Converse 没有统一的自动缓存写法，要写 `cachePoint`，而且只有部分模型支持 [B9]。为了不让其他模型报错，**现在没有要求缓存**，同一段说明重复发送时按原价算。
- 模型编号：在多数区域，新的 Claude 要用推理配置编号（例如以 `global.` 开头），直接用模型编号会返回 400 [A5]。

## Claude 近一年的变化

这些都影响请求怎么写，凭以前的经验容易写错：

- Opus 4.7 以后的模型不接受 `temperature`、`top_p` 和 `top_k`；新版接口（`2026-10-21`）对所有模型都不接受 [A6]。
- Claude 5.5 和 5.6 的大多数模型不能关掉思考，也不接受强制指定工具，所以不能再靠“强制调用工具”得到 JSON [A7]。思考算在 `max_tokens` 里，上限太小时，正文还没写就到头了。
- `refusal` 和 `schema_enforcement_failed` 都是 HTTP 200，要看停止原因。
- 接口版本我们固定用 `2023-06-01`：没有用到新版的功能，而兼容服务的文档只写了旧版 [L2]，Bedrock 上的旧模型也不接受新版 [A5]。
- 官方接口可以在拒绝时自动换另一个模型回答（`fallbacks`）。没有用，因为设计里写明不悄悄换模型。

## 兼容服务和官方的差别

| 服务                     | 要注意的                                                                                                                                                                                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DeepSeek，OpenAI 接口    | `response_format` 只有 `text` 和 `json_object`；写不出 JSON 时内容可能全是空格，却仍然是 `stop`；用量在最后一段内容里，不另发一段；多出 `insufficient_system_resource` 和 `aborted` 两种中断 [D1]。排队时一直发 `: keep-alive`，10 分钟没有开始就断开 [D2] |
| DeepSeek，Anthropic 接口 | 两种鉴权都行，忽略 `anthropic-version` 和 `cache_control`；`output_config` 只支持 `effort`；等待超时时会发一段没有事件名的错误再断开 [D3]                                                                                                                  |
| MiniMax，OpenAI 接口     | 没有 `json_schema`；`json_object` 只有 MiniMax-M4 支持，其他模型会忽略；用 `max_completion_tokens` [M2]。出错时编号在 `base_resp` 里，例如 2049 是密钥无效、2022 是没有这个模型、1008 是余额不足 [M3]                                                      |
| MiniMax，Anthropic 接口  | 地址是 `https://api.minimax.cn/anthropic`，两种鉴权都行；`output_config` 只写了 `effort`，没有写格式约束；思考算在输出上限里 [M1]                                                                                                                          |
| vLLM                     | 支持 `json_schema` [V1]；0.12 起去掉了以前的 `guided_json` 等写法 [V1]；也有 `/v1/messages` [V2]，它支不支持 `output_config.format`【没查到】                                                                                                              |
| Ollama                   | 本机地址是 `http://localhost:11434/v1`，密钥随便填，会被忽略；`max_tokens` 和 `max_completion_tokens` 都支持 [L1]。云端服务目前不支持按格式输出 [L3]。Anthropic 接口列出了 `output_config`，但只说明了 `effort` [L2]                                       |
| LiteLLM                  | 转接到别家，支持 `json_schema`，但取决于后面的模型 [T1]；`/v1/messages` 用 `x-api-key` [T2]；后面的服务返回了认不出的错误时，一律变成 500 [T3]                                                                                                             |

由此决定的做法：

- 输出上限的字段：地址是 OpenAI 或 Azure OpenAI 时用 `max_completion_tokens`，其他用 `max_tokens`；对方说不认识时换另一个，并记住。
- 有的服务不理会 `stream`，直接返回整个回答，也照样能用。
- 以冒号开头的保持连接内容不算新内容：完全没有动静时等 5 分钟，只有保持连接内容时最多等 15 分钟。
- 有的模型把思考写在正文开头的 `<think>` 里，取 JSON 之前去掉。

## 接真实模型时要验证

1. 主人的每个模型各做一次“测试连接”，核对得到的格式约束级别和上面写的是否一致。
2. 用真实剧本拆一段，核对用量和供应商账单是否对得上，特别是缓存部分和思考部分。
3. 中途取消一次，看账单有没有扣费。
4. 用 Bedrock 时，核对身份只需要 `bedrock:InvokeModelWithResponseStream` 权限。

## 来源

| 编号 | 内容                                        |
| ---- | ------------------------------------------- |
| [O1] | OpenAI：Chat Completions 接口               |
| [O2] | OpenAI：按格式输出                          |
| [O3] | OpenAI：错误码                              |
| [A1] | Anthropic：流式输出                         |
| [A2] | Anthropic：按格式输出                       |
| [A3] | Anthropic：错误和重试                       |
| [A4] | Anthropic：格式的规则和限制                 |
| [A5] | Anthropic：在 `bedrock-runtime` 上用 Claude |
| [A6] | Anthropic：迁移到接口版本 `2026-10-21`      |
| [A7] | Anthropic：各模型的思考设置                 |
| [B1] | AWS：ConverseStream                         |
| [B2] | AWS：使用 Bedrock API 密钥                  |
| [B3] | AWS：按格式输出                             |
| [B4] | AWS：OutputFormat                           |
| [B5] | AWS：TokenUsage                             |
| [B6] | AWS：MessageStopEvent                       |
| [B7] | AWS：Claude 按格式输出                      |
| [B8] | AWS：错误码                                 |
| [B9] | AWS：提示词缓存                             |
| [D1] | DeepSeek：对话补全                          |
| [D2] | DeepSeek：限速和保持连接                    |
| [D3] | DeepSeek：Anthropic 接口                    |
| [M1] | MiniMax：Anthropic 接口                     |
| [M2] | MiniMax：OpenAI 接口                        |
| [M3] | MiniMax：错误码                             |
| [V1] | vLLM：按格式输出                            |
| [V2] | vLLM：在线服务                              |
| [L1] | Ollama：OpenAI 接口                         |
| [L2] | Ollama：Anthropic 接口                      |
| [L3] | Ollama：按格式输出                          |
| [T1] | LiteLLM：JSON 模式                          |
| [T2] | LiteLLM：`/v1/messages`                     |
| [T3] | LiteLLM：错误对照                           |

[O1]: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
[O2]: https://developers.openai.com/api/docs/guides/structured-outputs
[O3]: https://developers.openai.com/api/docs/guides/error-codes
[A1]: https://platform.claude.com/docs/en/build-with-claude/streaming
[A2]: https://platform.claude.com/docs/en/build-with-claude/structured-outputs
[A3]: https://platform.claude.com/docs/en/api/errors
[A4]: https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules
[A5]: https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy
[A6]: https://platform.claude.com/docs/en/api/migration-2026-10-21
[A7]: https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration
[B1]: https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_ConverseStream.html
[B2]: https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys-use.html
[B3]: https://docs.aws.amazon.com/bedrock/latest/userguide/structured-output.html
[B4]: https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_OutputFormat.html
[B5]: https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_TokenUsage.html
[B6]: https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_MessageStopEvent.html
[B7]: https://docs.aws.amazon.com/bedrock/latest/userguide/claude-messages-structured-outputs.html
[B8]: https://docs.aws.amazon.com/bedrock/latest/userguide/troubleshooting-api-error-codes.html
[B9]: https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html
[D1]: https://api-docs.deepseek.com/api/create-chat-completion
[D2]: https://api-docs.deepseek.com/quick_start/rate_limit
[D3]: https://api-docs.deepseek.com/guides/anthropic_api
[M1]: https://platform.minimax.cn/docs/api-reference/text-anthropic-api
[M2]: https://platform.minimax.cn/docs/api-reference/text-openai-api
[M3]: https://platform.minimax.cn/docs/api-reference/errorcode
[V1]: https://docs.vllm.ai/en/latest/features/structured_outputs/
[V2]: https://docs.vllm.ai/en/latest/serving/online_serving/
[L1]: https://docs.ollama.com/api/openai-compatibility
[L2]: https://docs.ollama.com/api/anthropic-compatibility
[L3]: https://docs.ollama.com/capabilities/structured-outputs
[T1]: https://docs.litellm.ai/docs/completion/json_mode
[T2]: https://docs.litellm.ai/docs/anthropic_unified
[T3]: https://docs.litellm.ai/docs/exception_mapping
[G1]: https://console.groq.com/docs/structured-outputs
