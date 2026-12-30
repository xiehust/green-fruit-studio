import type { ImageVendor } from '../image.ts';
import { imageTypeOf } from '../image-type.ts';
import type { ModelRuntime } from '../sand-ai/settings.ts';
import { SELF_HOSTED_H3_IMAGE } from '../self-hosted-h3-image.ts';
import { RejectedError, RetryLaterError } from '../video.ts';
import { toMultipart } from './files.ts';
import {
  askMachine,
  checkReady,
  describe,
  explainNotSent,
  isNotSent,
  type Machine,
} from './server.ts';
import { weightsOf } from './weights.ts';

/** 一张几秒到几十秒。它一次只画一张，几张一起交的要排队，刚启动的第一张也慢，所以等久一些。 */
const TIMEOUT_MS = 10 * 60_000;
/** 图写成 Base64 放在回答里，比文件大三分之一。2K 的 PNG 一般几 MB。 */
const ANSWER_MAX_BYTES = 128 * 1024 * 1024;
/** 没有任务编号，拿不到就是没有了。不收钱，所以不用标成状态不明让人去核对，再出一次就行。 */
const LOST = '没有编号，找不回来，也没有另外花钱，请再出一次';

const NOT_IMAGE = '机器上的模型不是 H3-Image，请核对地址：出图和出视频是两个服务，端口不一样';

/** 机器上不是出图的模型时，说明原因。认不出来的不拦。 */
function mismatch(names: readonly string[]): string | null {
  const found = weightsOf(names);
  return found === 'image' || found === null ? null : NOT_IMAGE;
}

export function judgeImage(names: readonly string[]): { ok: boolean; message: string } {
  if (mismatch(names)) return { ok: false, message: `能连上，但${NOT_IMAGE}` };
  return weightsOf(names) === 'image'
    ? { ok: true, message: '能连上，机器上有 H3-Image' }
    : { ok: true, message: '能连上，但从名称看不出是不是 H3-Image，出一张图就知道' };
}

/** 出图之前看看机器能不能用。不能用时抛出的错误都表示还没有交出去。 */
export const checkImageMachine = (runtime: ModelRuntime, machine: Machine) =>
  checkReady(runtime, machine, { mismatch });

/** 照着一到几张图画一张，POST /v1/images/edits。一次请求就有结果。 */
export function createSelfHostedImageVendor({
  runtime,
  timeoutMs = TIMEOUT_MS,
  ...machine
}: Machine & { runtime: ModelRuntime; timeoutMs?: number }): ImageVendor {
  return {
    model: SELF_HOSTED_H3_IMAGE.operations.sheet?.model ?? '',
    simulated: false,
    giveUpAfterMs: runtime.selfHosted.giveUpAfterMs.submit,
    async generate({ prompt, images, size, seed, onReady }) {
      if (!size) throw new RejectedError('没有写要画多大');
      const body = toMultipart(
        // 步数是固定的，也不收反向提示词，所以都不写。
        { prompt, size, seed: String(seed), response_format: 'b64_json' },
        // 先后就是提示词里的编号。
        images.map((image, index) => {
          const type = imageTypeOf(image);
          const blob = new Blob([new Uint8Array(image)], { type: `image/${type}` });
          return { field: 'image', name: `image-${index + 1}.${type}`, blob };
        }),
      );
      await checkImageMachine(runtime, machine);
      await onReady?.();
      const answer = await askMachine(runtime, machine, {
        ...{ method: 'POST', path: '/v1/images/edits', body },
        ...{ timeoutMs, maxBytes: ANSWER_MAX_BYTES },
      }).catch((error) => {
        if (isNotSent(error)) throw explainNotSent(error, machine.name);
        throw new RejectedError(`等机器画的时候断开了，或者等得太久，没有拿到图。${LOST}`);
      });
      if (answer.status === 429) throw new RetryLaterError(describe(answer));
      if (answer.status >= 500) throw new RejectedError(`${describe(answer)}，没有画出来`);
      if (!answer.ok) throw new RejectedError(describe(answer));
      const { data } = answer.body;
      const [made] = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
      if (typeof made?.b64_json !== 'string' || made.b64_json === '') {
        throw new RejectedError('机器说画好了，但是没有给图，请再出一次');
      }
      return { image: Buffer.from(made.b64_json, 'base64') };
    },
  };
}
