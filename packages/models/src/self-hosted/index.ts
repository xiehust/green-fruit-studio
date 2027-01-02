import { isMusicProtocol, type SelfHostedProtocol, type VideoProtocol } from '@green-fruit/shared';
import { MUSIC_MODELS, type MusicModel } from '../music.ts';
import type { ModelRuntime } from '../sand-ai/settings.ts';
import { FASTH3_KIT, H3_KIT } from './h3.ts';
import { judgeImage } from './h3-image.ts';
import { MAGI_2_KIT } from './magi-2.ts';
import { testMusicMachine } from './music.ts';
import { type Machine, testMachine } from './server.ts';
import type { VideoKit } from './vendor.ts';

export { checkImageMachine, createSelfHostedImageVendor } from './h3-image.ts';
export { checkMusicMachine, createSelfHostedMusicVendor } from './music.ts';
export type { Machine } from './server.ts';
export { checkReady } from './server.ts';
export { createSelfHostedVendor } from './vendor.ts';

/** 自己部署的全部视频模型。要加一个：写好它的 VideoKit，加在这里和 registry.ts。 */
const KITS: Record<
  Extract<SelfHostedProtocol, VideoProtocol>,
  readonly [VideoKit, ...VideoKit[]]
> = {
  self_hosted_magi: [MAGI_2_KIT],
  self_hosted_h3: [FASTH3_KIT, H3_KIT],
};
export const findKit = (model: string): VideoKit | undefined =>
  Object.values(KITS)
    .flat()
    .find((kit) => kit.model === model);

/** 测试连接：连不连得上，准备好了没有，机器上是不是这种接口要的模型。不生成。 */
export const testSelfHosted = (
  runtime: ModelRuntime,
  protocol: SelfHostedProtocol,
  machine: Machine,
  signal?: AbortSignal,
) => {
  if (isMusicProtocol(protocol)) {
    const model = MUSIC_MODELS.find((one) => one.protocol === protocol) as MusicModel;
    return testMusicMachine(runtime, machine, model, signal);
  }
  const judge = protocol === 'self_hosted_h3_image' ? judgeImage : KITS[protocol][0].judge;
  return testMachine(runtime, machine, judge, signal);
};
