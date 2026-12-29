import sharp from 'sharp';
import { startBedrockImages } from '../test/support/bedrock-images.ts';
import { IMAGE_PROVIDER_PORT } from './studios.ts';

/** 写进提示词里，就遇到什么情况。 */
export const DISCONNECTS = 'line drops';
export const FILTERED = 'gets filtered';
export const THROTTLED = 'comes back later';
export const BUSY = 'too busy';

/** 假的 Bedrock：把送来的图染上颜色还回来，每个种子一种颜色，看得出是不同的几张。 */
export async function startImageProvider() {
  const provider = await startBedrockImages(IMAGE_PROVIDER_PORT);
  /** 每个种子已经拒绝过几次。隔得越来越久，拒绝三次，页面才来得及显示原因。 */
  const throttled = new Map<number, number>();
  provider.respondWith(async ({ body }) => {
    if (body.prompt.includes(DISCONNECTS)) return 'disconnect';
    if (body.prompt.includes(FILTERED)) return { finishReason: 'Filter reason: prompt' };
    if (body.prompt.includes(BUSY)) {
      return { status: 503, type: 'ServiceUnavailableException' };
    }
    const refusals = throttled.get(body.seed) ?? 0;
    if (body.prompt.includes(THROTTLED) && refusals < 3) {
      throttled.set(body.seed, refusals + 1);
      return { status: 429, type: 'ThrottlingException' };
    }
    const image = await sharp(Buffer.from(body.image, 'base64'))
      .tint({ r: 90 + (body.seed % 160), g: 90 + (body.seed % 97), b: 90 + (body.seed % 139) })
      .png()
      .toBuffer();
    return { image, delayMs: 500 };
  });
  return provider;
}
