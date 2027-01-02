import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { MINIMAX_VOICES } from '@green-fruit/models';
import type { MinimaxSite } from '@green-fruit/shared';
import sharp from 'sharp';

type Endpoint = 'speech' | 'voices' | 'images';
/** 出图时送来的内容。 */
interface ImageBody {
  model: string;
  prompt: string;
  images: { image_url: string }[];
  size: string;
  n: number;
  output_format: string;
  response_format: string;
  aigc_watermark: boolean;
}
interface SpeechBody {
  model: string;
  text: string;
  stream: boolean;
  voice_setting: {
    voice_id: string;
    speed?: number;
    vol?: number;
    pitch?: number;
    emotion?: string;
  };
  audio_setting: { sample_rate: number; format: string; channel: number };
  output_format: string;
  aigc_watermark: boolean;
}
type Answer = { status: number; body: unknown; type?: string; location?: string };
/** 换掉一次回答。proceed 按平常的规则处理，返回它本来会回答的内容。 */
type Override = (call: { response: ServerResponse; proceed: () => Answer }) => Answer | undefined;

/** 官方格式的错误：HTTP 状态码仍然是 200。说明故意带上请求内容，真实的供应商也可能这样。 */
export const minimaxError = (code: number): Answer => ({
  status: 200,
  body: { trace_id: 'secret-in-trace', base_resp: { status_code: code, status_msg: 'secret-in' } },
});

/** 出图的接口照 OpenAI 的写法报错，编号写在说明的最后。 */
export const imageError = (status: number, code: number, usage?: object): Answer => ({
  status,
  body: {
    type: 'error',
    error: { type: 'x', message: `secret-in message (${code})`, http_code: String(status) },
    ...(usage ? { usage } : {}),
  },
});
const IMAGE_SETTINGS = [
  ...['model', 'prompt', 'images', 'size', 'n', 'output_format', 'response_format'],
  'aigc_watermark',
];
/** 官方例子里的写法，数字按 2K、一张参考图编的：一共 0.17 元。 */
export const imageUsage = (images: number) => ({
  generated_images: 1,
  total_tokens: 0,
  input_tokens_details: { text_tokens: 4000, image_tokens: 1000 * images },
  output_tokens_details: { image_tokens: 4096 },
});

const SETTINGS = [
  ...['model', 'text', 'stream', 'voice_setting', 'audio_setting'],
  ...['output_format', 'aigc_watermark'],
];
/** speech-2.8 认得的。whisper 只有 2.6 能用。 */
const EMOTIONS = [
  ...['happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm', 'fluent'],
];
const TAGS = [
  ...['laughs', 'chuckle', 'coughs', 'clear-throat', 'groans', 'breath', 'pant', 'inhale'],
  ...['exhale', 'gasps', 'sniffs', 'sighs', 'snorts', 'burps', 'lip-smacking', 'humming'],
  ...['hissing', 'emm', 'sneezes'],
];
function isRightVoice(setting: SpeechBody['voice_setting']): boolean {
  const { voice_id, speed = 1, vol = 1, pitch = 0, emotion = 'calm', ...others } = setting;
  return (
    Object.keys(others).length === 0 &&
    speed >= 0.5 &&
    speed <= 2 &&
    vol > 0 &&
    vol <= 10 &&
    Number.isInteger(pitch) &&
    Math.abs(pitch) <= 12 &&
    EMOTIONS.includes(emotion)
  );
}
/** 每个计费字符念多久。 */
const MS_PER_CHARACTER = 60;

/**
 * 假的 MiniMax 开放平台的一个站点，按 docs/research/minimax-api.md 里的官方文档写，只监听本机。密钥只在自己的站点
 * 能用，音色也只有这个站点有的。
 */
