import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';

/** 收到的一次出图。 */
export interface DrawnImage {
  prompt: string;
  size: string;
  seed: string | null;
  images: { name: string; type: string; bytes: Buffer }[];
}
type Endpoint = 'health' | 'models' | 'edits';
/** 返回 null 表示自己处理，例如断开。 */
type Override = (response: ServerResponse) => { status: number; body: unknown } | null;

/**
 * 假的 H3-Image：vLLM-Omni 的 Images 接口，照它的文档写，只监听本机。和真的一样：没有密钥，一次只画一张，别的等着；
 * 同步返回，没有任务编号；步数是固定的，不收反向提示词。
 */
export async function startH3Image({ port: wanted = 0 }: { port?: number } = {}) {
  const drawn: DrawnImage[] = [];
  const requests: { endpoint: Endpoint; authorization: string | undefined }[] = [];
  const overrides = new Map<Endpoint, Override[]>();
  const state = {
    models: ['MiniMaxAI/MiniMax-H3-Image'],
    /** 画一张要多久。 */
    runMs: 0,
    /** 画出来的就是图1，看得到交给它的是什么样。平常画一块灰蓝色。 */
    copiesFirst: false,
    /** 照请求给一张画好的图。给 README 截图用。 */
    picture: null as ((drawn: DrawnImage) => string) | null,
    /** 隧道的这一头还开着，但机器已经没了。 */
    isGone: false,
  };
  let last: Promise<unknown> = Promise.resolve();

  const invalid = (what: string) => ({
    status: 400,
    body: { detail: `secret-in-message ${what}` },
  });
  async function edit(request: IncomingMessage) {
    const headers = { 'content-type': request.headers['content-type'] ?? '' };
    const form = await new Response(request as never, { headers }).formData();
    const known = ['image', 'prompt', 'size', 'seed', 'response_format', 'model'];
    const unknown = [...form.keys()].find((name) => !known.includes(name));
    if (unknown) return invalid(unknown);
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === 'string' ? value : null;
    };
    const images = await Promise.all(
      form.getAll('image').map(async (value) => {
        const own = value as File;
        return { name: own.name, type: own.type, bytes: Buffer.from(await own.arrayBuffer()) };
      }),
    );
    if (images.length < 1 || images.length > 16) return invalid('image');
    const [prompt, size] = [text('prompt'), text('size')];
    const [, width, height] = /^(\d+)x(\d+)$/.exec(size ?? '') ?? [];
    if (!prompt || !size || !width || !height) return invalid('prompt');
    if (text('response_format') !== 'b64_json') return invalid('response_format');
    const asked = { prompt, size, seed: text('seed'), images };
    drawn.push(asked);
    await new Promise((resolve) => setTimeout(resolve, state.runMs));
    const drawnSize = { width: Number(width), height: Number(height) };
    const own = state.picture?.(asked) ?? (state.copiesFirst ? images[0]?.bytes : undefined);
    const png = await (own
      ? sharp(own).resize({ ...drawnSize, fit: 'cover' })
      : sharp({ create: { ...drawnSize, channels: 3, background: '#7a8ca0' } })
    )
      .png({ compressionLevel: 1 })
      .toBuffer();
    const made = { b64_json: png.toString('base64'), url: null, revised_prompt: null };
    return { status: 200, body: { created: 1, data: [made] } };
  }

  const server = createServer((request, response) => {
    response.on('error', () => {});
    void answer(request, response).catch(() => response.destroy());
  });
  async function answer(request: IncomingMessage, response: ServerResponse) {
    if (state.isGone) return void request.socket.destroy();
    const route = `${request.method} ${request.url}`;
    const endpoint = (
      {
        'GET /health': 'health',
        'GET /v1/models': 'models',
        'POST /v1/images/edits': 'edits',
      } as const
    )[route];
    const send = ({ status, body }: { status: number; body: unknown }) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (!endpoint) return send({ status: 404, body: { detail: 'Not Found' } });
    requests.push({ endpoint, authorization: request.headers.authorization });
    const [override] = overrides.get(endpoint)?.splice(0, 1) ?? [];
    if (override) {
      // 先把收到的读完，和真的一样是交过去之后才出错的。
      for await (const _ of request) void _;
      const reply = override(response);
      return reply ? send(reply) : undefined;
    }
    if (endpoint === 'health') return send({ status: 200, body: {} });
    if (endpoint === 'models') {
      return send({ status: 200, body: { data: state.models.map((id) => ({ id })) } });
    }
    const turn = last.then(() => edit(request));
    last = turn.catch(() => {});
    send(await turn);
  }

  const listen = async (port: number) => {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  };
  await listen(wanted);
  const { port } = server.address() as AddressInfo;
  const close = async () => {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  };
  return {
    url: `http://127.0.0.1:${port}`,
    drawn,
    requests,
    state,
    count: (endpoint: Endpoint) => requests.filter((one) => one.endpoint === endpoint).length,
    /** 接下来一次改用别的回答。 */
    next: (endpoint: Endpoint, override: Override) =>
      overrides.set(endpoint, [...(overrides.get(endpoint) ?? []), override]),
    turnOff: close,
    reconnect: () => listen(port),
    stop: async () => {
      if (server.listening) await close();
    },
  };
}
export type H3Image = Awaited<ReturnType<typeof startH3Image>>;
