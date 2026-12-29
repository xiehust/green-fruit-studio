import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { BedrockOverrides } from '@green-fruit/models/text';
import sharp from 'sharp';

/** 假的 Bedrock 怎样回答一次出图。照官方文档 stable-image-services 的写法。 */
export type ImageAnswer =
  | { image: Buffer; delayMs?: number }
  /** 处理了，但没有图，例如审核不通过。 */
  | { finishReason: string }
  | { status: number; type: string; message?: string }
  | { body: string }
  /** 收到了请求，不回答就断开。 */
  | 'disconnect'
  | 'hang';

export interface ImageCall {
  model: string;
  authorization: string;
  body: Record<string, unknown> & { image: string; prompt: string; seed: number };
}

/** 只监听本机。默认返回和送来的图一样大的一张纯色图。 */
export async function startBedrockImages(fixedPort = 0) {
  const calls: ImageCall[] = [];
  const blank = async ({ body }: ImageCall): Promise<ImageAnswer> => {
    const { width, height } = await sharp(Buffer.from(body.image, 'base64')).metadata();
    const [wide, tall] =
      body.aspect_ratio === '9:16'
        ? [768, 1365]
        : body.aspect_ratio === '16:9'
          ? [1365, 768]
          : [width, height];
    const background = `#${(body.seed % 0xffffff).toString(16).padStart(6, '0')}`;
    const image = await sharp({ create: { width: wide, height: tall, channels: 3, background } })
      .png()
      .toBuffer();
    return { image };
  };
  let respond: (call: ImageCall) => ImageAnswer | Promise<ImageAnswer> = blank;

  const server = createServer((request, response) => {
    void (async () => {
      const text = await new Response(request as never).text();
      const call: ImageCall = {
        model: decodeURIComponent(/\/model\/([^/]+)\/invoke$/.exec(request.url ?? '')?.[1] ?? ''),
        authorization: request.headers.authorization ?? '',
        body: JSON.parse(text),
      };
      calls.push(call);
      const answer = await respond(call);
      if (answer === 'disconnect') return request.socket.destroy();
      if (answer === 'hang') return;
      if ('status' in answer) {
        response.writeHead(answer.status, {
          'content-type': 'application/json',
          'x-amzn-errortype': answer.type,
        });
        return response.end(JSON.stringify({ message: answer.message ?? '' }));
      }
      if ('delayMs' in answer) await sleep(answer.delayMs);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        'body' in answer
          ? answer.body
          : JSON.stringify(
              'image' in answer
                ? {
                    seeds: [call.body.seed],
                    finish_reasons: [null],
                    images: [answer.image.toString('base64')],
                  }
                : { finish_reasons: [answer.finishReason] },
            ),
      );
    })().catch(() => response.destroy());
  });
  server.listen(fixedPort, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const overrides: BedrockOverrides = {
    endpoint: `http://127.0.0.1:${port}`,
    credentials: { accessKeyId: 'AKIAFAKE', secretAccessKey: 'fake' },
  };
  return {
    calls,
    overrides,
    respondWith(next: ImageAnswer | ((call: ImageCall) => ImageAnswer | Promise<ImageAnswer>)) {
      respond = typeof next === 'function' ? next : () => next;
    },
    async stop() {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
export type BedrockImages = Awaited<ReturnType<typeof startBedrockImages>>;
