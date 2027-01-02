/** 真实的视频模型：MAGI-2 和 MAGI-2.5 的官方接口，和自己部署的几种。会联网，只在服务器上用。 */
export {
  checkImageMachine,
  checkMusicMachine,
  checkReady,
  findKit,
  testSelfHosted,
} from '../self-hosted/index.ts';
export {
  accountOf,
  checkVideoModel,
  openMusicVendor,
  openVideoKey,
  openVideoVendor,
  type UnusableVendor,
  type VideoJobIdentity,
} from './open.ts';
export { downloadProblem, type ModelRuntime, modelRuntimeFromEnv } from './settings.ts';
export {
  type AssetCache,
  createSandAiVendor,
  readSandAiBalance,
  type SandAiLimits,
  type SandAiOptions,
} from './vendor.ts';
