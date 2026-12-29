import type { FormatLevel, TextProtocol } from '@green-fruit/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  errorBody,
  startTextProvider,
  type TextProvider,
} from '../../../test/support/text-provider.ts';
import type { TextModelError, TextRequest } from '../src/index.ts';
import { createTextModel, probeTextModel, type TextConnection } from '../src/text/index.ts';

const KEY = 'test-key-Zx81-0001';
const REQUEST: TextRequest = {
  system: '把剧本拆成镜头。',
  user: '第一场 旧站台 夜',
  schema: {
    name: 'split',
    json: {
      type: 'object',
      properties: {
        title: { type: 'string', maxLength: 20 },
        shots: { type: 'array', items: { type: 'number' }, maxItems: 50 },
        size: { enum: ['near', 'far'] },
      },
      required: ['title', 'shots', 'size'],
    },
  },
  maxOutputTokens: 8000,
};
const VALUE = { title: '旧站台', shots: [1, 2], size: 'near' };
const JSON_TEXT = JSON.stringify(VALUE);

const LEVELS: Record<TextProtocol, FormatLevel[]> = {
  openai: ['json_schema', 'json_object', 'prompt'],
  anthropic: ['json_schema', 'prompt'],
  bedrock: ['json_schema', 'prompt'],
};
const HANG_LIMITS = { silentMs: 250, stalledMs: 600 };

