/** 真实的文字模型：连接、格式约束、密钥和保存的设置。会联网，只在服务器上用。 */
export { type AllowedHosts, checkBaseUrl, parseAllowedHosts } from './address.ts';
export type { BedrockOverrides } from './bedrock-client.ts';
export {
  type ClientOptions,
  createTextModel,
  type TextConnection,
  type TextModelOptions,
} from './create.ts';
export { type ProbeResult, probeTextModel } from './probe.ts';
export {
  createSecretBox,
  HOW_TO_MAKE_SECRETS_KEY,
  type SealedSecret,
  type SecretBox,
} from './secrets.ts';
export {
  connectionOf,
  describeKey,
  type KeyDestination,
  NO_KEY,
  type OpenedTextModel,
  openDefaultTextModel,
  openKey,
  openTextModel,
  recordObservation,
  sealKey,
  type TextRuntime,
  textCostCents,
  textRuntimeFromEnv,
} from './store.ts';
