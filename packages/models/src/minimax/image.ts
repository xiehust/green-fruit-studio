import type { MinimaxSite } from '@green-fruit/shared';
import { type ImageVendor, NoImageError } from '../image.ts';
import type { ModelRuntime } from '../sand-ai/settings.ts';
import { RejectedError } from '../video.ts';
import { askMinimax, OUTPUT_BLOCKED } from './api.ts';
import { H3_IMAGE, imageCents } from './image-model.ts';

/** 官方最长画 10 分钟，断开了也照样画、照样收费，所以要等够。 */
const TIMEOUT_MS = 620_000;
/** 图写成 Base64 放在回答里，比文件大三分之一。2K 的 PNG 一般几 MB。 */
const ANSWER_MAX_BYTES = 128 * 1024 * 1024;

export interface MinimaxImageOptions {
  runtime: Pick<ModelRuntime, 'minimax' | 'allowedHosts' | 'resolve'>;
  site: MinimaxSite;
  key: string;
  timeoutMs?: number;
}

/** 照着 1 到几张图画一张，POST /v1/images/edits。依据见 docs/research/minimax-api.md 的“图片”。 */
export function createMinimaxImageVendor(options: MinimaxImageOptions): ImageVendor {
  const { runtime, site, key, timeoutMs = TIMEOUT_MS } = options;
  return {
    model: H3_IMAGE,
    simulated: false,
    async generate({ prompt, images, size }) {
      if (!size) throw new RejectedError('没有写要画多大');
      const { body, code } = await askMinimax(
        runtime,
        { site, key },
        {
          method: 'POST',
          path: '/v1/images/edits',
          timeoutMs,
          maxBytes: ANSWER_MAX_BYTES,
          body: {
            model: H3_IMAGE,
            prompt,
            images: images.map((image) => ({ image_url: dataUrl(image) })),
            size,
            n: 1,
            output_format: 'png',
            response_format: 'b64_json',
            aigc_watermark: false,
          },
        },
        { passes: [OUTPUT_BLOCKED], hasCode: false },
      );
      // 官方写明只对成功的图收费。
      if (code === OUTPUT_BLOCKED) {
        throw new RejectedError(`供应商的内容审核没有通过画出来的图，请改一改描述（${code}）`);
      }
      const [made] = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : [];
      if (typeof made?.b64_json !== 'string' || made.b64_json === '') {
        const { generated_images: count } = (body.usage ?? {}) as { generated_images?: unknown };
        if (count === 0) throw new RejectedError('供应商没有画成，没有扣费');
        // 连结果那一项都没有，多半只收到半截，不知道画没画成。
        if (!('data' in body)) throw new Error('供应商的回答读不出来');
        throw new NoImageError('供应商说画好了，但是没有给图');
      }
      return {
        image: Buffer.from(made.b64_json, 'base64'),
        cents: imageCents(site, body.usage),
        revisedPrompt: typeof made.revised_prompt === 'string' ? made.revised_prompt : null,
      };
    },
  };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);
function dataUrl(image: Uint8Array): string {
  const bytes = Buffer.from(image);
  const type = bytes.subarray(0, 4).equals(PNG)
    ? 'png'
    : bytes.subarray(0, 3).equals(JPEG)
      ? 'jpeg'
      : 'webp';
  return `data:image/${type};base64,${bytes.toString('base64')}`;
}
