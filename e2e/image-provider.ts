import sharp from 'sharp';
import { startBedrockImages } from '../test/support/bedrock-images.ts';
import { IMAGE_PROVIDER_PORT } from './studios.ts';

/** 写进提示词里，就遇到什么情况。 */
export const DISCONNECTS = 'line drops';
export const FILTERED = 'gets filtered';
export const THROTTLED = 'comes back busy';

/** 假的 Bedrock：把送来的图染上颜色还回来，每个种子一种颜色，看得出是不同的几张。 */
export async function startImageProvider() {
  const provider = await startBedrockImages(IMAGE_PROVIDER_PORT);
  const throttled = new Set<number>();
  provider.respondWith(async ({ body }) => {
    if (body.prompt.includes(DISCONNECTS)) return 'disconnect';
    if (body.prompt.includes(FILTERED)) return { finishReason: 'Filter reason: prompt' };
    if (body.prompt.includes(THROTTLED) && !throttled.has(body.seed)) {
      throttled.add(body.seed);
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
