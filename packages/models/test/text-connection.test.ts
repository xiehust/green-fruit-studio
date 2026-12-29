import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { startTextProvider, type TextProvider } from '../../../test/support/text-provider.ts';
import type { TextModelError, TextRequest } from '../src/index.ts';
import { canConnect } from '../src/text/address.ts';
import type { Resolve } from '../src/text/connection.ts';
import {
  checkBaseUrl,
  createTextModel,
  parseAllowedHosts,
  probeTextModel,
  type TextConnection,
  textCostCents,
} from '../src/text/index.ts';
import { readEvents } from '../src/text/openai.ts';

const KEY = 'test-key-Zx81-0001';
const REQUEST: TextRequest = {
  system: '说明',
  user: '内容',
  schema: {
    name: '拆 分',
    json: { type: 'object', properties: { a: { type: 'number' } }, required: ['a'] },
  },
  maxOutputTokens: 100,
};

let openai: TextProvider;
let anthropic: TextProvider;
let bedrock: TextProvider;
beforeAll(async () => {
  [openai, anthropic, bedrock] = await Promise.all([
    startTextProvider('openai'),
    startTextProvider('anthropic'),
    startTextProvider('bedrock'),
  ]);
});
afterAll(() => Promise.all([openai.stop(), anthropic.stop(), bedrock.stop()]));
beforeEach(() => {
  for (const provider of [openai, anthropic, bedrock]) provider.respondWith({ text: '{"a":1}' });
});

const ask = (
  connection: Partial<TextConnection> & Pick<TextConnection, 'protocol'>,
  { allowed = [], ...options }: { allowed?: string[] } & Record<string, unknown> = {},
) =>
  createTextModel({ auth: 'bearer', model: 'm', key: KEY, ...connection } as TextConnection, {
    label: '测试',
    allowedHosts: new Set(allowed),
    ...options,
  }).generateJson(REQUEST);
const failure = (promise: Promise<unknown>): Promise<TextModelError> =>
  promise.then(
    () => expect.fail('应该失败'),
    (error) => error,
  );
/** 假的域名解析：每次按顺序给出一组地址，用完后重复最后一组。 */
const resolvesTo = (...rounds: string[][]) => {
  let round = 0;
  const resolve: Resolve = (_hostname, _options, callback) => {
    const addresses = rounds[Math.min(round++, rounds.length - 1)] ?? [];
    callback(
      null,
      addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    );
  };
  return resolve;
};

describe('能连哪些地址', () => {
  test.each([
    '127.0.0.1',
    '127.8.8.8',
    '10.0.0.5',
    '172.16.3.4',
    '192.168.1.1',
    '100.64.0.1',
    '::1',
    'fd12:3456::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.5',
  ])('本机和内网默认拒绝，放行后可以：%s', (address) => {
    expect([canConnect(address, 'none'), canConnect(address, 'all')]).toEqual([false, true]);
  });

  test.each([
    '169.254.169.254', // 多数云的元数据地址
    '169.254.170.2',
    '::ffff:169.254.169.254',
    '::ffff:a9fe:a9fe',
    '::a9fe:a9fe',
    '64:ff9b::a9fe:a9fe',
    '2002:a9fe:a9fe::1',
    'fe80::1',
    'fd00:ec2::254',
    'fd00:ec2::23', // AWS 容器身份
    '100.100.100.200',
    '168.63.129.16',
    '0.0.0.0',
    '::',
    '255.255.255.255',
    '224.0.0.1',
    'ff02::1',
    '不是地址',
    '',
  ])('元数据、链路本地和特殊地址，放行了也拒绝：%s', (address) => {
    expect([canConnect(address, 'none'), canConnect(address, 'all')]).toEqual([false, false]);
  });

  test.each(['8.8.8.8', '2606:4700::1111', '::ffff:8.8.8.8'])('公网可以：%s', (address) => {
    expect(canConnect(address, 'none')).toBe(true);
  });
});