describe.each(['openai', 'anthropic', 'bedrock'] as const)('%s', (protocol) => {
  let provider: TextProvider;
  beforeAll(async () => {
    provider = await startTextProvider(protocol);
  });
  afterAll(() => provider.stop());
  beforeEach(() => provider.respondWith({ text: JSON_TEXT }));

  const connection = (): TextConnection =>
    protocol === 'bedrock'
      ? { protocol, region: 'us-east-1', model: 'test-model', key: KEY }
      : {
          protocol,
          auth: 'bearer',
          baseUrl: provider.baseUrl,
          model: 'test-model',
          key: KEY,
        };
  const options = () => ({
    allowedHosts: new Set([provider.host]),
    bedrock: { endpoint: `http://${provider.host}` },
  });
  function openModel(
    extra: { formatLevel?: FormatLevel | null; limits?: Partial<typeof HANG_LIMITS> } = {},
  ) {
    const remembered: FormatLevel[] = [];
    const model = createTextModel(connection(), {
      ...options(),
      label: '测试',
      onFormatLevel: async (level) => void remembered.push(level),
      ...extra,
    });
    return { model, remembered, ask: () => model.generateJson(REQUEST) };
  }
  const failure = async (promise: Promise<unknown>): Promise<TextModelError> =>
    promise.then(
      () => expect.fail('应该失败'),
      (error) => error,
    );
  const refuseAbove = (level: FormatLevel) => (request: { level: FormatLevel }) =>
    LEVELS[protocol].indexOf(request.level) < LEVELS[protocol].indexOf(level)
      ? {
          status: 400,
          body: errorBody(protocol, 'invalid_request_error', `不支持这种格式 ${KEY}`),
        }
      : { text: JSON_TEXT };

  test('返回解析好的内容、原文、用量和请求编号，并报告进度', async () => {
    const progress: number[] = [];
    const { model } = openModel();
    const result = await model.generateJson({
      ...REQUEST,
      onProgress: (count) => progress.push(count),
    });
    expect(result).toEqual({
      value: VALUE,
      raw: JSON_TEXT,
      model: 'test-model',
      usage: { inputTokens: 120, outputTokens: 34, cachedInputTokens: 100 },
      requestId: 'req-1',
    });
    expect(progress.at(-1)).toBe(JSON_TEXT.length);
    expect(progress.length).toBeGreaterThan(1);

    const [request] = provider.requests;
    expect(request?.headers.authorization).toBe(`Bearer ${KEY}`);
    // 近一年的新模型不接受这些参数。
    for (const removed of ['temperature', 'top_p', 'tools', 'tool_choice', 'thinking']) {
      expect(JSON.stringify(request?.body)).not.toContain(`"${removed}"`);
    }
  });

  test.each(LEVELS[protocol])('格式约束 %s 能用', async (level) => {
    const { ask, remembered } = openModel({ formatLevel: level });
    expect((await ask()).value).toEqual(VALUE);
    expect(provider.requests.map((request) => request.level)).toEqual([level]);
    // 每一级都在提示词里写明格式，以防对方悄悄忽略。
    expect(JSON.stringify(provider.requests[0]?.body)).toContain('JSON Schema');
    expect(remembered).toEqual([]);
  });

  test.each(LEVELS[protocol])('对方只支持到 %s 时自动降级，之后不再从头试', async (level) => {
    provider.respondWith(refuseAbove(level));
    const { ask, remembered } = openModel();
    expect((await ask()).value).toEqual(VALUE);
    expect(provider.requests.map((request) => request.level)).toEqual(
      LEVELS[protocol].slice(0, LEVELS[protocol].indexOf(level) + 1),
    );
    expect(remembered).toEqual([level]);

    provider.requests.length = 0;
    await ask();
    expect(provider.requests.map((request) => request.level)).toEqual([level]);
  });

  test('每一级都被拒绝时说明原因，什么都不记住', async () => {
    provider.respondWith({
      status: 400,
      body: errorBody(protocol, 'invalid_request_error', 'bad'),
    });
    const { ask, remembered } = openModel();
    expect(await failure(ask())).toMatchObject({ code: 'rejected', partial: null });
    expect(provider.requests).toHaveLength(LEVELS[protocol].length);
    expect(remembered).toEqual([]);
  });

  test('记不下来能用的那一级时，不丢掉已经付费的结果', async () => {
    const model = createTextModel(connection(), {
      ...options(),
      label: '测试',
      onFormatLevel: () => Promise.reject(new Error('数据库断开')),
    });
    expect((await model.generateJson(REQUEST)).value).toEqual(VALUE);
  });

  test('写到一半断开：可能已经扣费，已经收到的内容还在，不自动重试', async () => {
    provider.respondWith({ text: '{"title":"旧', after: 'break' });
    const error = await failure(openModel().ask());
    expect(error).toMatchObject({ code: 'interrupted', partial: { raw: '{"title":"旧' } });
    expect(error.hint).toContain('扣费');
    expect(provider.requests).toHaveLength(1);
  });

  test.each([
    ['完全没有动静', false],
    ['只发保持连接用的内容', true],
  ])('长时间没有新内容就不再等：%s', async (_name, keepAlive) => {
    provider.respondWith({ text: '{"title":', after: 'hang', keepAlive });
    const error = await failure(openModel({ limits: HANG_LIMITS }).ask());
    expect(error).toMatchObject({ code: 'timeout', partial: { raw: '{"title":' } });
    expect(provider.requests).toHaveLength(1);
  });

  test('调用方取消时立刻停下', async () => {
    provider.respondWith({ text: '{"title":', after: 'hang' });
    const controller = new AbortController();
    const { model } = openModel();
    const error = await failure(
      model.generateJson({
        ...REQUEST,
        signal: controller.signal,
        onProgress: () => controller.abort(),
      }),
    );
    expect(error.code).toBe('interrupted');
    const early = await failure(model.generateJson({ ...REQUEST, signal: AbortSignal.abort() }));
    expect(early.code).toBe('unreachable');
    expect(provider.requests).toHaveLength(1);
  });

  const TYPES: Record<TextProtocol, Record<'auth' | 'model' | 'busy' | 'overloaded', string>> = {
    openai: {
      auth: 'invalid_api_key',
      model: 'model_not_found',
      busy: 'rate_limit_exceeded',
      overloaded: 'server_is_overloaded',
    },
    anthropic: {
      auth: 'authentication_error',
      model: 'not_found_error',
      busy: 'rate_limit_error',
      overloaded: 'overloaded_error',
    },
    bedrock: {
      auth: 'UnrecognizedClientException',
      model: 'ResourceNotFoundException',
      busy: 'ThrottlingException',
      overloaded: 'ServiceUnavailableException',
    },
  };
  test.each([
    ['密钥不对', 401, 'auth', 'unauthorized'],
    ['没有权限', 403, 'auth', 'unauthorized'],
    ['没有这个模型', 404, 'model', 'model_not_found'],
    ['用得太快', 429, 'busy', 'rate_limited'],
    ['供应商太忙', 503, 'overloaded', 'rate_limited'],
  ] as const)('%s（HTTP %i）', async (_name, status, kind, code) => {
    const type = TYPES[protocol][kind];
    provider.respondWith({
      status,
      body: { ...errorBody(protocol, type, `Authorization: Bearer ${KEY}`), __type: type },
    });
    const error = await failure(openModel().ask());
    expect(error).toMatchObject({ code, partial: null });
    expect(error.hint).not.toBe('');
    expect(provider.requests).toHaveLength(1);
  });

  const AFTER_RUN: Record<TextProtocol, [number, string, string][]> = {
    openai: [
      [400, 'json_validate_failed', 'Failed to generate JSON'],
      [400, 'invalid_request_error', 'Generated JSON does not match the expected schema'],
      [
        400,
        'invalid_request_error',
        'Could not finish the message because max_tokens or model output limit was reached',
      ],
      [424, 'failed_dependency', 'x'],
      [409, 'conflict', 'x'],
    ],
    anthropic: [
      [424, 'api_error', 'x'],
      [409, 'conflict_error', 'x'],
    ],
    bedrock: [
      [424, 'ModelErrorException', 'x'],
      [408, 'ModelTimeoutException', 'x'],
    ],
  };
  test.each(AFTER_RUN[protocol])(
    '模型可能已经运行过的错误（HTTP %i %s）：只发一次，说明可能已经扣费',
    async (status, type, message) => {
      const body = { ...errorBody(protocol, type, message), __type: type };
      provider.respondWith({ status, body });
      const { ask, remembered } = openModel();
      const error = await failure(ask());
      expect(error.code).toBe('interrupted');
      expect(error.hint).toContain('可能已经扣费');
      expect(provider.requests).toHaveLength(1);
      expect(remembered).toEqual([]);

      provider.respondWith({ status, body });
      expect(await probeTextModel(connection(), options())).toMatchObject({
        ok: false,
        problem: 'interrupted',
      });
      expect(provider.requests).toHaveLength(1);
    },
  );

  test.each([405, 410, 413, 451])(
    '没有执行、也和格式无关的 HTTP %i：不换一级再发',
    async (status) => {
      provider.respondWith({ status, body: errorBody(protocol, 'x', 'x') });
      expect((await failure(openModel().ask())).code).toBe('rejected');
      expect(provider.requests).toHaveLength(1);
    },
  );

  const STOPPED: Record<TextProtocol, string[]> = {
    openai: ['insufficient_system_resource', 'aborted', 'abort', 'tool_calls'],
    anthropic: ['pause_turn', 'tool_use', 'something_new'],
    bedrock: ['tool_use', 'malformed_tool_use', 'something_new'],
  };
  test.each(STOPPED[protocol])(
    '停止原因是 %s：内容再完整也不当成写完了，保留内容和用量',
    async (finish) => {
      provider.respondWith({ text: JSON_TEXT, finish });
      const { ask, remembered } = openModel();
      const error = await failure(ask());
      expect(error).toMatchObject({
        code: 'interrupted',
        partial: { raw: JSON_TEXT, usage: { outputTokens: 34 } },
      });
      expect(error.hint).toContain('可能已经扣费');
      expect(remembered).toEqual([]);

      provider.respondWith({ text: JSON_TEXT, finish });
      expect(await probeTextModel(connection(), options())).toMatchObject({
        problem: 'interrupted',
      });
      expect(provider.requests).toHaveLength(1);
    },
  );

  test('服务器内部出错：不知道有没有执行，不当成确定没有执行', async () => {
    provider.respondWith({ status: 500, body: errorBody(protocol, 'api_error', 'oops') });
    expect((await failure(openModel().ask())).code).toBe('interrupted');
    expect(provider.requests).toHaveLength(1);
  });

  test('模型拒绝回答', async () => {
    provider.respondWith({ text: '', finish: 'refused' });
    expect((await failure(openModel().ask())).code).toBe('refused');
  });

  test('超过输出上限：说明内容不完整，保留已经写出的部分和用量', async () => {
    provider.respondWith({ text: JSON_TEXT, finish: 'truncated' });
    expect(await failure(openModel().ask())).toMatchObject({
      code: 'truncated',
      partial: { raw: JSON_TEXT, usage: { outputTokens: 34 } },
    });
  });

  test('外面包了代码块或前后有多余的话时，取出里面唯一的 JSON', async () => {
    provider.respondWith({ text: `好的，拆好了：\n\`\`\`json\n${JSON_TEXT}\n\`\`\`\n请查看。` });
    expect((await openModel().ask()).value).toEqual(VALUE);
  });

  test('返回的不是 JSON：说明问题，下次改用低一级的约束，不自动重试', async () => {
    provider.respondWith({ text: '抱歉，我不太明白。' });
    const { ask, remembered } = openModel();
    expect(await failure(ask())).toMatchObject({
      code: 'invalid_json',
      partial: { raw: '抱歉，我不太明白。' },
    });
    expect(provider.requests).toHaveLength(1);
    expect(remembered).toEqual([LEVELS[protocol][1]]);

    // 已经确认能用的，不因为一次失败就降级。
    const confirmed = openModel({ formatLevel: 'json_schema' });
    await failure(confirmed.ask());
    expect(confirmed.remembered).toEqual([]);
  });

  test('没有给用量时为 null，内容照常使用', async () => {
    provider.respondWith({ text: JSON_TEXT, usage: null });
    expect(await openModel().ask()).toMatchObject({ value: VALUE, usage: null });
  });

  test('开始回答之后报错：可能已经扣费', async () => {
    const type =
      protocol === 'bedrock' ? 'serviceUnavailableException' : TYPES[protocol].overloaded;
    provider.respondWith({ text: '{"a"', errorInStream: { type, message: `busy ${KEY}` } });
    expect((await failure(openModel().ask())).code).toBe('interrupted');
  });

  test('错误里没有密钥，也没有供应商的原文和完整地址', async () => {
    const leak = `headers: {"authorization":"Bearer ${KEY}"}`;
    for (const answer of [
      { status: 400, body: errorBody(protocol, `bad_${KEY}`, leak) },
      { status: 401, body: errorBody(protocol, KEY, leak) },
      { status: 418, body: leak },
      { text: '', errorInStream: { type: KEY, message: leak } },
    ]) {
      provider.respondWith(answer);
      const error = await failure(openModel({ formatLevel: 'prompt' }).ask());
      const everything = [
        error.message,
        error.hint,
        error.stack,
        JSON.stringify(error),
        error.cause,
      ];
      expect(everything.join('\n')).not.toMatch(/Zx81|headers:|127\.0\.0\.1/);
      expect(error.cause).toBeUndefined();
    }
  });

  test('密钥像普通单词、又被当成错误编号写回来时，提示里也没有', async () => {
    const key = 'my_local_key';
    const model = createTextModel(
      { ...connection(), key },
      { ...options(), label: '测试', formatLevel: 'prompt' },
    );
    provider.respondWith({ status: 400, body: { ...errorBody(protocol, key, key), __type: key } });
    const error = await failure(model.generateJson(REQUEST));
    expect(error.code).toBe('rejected');
    expect(`${error.message}${error.stack}${JSON.stringify(error)}`).not.toContain(key);
  });

  test('模型把密钥原样说出来时，返回的原文里也没有', async () => {
    provider.respondWith({ text: JSON.stringify({ title: KEY }) });
    expect(JSON.stringify(await openModel().ask())).not.toContain(KEY);
  });

  describe('测试连接', () => {
    const answerFor = (level: FormatLevel) =>
      level === 'json_object'
        ? '{"ready":true}'
        : '{"studio_ready":true,"studio_mark":"green-fruit"}';
    const probe = () => probeTextModel(connection(), options());

    test.each(LEVELS[protocol])('找出能用的那一级：%s', async (level) => {
      provider.respondWith((request) => {
        const refused = refuseAbove(level)(request);
        return 'status' in refused ? refused : { text: answerFor(request.level) };
      });
      const result = await probe();
      expect(result).toMatchObject({ ok: true, problem: null, formatLevel: level });
      expect(result.usage).toEqual({ inputTokens: 120, outputTokens: 34, cachedInputTokens: 100 });
      expect(result.durationMs).toBeGreaterThan(0);
    });

    test('对方悄悄忽略格式约束时能看出来，用量是几次的总和', async () => {
      provider.respondWith((request) => ({
        text: request.level === 'prompt' ? answerFor('prompt') : '准备好了！',
      }));
      const rounds = LEVELS[protocol].length;
      expect(await probe()).toMatchObject({
        ok: true,
        formatLevel: 'prompt',
        usage: { inputTokens: 120 * rounds, outputTokens: 34 * rounds },
      });
    });

    test('怎么要求都不按格式回答时，说明连接没问题、模型不合适', async () => {
      provider.respondWith({ text: '准备好了！' });
      const result = await probe();
      expect(result).toMatchObject({ ok: false, problem: 'invalid_json', formatLevel: null });
      expect(result.message).toContain('换一个模型');
    });

    test('前面的请求已经执行过，后面才失败时，不说成没有花钱；用量不全时注明', async () => {
      let round = 0;
      provider.respondWith(() =>
        round++ === 0
          ? { text: '准备好了！' }
          : { status: 429, body: errorBody(protocol, 'x', 'x') },
      );
      const busy = await probe();
      expect(busy).toMatchObject({ problem: 'rate_limited', usage: { outputTokens: 34 } });
      expect(busy.message).toContain('已经发过 1 次请求，可能已经扣费');
      expect(busy.message).not.toContain('偏少');

      round = 0;
      provider.respondWith((request) =>
        round++ === 0
          ? { text: '准备好了！', usage: null }
          : { text: request.level === 'prompt' ? answerFor('prompt') : '不是 JSON' },
      );
      const partial = await probe();
      expect(partial.ok).toBe(true);
      expect(partial.message).toContain('有 1 次请求没有给用量');
      expect(partial.message).not.toContain('扣费');
    });

    test('一步步说明结果，没测到的不猜', async () => {
      const steps = async () => Object.values((await probe()).steps).join(' ');
      const types = TYPES[protocol];
      const refuse = (status: number, type: string) =>
        provider.respondWith({ status, body: { ...errorBody(protocol, type, 'x'), __type: type } });
      provider.respondWith((request) => ({ text: answerFor(request.level) }));
      expect(await steps()).toBe('ok ok ok ok');
      refuse(401, types.auth);
      expect(await steps()).toBe('ok bad unknown unknown');
      refuse(404, types.model);
      expect(await steps()).toBe('ok ok bad unknown');
      refuse(429, types.busy);
      expect(await steps()).toBe('ok unknown unknown unknown');
      provider.respondWith({ text: '准备好了！' });
      expect(await steps()).toBe('ok ok ok bad');
    });

    test('写不出合格的内容时接着试低一级；正式使用时不自动再发', async () => {
      if (protocol === 'openai') return;
      const finish =
        protocol === 'anthropic' ? 'schema_enforcement_failed' : 'malformed_model_output';
      const respond = (request: { level: FormatLevel }) =>
        request.level === 'prompt' ? { text: answerFor('prompt') } : { text: '', finish };
      provider.respondWith(respond);
      expect(await probe()).toMatchObject({ ok: true, formatLevel: 'prompt' });
      expect(provider.requests).toHaveLength(2);

      provider.respondWith(respond);
      expect((await failure(openModel().ask())).code).toBe('invalid_json');
      expect(provider.requests).toHaveLength(1);
    });

    test('测试的内容改不了，到了输出上限或被拒绝时，不叫人改动内容', async () => {
      provider.respondWith({ text: '', finish: 'truncated' });
      const truncated = await probe();
      expect(truncated).toMatchObject({ problem: 'truncated' });
      expect(truncated.message).toContain('一直在思考');
      expect(truncated.message).not.toContain('内容分开');
      provider.respondWith({ text: '', finish: 'refused' });
      const refused = await probe();
      expect(refused).toMatchObject({ problem: 'refused' });
      expect(refused.message).not.toContain('改动内容');
    });

    test('没有这个模型时，只有要填接口地址的才提示检查地址', async () => {
      const type = TYPES[protocol].model;
      provider.respondWith({
        status: 404,
        body: { ...errorBody(protocol, type, 'x'), __type: type },
      });
      const { message } = await probe();
      expect(message.includes('/v1')).toBe(protocol !== 'bedrock');
      expect(message.includes('区域')).toBe(protocol === 'bedrock');
    });

    test('没有执行过的请求不提扣费', async () => {
      provider.respondWith({ status: 429, body: errorBody(protocol, 'x', 'x') });
      expect((await probe()).message).not.toContain('扣费');
    });

    test('密钥不对时只试一次', async () => {
      const type = TYPES[protocol].auth;
      provider.respondWith({
        status: 401,
        body: { ...errorBody(protocol, type, KEY), __type: type },
      });
      expect(await probe()).toMatchObject({ ok: false, problem: 'unauthorized', usage: null });
      expect(provider.requests).toHaveLength(1);
    });
  });
});