export async function startMinimax({
  site,
  key,
  port = 0,
  onDraw,
  onSpeak = toneWav,
}: {
  site: MinimaxSite;
  key: string;
  port?: number;
  /** 换掉一次出图的回答，照提示词决定，times 是这份提示词第几次来。返回 null 就断开，undefined 照常画。 */
  onDraw?: (prompt: string, times: number) => Answer | null | undefined;
  /** 换掉念出来的声音，要一样长。平常是一个平稳的音。 */
  onSpeak?: (durationMs: number, rate: number, text: string) => Buffer;
}) {
  const asked = new Map<string, number>();
  const requests: { endpoint: Endpoint; authorization: string | undefined; body: SpeechBody }[] =
    [];
  const overrides = new Map<Endpoint, Override[]>();
  const voices = MINIMAX_VOICES.filter(({ sites }) => sites.includes(site));

  async function draw(body: ImageBody): Promise<Answer> {
    const [width = 0, height = 0] = (body.size ?? '').split('x').map(Number);
    const isBad =
      Object.keys(body).some((name) => !IMAGE_SETTINGS.includes(name)) ||
      body.model !== 'MiniMax-H3-Image' ||
      !body.prompt?.trim() ||
      body.prompt.length > 32_000 ||
      !(body.images?.length >= 1 && body.images.length <= 16) ||
      body.images.some(
        ({ image_url }) => !/^data:image\/(png|jpeg|webp);base64,/.test(image_url),
      ) ||
      width * height < 655_360 ||
      width * height > 20_000_000 ||
      Math.max(width, height) / Math.min(width, height) > 3;
    if (isBad) return imageError(400, 2013);
    // 底色跟着提示词变，看得出不是同一张；画得小一点，测试才快。
    const [r = 0, g = 0, b = 0] = createHash('sha256').update(body.prompt).digest();
    const image = await sharp({
      create: { width, height, channels: 3, background: { r, g, b } },
    })
      .png({ compressionLevel: 1 })
      .toBuffer();
    return {
      status: 200,
      body: {
        created: 1,
        data: [
          {
            b64_json: image.toString('base64'),
            size: body.size,
            revised_prompt: `改写过：${body.prompt.slice(0, 40)}`,
          },
        ],
        output_format: 'png',
        usage: imageUsage(body.images.length),
        request_id: 'secret-in-trace',
      },
    };
  }

  function answer(endpoint: Endpoint, authorization: string | undefined, body: SpeechBody): Answer {
    if (authorization !== `Bearer ${key}`) return minimaxError(2049);
    if (endpoint === 'voices') {
      return {
        status: 200,
        body: {
          system_voice: voices.map(({ id, name }) => ({ voice_id: id, voice_name: name })),
          base_resp: { status_code: 0, status_msg: 'success' },
        },
      };
    }
    if (Object.keys(body).some((name) => !SETTINGS.includes(name))) return minimaxError(2013);
    if (body.model !== 'speech-2.8-hd') return minimaxError(2022);
    if (!body.text) return minimaxError(2014);
    if (!voices.some(({ id }) => id === body.voice_setting.voice_id)) return minimaxError(2054);
    if (!isRightVoice(body.voice_setting)) return minimaxError(2013);
    // 官方的例子里，语气词好像没有算进计费的字符。不认识的会当成字念出来。
    const plain = body.text.replaceAll(/\(([a-z-]+)\)/g, (all, tag) =>
      TAGS.includes(tag) ? '' : all,
    );
    const { sample_rate, format, channel } = body.audio_setting;
    if (format !== 'wav' || channel !== 1 || body.output_format !== 'hex' || body.stream) {
      return minimaxError(2013);
    }
    const characters = [...plain].reduce(
      (sum, one) => sum + (/\p{Script=Han}/u.test(one) ? 2 : 1),
      0,
    );
    const durationMs = characters * MS_PER_CHARACTER;
    const audio = onSpeak(durationMs, sample_rate, body.text);
    return {
      status: 200,
      body: {
        data: { audio: audio.toString('hex'), status: 2 },
        extra_info: {
          audio_length: durationMs,
          audio_sample_rate: sample_rate,
          audio_size: audio.byteLength,
          audio_format: format,
          audio_channel: 1,
          word_count: [...body.text].length,
          usage_characters: characters,
        },
        trace_id: 'trace',
        base_resp: { status_code: 0, status_msg: 'success' },
      },
    };
  }

  const server = createServer(async (request, response) => {
    const endpoint = endpointOf(request);
    if (!endpoint) return void response.writeHead(404).end();
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const { authorization } = request.headers;
    requests.push({ endpoint, authorization, body });
    const proceed = () => answer(endpoint, authorization, body);
    const override = overrides.get(endpoint)?.shift();
    const isDrawing = endpoint === 'images' && !override;
    if (isDrawing && onDraw) {
      const { prompt } = body as unknown as ImageBody;
      asked.set(prompt, (asked.get(prompt) ?? 0) + 1);
      const instead = onDraw(prompt, asked.get(prompt) ?? 0);
      // 真的要画一会儿，页面才来得及显示正在出图。
      await sleep(500);
      if (instead === null) return void response.destroy();
      if (instead) {
        response.writeHead(instead.status, { 'content-type': 'application/json' });
        return void response.end(JSON.stringify(instead.body));
      }
    }
    const said = isDrawing
      ? authorization === `Bearer ${key}`
        ? await draw(body)
        : imageError(401, 1004)
      : override
        ? override({ response, proceed })
        : proceed();
    // 换掉的那一次可以一直不回答。
    if (!said) return;
    response.writeHead(said.status, {
      'content-type': said.type ?? 'application/json',
      ...(said.location ? { location: said.location } : {}),
    });
    response.end(said.type ? said.body : JSON.stringify(said.body));
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    site,
    key,
    requests,
    env: {
      [`MINIMAX_${site.toUpperCase()}_BASE_URL`]: url,
      MODEL_ALLOWED_HOSTS: new URL(url).host,
    },
    /** 收到过几次出图，各送来什么。 */
    get drawn() {
      return requests
        .filter(({ endpoint }) => endpoint === 'images')
        .map(({ body }) => body as unknown as ImageBody);
    },
    /** 收到过几次合成。 */
    get spoken() {
      return requests.filter(({ endpoint }) => endpoint === 'speech');
    },
    /** 接下来几次换成这样回答。返回 undefined 就是一直不回答。 */
    next(endpoint: Endpoint, override: Override, times = 1) {
      const own = overrides.get(endpoint) ?? [];
      overrides.set(endpoint, [...own, ...Array.from({ length: times }, () => override)]);
    },
    reset() {
      requests.length = 0;
      overrides.clear();
    },
    async stop() {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
export type Minimax = Awaited<ReturnType<typeof startMinimax>>;

/** 两个站点一起用时，放行的地址要合在一起。 */
export const minimaxEnv = (...sites: Minimax[]) =>
  Object.assign({}, ...sites.map(({ env }) => env), {
    MODEL_ALLOWED_HOSTS: sites.map(({ env }) => env.MODEL_ALLOWED_HOSTS).join(','),
  }) as Record<string, string>;

const endpointOf = ({ method, url }: IncomingMessage): Endpoint | null => {
  if (method !== 'POST') return null;
  if (url === '/v1/t2a_v2') return 'speech';
  if (url === '/v1/images/edits') return 'images';
  return url === '/v1/get_voice' ? 'voices' : null;
};

/** 单声道 16 位的 WAV，一个平稳的音。 */
export function toneWav(durationMs: number, rate: number): Buffer {
  const samples = Math.round((durationMs * rate) / 1000);
  const data = Buffer.alloc(samples * 2);
  for (let at = 0; at < samples; at += 1) {
    data.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 220 * at) / rate)), at * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.byteLength, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.byteLength, 40);
  return Buffer.concat([header, data]);
}