describe('接口地址', () => {
  const check = (url: string, allowed = '', protocol: 'openai' | 'anthropic' = 'openai') =>
    checkBaseUrl(url, protocol, parseAllowedHosts(allowed));

  test.each([
    ['https://api.example.com/v1/', 'openai', 'https://api.example.com/v1'],
    ['https://api.example.com/v1/chat/completions', 'openai', 'https://api.example.com/v1'],
    ['https://API.example.com:443', 'openai', 'https://api.example.com'],
    [
      'https://api.example.com/anthropic/v1/messages',
      'anthropic',
      'https://api.example.com/anthropic',
    ],
    ['https://api.anthropic.com/v1', 'anthropic', 'https://api.anthropic.com'],
  ] as const)('去掉多粘贴的部分：%s', (input, protocol, url) => {
    expect(check(input, '', protocol)).toEqual({ url });
  });

  test.each([
    ['http://api.example.com/v1', 'https'],
    ['http://127.0.0.1:11434/v1', 'MODEL_ALLOWED_HOSTS'],
    ['https://127.0.0.1:11434/v1', '拦下'],
    ['https://169.254.169.254/latest', '拦下'],
    ['https://0x7f.1/v1', '拦下'],
    ['https://2130706433/v1', '拦下'],
    ['https://[::ffff:169.254.169.254]/', '拦下'],
    ['https://user:pass@api.example.com', '用户名'],
    ['https://api.example.com/v1?key=abc', '问号'],
    ['ftp://api.example.com', 'https://'],
    ['随便写的', 'https://'],
  ])('拒绝：%s', (input, reason) => {
    expect(check(input)).toEqual({ problem: expect.stringContaining(reason) });
  });

  test('放行只对写明的那个主机和端口有效，而且只有放行的才能用 http', () => {
    const allowed = '127.0.0.1:11434, Models.lan:80,[::1]:8000';
    expect(check('http://127.0.0.1:11434/v1', allowed)).toHaveProperty('url');
    expect(check('http://models.lan/v1', allowed)).toHaveProperty('url');
    expect(check('http://[::1]:8000', allowed)).toHaveProperty('url');
    expect(check('http://127.0.0.1:11435/v1', allowed)).toHaveProperty('problem');
    expect(check('http://localhost:11434/v1', allowed)).toHaveProperty('problem');
    expect(check('https://169.254.169.254:443', '169.254.169.254:443')).toHaveProperty('problem');
  });

  test.each(['127.0.0.1', 'http://a:1', 'a:1/x', '*:80', 'a:99999'])(
    '放行名单写错时报错，不悄悄忽略：%s',
    (value) => {
      expect(() => parseAllowedHosts(value)).toThrow('MODEL_ALLOWED_HOSTS');
    },
  );
});

describe('连接时检查实际的地址', () => {
  const url = (port: number) => `http://model.example:${port}/v1`;

  test('放行去掉之后，以前保存的 http 地址不再发送密钥', async () => {
    const error = await failure(
      ask({ protocol: 'openai', baseUrl: url(openai.port) }, { resolve: resolvesTo(['8.8.8.8']) }),
    );
    expect(error).toMatchObject({ code: 'unreachable' });
    expect(error.hint).toContain('明文');
  });

  test('域名指向本机、内网或元数据地址时拒绝，一个字节都不发', async () => {
    for (const addresses of [['127.0.0.1'], ['8.8.8.8', '127.0.0.1'], ['169.254.169.254']]) {
      const error = await failure(
        ask(
          { protocol: 'openai', baseUrl: `https://model.example:${openai.port}` },
          { resolve: resolvesTo(addresses) },
        ),
      );
      expect(error).toMatchObject({ code: 'unreachable' });
      expect(error.hint).toContain('拦下');
    }
    expect(openai.requests).toHaveLength(0);
  });

  test.each(['openai', 'anthropic'] as const)(
    '同一个域名第一次正常、之后变成别的地址，也会被拦下：%s',
    async (protocol) => {
      const provider = protocol === 'openai' ? openai : anthropic;
      const model = createTextModel(
        { protocol, auth: 'bearer', model: 'm', key: KEY, baseUrl: url(provider.port) },
        {
          label: '测试',
          allowedHosts: new Set([`model.example:${provider.port}`]),
          resolve: resolvesTo(['127.0.0.1'], ['169.254.169.254']),
        },
      );
      expect((await model.generateJson(REQUEST)).value).toEqual({ a: 1 });
      expect((await failure(model.generateJson(REQUEST))).hint).toContain('拦下');
      expect(provider.requests).toHaveLength(1);
    },
  );

  test('直接写 IP 时也检查；放行的本机地址能用', async () => {
    const before = openai.connections();
    const refused = await failure(ask({ protocol: 'openai', baseUrl: `https://${openai.host}` }));
    expect(refused).toMatchObject({ code: 'unreachable' });
    expect(refused.hint).toContain('拦下');
    // 连都没有连，不是连上之后才发现。
    expect(openai.connections()).toBe(before);
    const answered = await ask(
      { protocol: 'openai', baseUrl: openai.baseUrl },
      { allowed: [openai.host] },
    );
    expect(answered.value).toEqual({ a: 1 });
  });

  test.each(['openai', 'anthropic'] as const)(
    '不跟随跳转，不把密钥交给别人：%s',
    async (protocol) => {
      const provider = protocol === 'openai' ? openai : anthropic;
      const seen: unknown[] = [];
      const other = createServer((request, response) => {
        seen.push(request.headers);
        response.end('{}');
      }).listen(0, '127.0.0.1');
      await new Promise((resolve) => other.once('listening', resolve));
      const { port } = other.address() as AddressInfo;
      for (const status of [301, 302, 307, 308]) {
        provider.respondWith({ status, headers: { location: `http://127.0.0.1:${port}/` } });
        const error = await failure(
          ask(
            { protocol, baseUrl: provider.baseUrl },
            { allowed: [provider.host, `127.0.0.1:${port}`] },
          ),
        );
        expect(error).toMatchObject({ code: 'unreachable' });
        expect(error.hint).toContain('跳转');
      }
      expect(seen).toEqual([]);
      other.close();
    },
  );

  test('连不上时说清楚原因，确定没有执行', async () => {
    const free = await startTextProvider('openai');
    await free.stop();
    for (const protocol of ['openai', 'anthropic'] as const) {
      const error = await failure(
        ask({ protocol, baseUrl: free.baseUrl }, { allowed: [free.host] }),
      );
      expect(error).toMatchObject({ code: 'unreachable', partial: null });
      expect(error.hint).toContain('没有服务在运行');
    }
    const aws = await failure(
      ask({ protocol: 'bedrock', region: 'us-east-1' } as never, {
        bedrock: { endpoint: `http://${free.host}` },
      }),
    );
    expect(aws.code).toBe('unreachable');

    const missing: Resolve = (_hostname, _options, callback) =>
      callback(Object.assign(new Error('x'), { code: 'ENOTFOUND' }), []);
    const lost = await failure(
      ask({ protocol: 'openai', baseUrl: 'https://nowhere.example' }, { resolve: missing }),
    );
    expect(lost.hint).toContain('找不到这个地址');
  });
});

describe('HTTPS', () => {
  let server: HttpsServer;
  let certificate: string;
  let requests = 0;
  let address: string;
  beforeAll(async () => {
    const directory = await mkdtemp(join(tmpdir(), 'green-fruit-tls-'));
    const [key, cert] = [join(directory, 'key'), join(directory, 'cert')];
    await promisify(execFile)('openssl', [
      ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
      ...['-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=model.example'],
      ...['-addext', 'subjectAltName=DNS:model.example'],
    ]);
    certificate = await readFile(cert, 'utf8');
    server = createHttpsServer({ key: await readFile(key), cert: certificate }, (_, response) => {
      requests++;
      response.setHeader('content-type', 'application/json');
      response.end('{"choices":[{"message":{"content":"{}"},"finish_reason":"stop"}]}');
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    address = `model.example:${(server.address() as AddressInfo).port}`;
    await rm(directory, { recursive: true });
  });
  beforeEach(() => {
    requests = 0;
  });
  afterAll(() => server.close());

  test('证书有问题时不发密钥，并说清楚', async () => {
    for (const protocol of ['openai', 'anthropic'] as const) {
      const error = await failure(
        ask(
          { protocol, baseUrl: `https://${address}` },
          { allowed: [address], resolve: resolvesTo(['127.0.0.1']) },
        ),
      );
      expect(error).toMatchObject({ code: 'unreachable', partial: null });
      expect(error.hint).toContain('证书');
    }
    expect(requests).toBe(0);
  });

  test('证书没问题就能用；检查之后地址又变了，连上之后也会发现，不发请求', async () => {
    const original = getCACertificates('default');
    setDefaultCACertificates([...original, certificate]);
    try {
      const connection = { protocol: 'openai', baseUrl: `https://${address}` } as const;
      const answered = await ask(connection, {
        allowed: [address],
        resolve: resolvesTo(['127.0.0.1']),
      });
      expect([answered.value, requests]).toEqual([{}, 1]);

      let reads = 0;
      const changing = {
        family: 4,
        get address() {
          return reads++ === 0 ? '8.8.8.8' : '127.0.0.1';
        },
      };
      const resolve: Resolve = (_hostname, _options, callback) => callback(null, [changing]);
      const error = await failure(ask(connection, { resolve }));
      expect(error.hint).toContain('拦下');
      expect(requests).toBe(1);
    } finally {
      setDefaultCACertificates(original);
    }
  });
});

describe('各家的特别之处', () => {
  const ollama = () => ({ allowed: [openai.host] });
  const compatible = () => ({ protocol: 'openai', baseUrl: openai.baseUrl }) as const;

  test('OpenAI 兼容：格式名称和要求严格与否写对，限制写进说明，不需要密钥时不发', async () => {
    await ask({ ...compatible(), key: null }, ollama());
    const [request] = openai.requests;
    expect(request?.url).toBe('/v1/chat/completions');
    expect(request?.headers).not.toHaveProperty('authorization');
    expect(request?.body).toMatchObject({
      max_tokens: 100,
      stream_options: { include_usage: true },
      response_format: {
        json_schema: { name: '___', strict: true, schema: { additionalProperties: false } },
      },
    });
  });

  test('OpenAI 兼容：对方只认另一个输出上限的字段时换过去，并记住', async () => {
    openai.respondWith((request) =>
      'max_tokens' in request.body
        ? {
            status: 400,
            body: {
              error: {
                message:
                  "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead.",
                code: 'unsupported_parameter',
                param: 'max_tokens',
              },
            },
          }
        : { text: '{"a":1}' },
    );
    const model = createTextModel(
      { ...compatible(), auth: 'bearer', model: 'm', key: KEY },
      { label: '测试', allowedHosts: new Set([openai.host]) },
    );
    await model.generateJson(REQUEST);
    await model.generateJson(REQUEST);
    expect(openai.requests.map((one) => 'max_completion_tokens' in one.body)).toEqual([
      false,
      true,
      true,
    ]);
    expect(openai.requests.every((one) => one.level === 'json_schema')).toBe(true);
  });

  test.each([
    [2049, 'unauthorized'],
    [2022, 'model_not_found'],
    [1002, 'rate_limited'],
    [1008, 'rejected'],
    [1026, 'refused'],
  ])('MiniMax：HTTP 200 里的错误编号 %i 也能认出来', async (status_code, code) => {
    openai.respondWith({ status: 200, body: { base_resp: { status_code, status_msg: KEY } } });
    expect((await failure(ask(compatible(), ollama()))).code).toBe(code);
  });

  test('余额不足用 429 返回时，不说成“过一会儿再试”', async () => {
    openai.respondWith({ status: 429, body: { error: { code: 'insufficient_quota' } } });
    const error = await failure(ask(compatible(), ollama()));
    expect(error).toMatchObject({ code: 'rejected' });
    expect(error.hint).toContain('余额');
  });

  test.each([
    ['用 eos 表示写完', ['eos']],
    ['写完之后又来一段空的', ['stop', '']],
    ['从头到尾都是空的', ['', '']],
  ])('正常写完时不写 stop 的服务也能用：%s', async (_name, reasons) => {
    const chunks = reasons.map((finish_reason, index) => ({
      choices: [{ index: 0, delta: index === 0 ? { content: '{"a":1}' } : {}, finish_reason }],
    }));
    openai.respondWith({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: [...chunks.map((chunk) => JSON.stringify(chunk)), '[DONE]']
        .map((data) => `data: ${data}\n\n`)
        .join(''),
    });
    expect((await ask(compatible(), ollama())).value).toEqual({ a: 1 });
    // 没有 [DONE]，也没有说明原因，就是断开了。
    openai.respondWith({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: `data: ${JSON.stringify({ choices: [{ delta: { content: '{"a":1}' }, finish_reason: '' }] })}\n\n`,
    });
    expect((await failure(ask(compatible(), ollama()))).code).toBe('interrupted');
  });

  test.each([
    'Failed to validate JSON schema: keyword anyOf is not supported',
    'Request body does not match the expected schema',
  ])('不支持这种格式的说法不当成模型已经运行，照常降级：%s', async (message) => {
    openai.respondWith((request) =>
      request.level === 'prompt'
        ? { text: '{"a":1}' }
        : { status: 400, body: { error: { message } } },
    );
    expect((await ask(compatible(), ollama())).value).toEqual({ a: 1 });
  });

  test('一行长得不正常时，说清楚是内容太多，不说成断开', async () => {
    openai.respondWith({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: `data: ${'a'.repeat(5 * 1024 * 1024)}`,
    });
    const error = await failure(ask(compatible(), ollama()));
    expect(error.code).toBe('interrupted');
    expect(error.hint).toContain('多得不正常');
    expect(error.hint).toContain('可能已经扣费');
  });

  test('不理会流式要求、直接返回整个回答的服务也能用', async () => {
    openai.respondWith({
      status: 200,
      body: { choices: [{ message: { content: '{"a":2}' }, finish_reason: 'stop' }] },
    });
    expect(await ask(compatible(), ollama())).toMatchObject({ value: { a: 2 }, usage: null });
  });

  test.each(['openai', 'anthropic'] as const)(
    '地址少写一段、返回网页时能说清楚：%s',
    async (protocol) => {
      const provider = protocol === 'openai' ? openai : anthropic;
      provider.respondWith({
        status: 200,
        body: '<html></html>',
        headers: { 'content-type': 'text/html' },
      });
      const error = await failure(
        ask({ protocol, baseUrl: provider.baseUrl }, { allowed: [provider.host] }),
      );
      expect(error.hint).toContain('网页');
    },
  );

  test('Anthropic：两种鉴权方式只发选中的那一个，说明部分要求缓存', async () => {
    const allowed = [anthropic.host];
    const base = { protocol: 'anthropic', baseUrl: anthropic.baseUrl } as const;
    await ask({ ...base, auth: 'x_api_key' }, { allowed });
    await ask({ ...base, auth: 'bearer' }, { allowed });
    await ask({ ...base, auth: 'none', key: null }, { allowed });
    const sent = anthropic.requests.map(({ headers }) => [
      headers['x-api-key'],
      headers.authorization,
    ]);
    expect(sent).toEqual([
      [KEY, undefined],
      [undefined, `Bearer ${KEY}`],
      [undefined, undefined],
    ]);
    const [request] = anthropic.requests;
    expect(request?.url).toBe('/v1/messages');
    expect(request?.headers['anthropic-version']).toBe('2023-06-01');
    expect(request?.body).toMatchObject({ system: [{ cache_control: { type: 'ephemeral' } }] });
  });

  test('Bedrock：用服务器的身份时签名；没有身份、身份无效和没有权限，各有各的说明', async () => {
    const aws = { protocol: 'bedrock', region: 'us-east-1', key: null } as never;
    const endpoint = `http://${bedrock.host}`;
    const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'fake' };
    await ask(aws, { bedrock: { endpoint, credentials } });
    expect(bedrock.requests[0]?.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 /);
    expect(bedrock.requests[0]?.url).toBe('/model/m/converse-stream');

    const missing = async () => {
      throw Object.assign(new Error('Could not load'), { name: 'CredentialsProviderError' });
    };
    const error = await failure(ask(aws, { bedrock: { endpoint, credentials: missing } }));
    expect(error.code).toBe('unauthorized');
    expect(error.hint).toContain('aws sts get-caller-identity');
    expect(error.hint).toContain('IAM 角色');
    const { steps } = await probeTextModel(
      { protocol: 'bedrock', region: 'us-east-1', model: 'm', key: null },
      { allowedHosts: new Set(), bedrock: { endpoint, credentials: missing } },
    );
    // 请求没有发出，不能说已经连上了。
    expect(steps).toEqual({ connect: 'unknown', auth: 'bad', model: 'unknown', format: 'unknown' });

    for (const [type, advice] of [
      ['AccessDeniedException', 'bedrock:InvokeModelWithResponseStream'],
      ['ExpiredTokenException', '过期'],
    ] as const) {
      bedrock.respondWith({ status: 403, body: { __type: type, message: 'x' } });
      const denied = await failure(ask(aws, { bedrock: { endpoint, credentials } }));
      expect(denied.code).toBe('unauthorized');
      expect(denied.hint).toContain(advice);
      expect(denied.hint).not.toContain('密钥不对');
    }
    // 填了密钥的，仍然提示核对密钥。
    bedrock.respondWith({ status: 403, body: { __type: 'AccessDeniedException', message: 'x' } });
    const withKey = { protocol: 'bedrock', region: 'us-east-1' } as never;
    expect((await failure(ask(withKey, { bedrock: { endpoint } }))).hint).toContain('密钥不对');
  });

  test('服务器上的环境变量不会改变 Bedrock 的地址，也不会把别的内容带给供应商', async () => {
    vi.stubEnv('AWS_ENDPOINT_URL', `http://${bedrock.host}`);
    vi.stubEnv('AWS_ENDPOINT_URL_BEDROCK_RUNTIME', `http://${bedrock.host}`);
    vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', 'x-internal: custom-secret\nuser-agent: custom-secret');
    vi.stubEnv('ANTHROPIC_API_KEY', 'env-secret');
    vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:1');
    vi.stubEnv('ANTHROPIC_LOG', 'debug');
    const printed = (['log', 'info', 'debug', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    try {
      // 只看它要去查哪个域名，查不到就不会真的连出去。
      const asked: string[] = [];
      const resolve: Resolve = (hostname, _options, callback) => {
        asked.push(hostname);
        callback(Object.assign(new Error('x'), { code: 'ENOTFOUND' }), []);
      };
      for (const region of ['us-east-1', 'cn-north-1']) {
        const error = await failure(ask({ protocol: 'bedrock', region } as never, { resolve }));
        expect(error.code).toBe('unreachable');
      }
      expect(asked).toEqual([
        'bedrock-runtime.us-east-1.amazonaws.com',
        'bedrock-runtime.cn-north-1.amazonaws.com.cn',
      ]);
      expect(bedrock.requests).toHaveLength(0);

      await ask(
        { protocol: 'anthropic', auth: 'x_api_key', baseUrl: anthropic.baseUrl },
        { allowed: [anthropic.host] },
      );
      expect(anthropic.requests).toHaveLength(1);
      expect(JSON.stringify(anthropic.requests)).not.toMatch(/custom-secret|env-secret/);
      const output = JSON.stringify(printed.flatMap((spy) => spy.mock.calls));
      expect(output).not.toContain(KEY);
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });

  test('网关用 404 表示不支持这种格式时降级，不说成没有这个模型', async () => {
    openai.respondWith((request) =>
      request.level === 'prompt'
        ? { text: '{"a":1}' }
        : { status: 404, body: { error: { message: 'No endpoints support response_format' } } },
    );
    expect((await ask(compatible(), ollama())).value).toEqual({ a: 1 });
  });

  test('Bedrock 上的 Claude 写不出符合格式的内容时，不当成不支持这种格式', async () => {
    bedrock.respondWith({
      status: 400,
      body: {
        __type: 'ValidationException',
        message: 'output_config.format: the response could not be completed to match the schema',
      },
    });
    const error = await failure(
      ask({ protocol: 'bedrock', region: 'us-east-1' } as never, {
        bedrock: { endpoint: `http://${bedrock.host}` },
      }),
    );
    expect(error.code).toBe('invalid_json');
    expect(bedrock.requests).toHaveLength(1);
  });

  test('Bedrock：模型编号不能直接用时，提示改填推理配置编号', async () => {
    bedrock.respondWith({
      status: 400,
      body: {
        __type: 'ValidationException',
        message: 'Invocation of model ID m with on-demand throughput isn’t supported.',
      },
    });
    const error = await failure(
      ask({ protocol: 'bedrock', region: 'us-east-1' } as never, {
        bedrock: { endpoint: `http://${bedrock.host}` },
      }),
    );
    expect(error).toMatchObject({ code: 'model_not_found' });
    expect(error.hint).toContain('推理配置编号');
  });
});

test('一直不换行的超长回答：很快停下，不卡住别的请求', async () => {
  const size = 64 * 1024;
  let sent = 0;
  let longest = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 5);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= 32 * 1024 * 1024) return controller.close();
      sent += size;
      controller.enqueue(new Uint8Array(size).fill(97));
    },
  });
  const read = async () => {
    for await (const _event of readEvents(body)) expect.fail('没有完整的事件');
  };
  await expect(read()).rejects.toThrow('太长');
  clearInterval(timer);
  expect(sent).toBeLessThan(6 * 1024 * 1024);
  expect(longest).toBeLessThan(500);
});

test('流式内容不管在哪里切开，用哪种换行，读出来都一样', async () => {
  const source = ': 注释\r\ndata: {"a":\r\ndata: "甲"}\r\n\r\ndata: 二\n\ndata:三\r\rdata: 四';
  const bytes = new TextEncoder().encode(source);
  for (let cut = 1; cut < bytes.length; cut++) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, cut));
        controller.enqueue(bytes.slice(cut));
        controller.close();
      },
    });
    const events = await Array.fromAsync(readEvents(body));
    expect([cut, events]).toEqual([cut, ['{"a":\n"甲"}', '二', '三', '四']]);
  }
});

test('费用按每百万 token 的单价算，向上取整；缺单价或用量时不猜', () => {
  const usage = { inputTokens: 1_000_000, outputTokens: 500_001, cachedInputTokens: 0 };
  const prices = { input_per_million_cents: 200, output_per_million_cents: 800 };
  expect(textCostCents(prices, usage)).toBe(601);
  expect(textCostCents(prices, null)).toBeNull();
  expect(textCostCents({ ...prices, output_per_million_cents: null }, usage)).toBeNull();
});
