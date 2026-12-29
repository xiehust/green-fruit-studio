import { randomBytes, randomUUID } from 'node:crypto';
import { type ModelRuntime, modelRuntimeFromEnv } from '@green-fruit/models/sand-ai';
import { openDefaultTextModel, openTextModel } from '@green-fruit/models/text';
import type { ModelSettings, Provider, TextModelSettings } from '@green-fruit/shared';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { type Studio, startStudio } from '../../../test/support/studio.ts';
import { startTextProvider, type TextProvider } from '../../../test/support/text-provider.ts';

const SECRETS_KEY = randomBytes(32).toString('hex');
const KEY = 'sk-very-secret-Zx81-7f3a';
const READY = '{"studio_ready":true,"studio_mark":"green-fruit"}';

let fake: TextProvider;
let studio: Studio;
let serverRuntime: ModelRuntime;
let admin: Awaited<ReturnType<Studio['signedIn']>>;
let member: Awaited<ReturnType<Studio['signedIn']>>;
const runtime = (secretsKey = SECRETS_KEY) =>
  modelRuntimeFromEnv({ SECRETS_KEY: secretsKey, MODEL_ALLOWED_HOSTS: fake.host });

beforeAll(async () => {
  fake = await startTextProvider('openai');
  serverRuntime = runtime();
  studio = await startStudio({ config: { models: serverRuntime } });
  admin = await studio.signedIn('admin', 'admin');
  member = await studio.signedIn('member', 'member');
});
afterAll(async () => {
  await studio.stop();
  await fake.stop();
});
beforeEach(() => fake.respondWith({ text: READY }));

let counter = 0;
const newInput = (overrides: object = {}) => ({
  requestId: randomUUID(),
  name: `供应商 ${++counter}`,
  protocol: 'openai',
  auth: 'bearer',
  baseUrl: fake.baseUrl,
  key: KEY,
  ...overrides,
});
const change = (version: number, changes: object) => ({
  version,
  saveId: randomUUID(),
  ...changes,
});
async function send<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: object,
  status = 200,
): Promise<T> {
  const response = await admin.send(method, url, { body });
  expect([response.statusCode, response.body]).toEqual([status, expect.anything()]);
  return response.body ? response.json() : (undefined as T);
}
const newProvider = (overrides: object = {}) =>
  send<Provider>('POST', '/api/providers', newInput(overrides), 201);
const newModel = (providerId: string, overrides: object = {}) =>
  send<TextModelSettings>(
    'POST',
    `/api/providers/${providerId}/models`,
    { requestId: randomUUID(), name: `model-${++counter}`, ...overrides },
    201,
  );
const read = (id: string) => send<Provider>('GET', `/api/providers/${id}`);
const settings = () => send<ModelSettings>('GET', '/api/model-settings');

/** 整个数据库里的全部内容，二进制的列写成十六进制。 */
async function dumpDatabase(): Promise<string> {
  const { rows: tables } = await sql<{ name: string }>`
    select table_name as name from information_schema.tables where table_schema = 'public'
  `.execute(studio.db);
  let dump = '';
  for (const { name } of tables) {
    const { rows } = await sql
      .raw(`select row_to_json(t)::text as line from "${name}" t`)
      .execute(studio.db);
    dump += rows.map((row) => (row as { line: string }).line).join('\n');
  }
  return dump;
}

test('只有管理员能用，读取也一样', async () => {
  const provider = await newProvider();
  const model = await newModel(provider.id);
  for (const [method, url] of [
    ['GET', '/api/model-settings'],
    ['POST', '/api/providers'],
    ['GET', `/api/providers/${provider.id}`],
    ['PATCH', `/api/providers/${provider.id}`],
    ['DELETE', `/api/providers/${provider.id}`],
    ['POST', `/api/providers/${provider.id}/disable`],
    ['POST', `/api/providers/${provider.id}/restore`],
    ['POST', `/api/providers/${provider.id}/models`],
    ['PATCH', `/api/text-models/${model.id}`],
    ['DELETE', `/api/text-models/${model.id}`],
    ['POST', `/api/text-models/${model.id}/disable`],
    ['POST', `/api/text-models/${model.id}/restore`],
    ['POST', `/api/text-models/${model.id}/test`],
    ['PATCH', '/api/purposes/split_script'],
    ['PATCH', '/api/purposes/look_image'],
    ['PATCH', '/api/purposes/location_image'],
    ['PATCH', '/api/video-default'],
  ] as const) {
    const response = await member.send(method, url, { body: {} });
    expect([method, url, response.statusCode]).toEqual([method, url, 403]);
  }
  expect(fake.requests).toHaveLength(0);
});

test('新建、列出和修改供应商和模型，只返回密钥的末 4 位', async () => {
  const provider = await newProvider({ baseUrl: `${fake.baseUrl}/chat/completions` });
  expect(provider).toMatchObject({
    protocol: 'openai',
    baseUrl: fake.baseUrl,
    key: { last4: '7f3a', usable: true, problem: null },
    version: 1,
    models: [],
  });
  const model = await newModel(provider.id, { inputPerMillionCents: 200, seesImages: true });
  expect(model).toMatchObject({
    seesImages: true,
    inputPerMillionCents: 200,
    outputPerMillionCents: null,
    formatLevel: null,
    lastTest: null,
  });

  const renamed = await send<Provider>(
    'PATCH',
    `/api/providers/${provider.id}`,
    change(1, { name: '改名后的' }),
  );
  expect(renamed).toMatchObject({ name: '改名后的', version: 2, key: { usable: true } });
  const priced = await send<TextModelSettings>(
    'PATCH',
    `/api/text-models/${model.id}`,
    change(1, { outputPerMillionCents: 800 }),
  );
  expect(priced).toMatchObject({ inputPerMillionCents: 200, outputPerMillionCents: 800 });
  expect((await settings()).providers).toContainEqual({ ...renamed, models: [priced] });
});

test('同一个请求只新建一次；重名、版本冲突都说清楚', async () => {
  const input = newInput();
  const responses = await Promise.all(
    [1, 2, 3].map(() => admin.send('POST', '/api/providers', { body: input })),
  );
  expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 200, 201]);
  const provider = responses[0]?.json() as Provider;
  expect(provider.saveId).toBe(input.requestId);
  await send('POST', '/api/providers', newInput({ name: input.name }), 409);

  const model = await newModel(provider.id);
  for (const [url, what] of [
    [`/api/providers/${provider.id}`, { name: '第一次' }],
    [`/api/text-models/${model.id}`, { seesImages: true }],
  ] as const) {
    const first = change(1, what);
    await send('PATCH', url, first);
    const conflict = await admin.send('PATCH', url, { body: change(1, what) });
    expect([conflict.statusCode, conflict.json()]).toEqual([
      409,
      expect.objectContaining({
        error: 'version_conflict',
        latest: expect.objectContaining({ version: 2, saveId: first.saveId }),
      }),
    ]);
  }
});

test('存进去的密钥，在数据库、日志、接口响应和错误信息里都搜不到', async () => {
  const provider = await newProvider();
  const model = await newModel(provider.id);
  const bodies: string[] = [];
  const record = async (...args: Parameters<typeof admin.send>) => {
    const response = await admin.send(...args);
    bodies.push(response.body, JSON.stringify(response.headers));
  };
  const url = `/api/providers/${provider.id}`;
  await record('GET', '/api/model-settings');
  await record('PATCH', url, { body: change(1, { name: '换名字', key: `${KEY}-new-9c2d` }) });
  await record('PATCH', url, { body: change(1, { name: '冲突', key: KEY }) });
  await record('PATCH', url, { body: change(2, { key: KEY, extra: KEY }) });
  await record('PATCH', url, { body: change(2, { key: `${KEY} 空格` }) });
  // 供应商把请求头原样写进错误信息。
  for (const answer of [
    { status: 401, body: { error: { message: `Authorization: Bearer ${KEY}`, code: KEY } } },
    {
      status: 400,
      body: { error: { message: `Bearer ${KEY}-new-9c2d`, type: `${KEY}-new-9c2d` } },
    },
    { text: `${KEY}-new-9c2d` },
    { text: '', errorInStream: { type: `${KEY}-new-9c2d`, message: KEY } },
  ]) {
    fake.respondWith(answer);
    await record('POST', `/api/text-models/${model.id}/test`);
    expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${KEY}-new-9c2d`);
  }

  const dump = await dumpDatabase();
  expect(dump).toContain(provider.id);
  const secret = Buffer.from(KEY);
  const places = { dump, logs: studio.logs.join('\n'), bodies: bodies.join('\n') };
  for (const [place, content] of Object.entries(places)) {
    expect(content.length, place).toBeGreaterThan(100);
    for (const form of [
      KEY,
      'Zx81',
      secret.toString('hex'),
      secret.toString('base64').slice(0, 28),
    ]) {
      expect(content.includes(form), `${place} 里有密钥`).toBe(false);
    }
  }
  expect(dump).not.toContain(SECRETS_KEY);
});

test('每次加密的结果都不同；密文挪给别的供应商，或单独改地址，都解不开', async () => {
  const [one, two] = [await newProvider(), await newProvider()];
  const rows = await studio.db
    .selectFrom('providers')
    .selectAll()
    .where('id', 'in', [one.id, two.id])
    .execute();
  const source = rows.find((row) => row.id === one.id);
  const target = rows.find((row) => row.id === two.id);
  expect(source?.key_ciphertext?.equals(target?.key_ciphertext as Buffer)).toBe(false);
  expect(source?.key_nonce?.equals(target?.key_nonce as Buffer)).toBe(false);

  await studio.db
    .updateTable('providers')
    .set({ key_ciphertext: source?.key_ciphertext ?? null, key_nonce: source?.key_nonce ?? null })
    .where('id', '=', two.id)
    .execute();
  await studio.db
    .updateTable('providers')
    .set({ base_url: `http://${fake.host}/stolen` })
    .where('id', '=', one.id)
    .execute();
  for (const { id } of [one, two]) {
    expect((await read(id)).key).toMatchObject({
      usable: false,
      problem: expect.stringContaining('重新填写'),
    });
    const model = await newModel(id);
    const tested = await send<TextModelSettings>('POST', `/api/text-models/${model.id}/test`);
    expect(tested.lastTest).toMatchObject({ ok: false, problem: 'unauthorized' });
  }
  expect(fake.requests).toHaveLength(0);

  // 重新填写之后恢复正常。
  const fixed = await send<Provider>('PATCH', `/api/providers/${two.id}`, change(1, { key: KEY }));
  expect(fixed.key).toMatchObject({ usable: true });
});

test('在数据库里单独改接口类型、鉴权方式或区域，密钥都解不开', async () => {
  const address = `http://${fake.host}`;
  const bedrock = { protocol: 'bedrock', baseUrl: null, region: 'us-east-1' };
  for (const [input, tampered] of [
    [{ baseUrl: address }, { protocol: 'anthropic' }],
    [{ protocol: 'anthropic', baseUrl: address }, { auth: 'x_api_key' }],
    [bedrock, { region: 'cn-north-1' }],
  ] as const) {
    const provider = await newProvider(input);
    expect(provider.key?.usable).toBe(true);
    await studio.db.updateTable('providers').set(tampered).where('id', '=', provider.id).execute();
    expect((await read(provider.id)).key?.usable).toBe(false);
  }
});

test('换了主密钥或没有主密钥时能认出来，其他设置照常显示', async () => {
  const provider = await newProvider();
  const model = await newModel(provider.id);
  for (const [secretsKey, reason] of [
    [randomBytes(32).toString('hex'), '主密钥换过了'],
    ['', '没有配置主密钥'],
  ] as const) {
    const error = await openTextModel(studio.db, runtime(secretsKey), model.id).catch((e) => e);
    expect(error).toMatchObject({ code: 'unauthorized', hint: expect.stringContaining(reason) });
  }
});

test('没有主密钥时服务照常运行，只是不能保存密钥，并写明怎么生成', async () => {
  const without = await startStudio({ config: { models: runtime('') } });
  try {
    const client = await without.signedIn('admin', 'admin');
    const list = (await client.send('GET', '/api/model-settings')).json();
    expect(list).toMatchObject({
      canSaveKeys: false,
      keyProblem: expect.stringContaining('openssl rand -hex 32'),
    });
    const refused = await client.send('POST', '/api/providers', { body: newInput() });
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'secrets_key_missing']);
    const aws = newInput({
      protocol: 'bedrock',
      auth: 'aws',
      baseUrl: null,
      region: 'us-east-1',
      key: undefined,
    });
    expect((await client.send('POST', '/api/providers', { body: aws })).statusCode).toBe(201);
  } finally {
    await without.stop();
  }
});

test('改接口类型、地址或鉴权方式时，必须同时填新密钥', async () => {
  const provider = await newProvider();
  const url = `/api/providers/${provider.id}`;
  for (const changes of [
    { baseUrl: `http://${fake.host}/other` },
    { protocol: 'anthropic' },
    { protocol: 'bedrock', region: 'us-east-1' },
  ]) {
    const response = await admin.send('PATCH', url, { body: change(1, changes) });
    expect([response.statusCode, response.json().error]).toEqual([400, 'key_required']);
  }
  expect(await read(provider.id)).toEqual(provider);

  // 地址只是写法不同，不算改。
  const same = await send<Provider>('PATCH', url, change(1, { baseUrl: `${fake.baseUrl}/` }));
  expect(same).toMatchObject({ version: 2, key: { usable: true } });
  const moved = await send<Provider>(
    'PATCH',
    url,
    change(2, { protocol: 'anthropic', auth: 'x_api_key', key: 'another-key-5e6f' }),
  );
  expect(moved).toMatchObject({ protocol: 'anthropic', key: { last4: '5e6f', usable: true } });
  const switched = await send<Provider>(
    'PATCH',
    url,
    change(3, { protocol: 'bedrock', auth: 'aws', region: 'us-west-2' }),
  );
  expect(switched).toMatchObject({ baseUrl: null, region: 'us-west-2', key: null });
});

test('只改接口类型、只改鉴权方式或只改区域，也都要重新填密钥', async () => {
  const address = `http://${fake.host}`;
  for (const [input, changes] of [
    [{ baseUrl: address }, { protocol: 'anthropic' }],
    [{ protocol: 'anthropic', baseUrl: address }, { auth: 'x_api_key' }],
    [{ protocol: 'bedrock', baseUrl: null, region: 'us-east-1' }, { region: 'cn-north-1' }],
  ] as const) {
    const provider = await newProvider(input);
    const url = `/api/providers/${provider.id}`;
    const response = await admin.send('PATCH', url, { body: change(1, changes) });
    expect([changes, response.statusCode, response.json().error]).toEqual([
      changes,
      400,
      'key_required',
    ]);
    const moved = await send<Provider>('PATCH', url, change(1, { ...changes, key: KEY }));
    expect(moved.key?.usable).toBe(true);
  }
  // 用服务器身份的没有密钥，改区域不用填。
  const aws = await newProvider({
    protocol: 'bedrock',
    auth: 'aws',
    baseUrl: null,
    region: 'us-east-1',
    key: undefined,
  });
  await send('PATCH', `/api/providers/${aws.id}`, change(1, { region: 'us-west-2' }));
});

/** 等到有这么多个查询在等锁。 */
const waitForLocks = (count: number) =>
  expect
    .poll(async () => {
      const { rows } = await sql<{ waiting: number }>`
        select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`.execute(studio.db);
      return rows[0]?.waiting;
    })
    .toBe(count);

test('两个修改同时到达，只有一个成功', async () => {
  const provider = await newProvider();
  const url = `/api/providers/${provider.id}`;
  const responses = await studio.db.transaction().execute(async (trx) => {
    // 先占住这一行，让两个修改都停在同一个地方，再一起放行。
    await trx
      .selectFrom('providers')
      .select('id')
      .where('id', '=', provider.id)
      .forUpdate()
      .execute();
    const pending = ['甲改的', '乙改的'].map((name) =>
      admin.send('PATCH', url, { body: change(1, { name }) }),
    );
    await waitForLocks(2);
    return pending;
  });
  const codes = (await Promise.all(responses)).map((response) => response.statusCode);
  expect(codes.sort()).toEqual([200, 409]);
  expect((await read(provider.id)).version).toBe(2);
});

test('新地址正在保存时，旧地址的测试结果不会记到它上面', async () => {
  const provider = await newProvider();
  const model = await newModel(provider.id);
  const opened = await openTextModel(studio.db, runtime(), model.id);
  fake.respondWith({ text: READY });
  const [testing, asking] = await studio.db.transaction().execute(async (trx) => {
    // 和保存新地址的事务做同样的事，但等到两次请求都要写结果时才提交。
    await trx
      .updateTable('providers')
      .set({ base_url: 'https://new.example', version: 2 })
      .where('id', '=', provider.id)
      .execute();
    await trx
      .updateTable('text_models')
      .set({ format_level: null, last_test: null })
      .where('id', '=', model.id)
      .execute();
    const pending = [
      admin.send('POST', `/api/text-models/${model.id}/test`),
      opened.model.generateJson({
        system: '说明',
        user: '内容',
        schema: { name: 'x', json: { type: 'object', properties: {} } },
        maxOutputTokens: 100,
      }),
    ] as const;
    await waitForLocks(2);
    return pending;
  });
  expect((await testing).statusCode).toBe(409);
  expect((await asking).value).toMatchObject({ studio_ready: true });
  expect((await read(provider.id)).models[0]).toMatchObject({ formatLevel: null, lastTest: null });
});

test('去掉放行之后，仍然能改供应商的名称，但不能再用这个地址', async () => {
  const provider = await newProvider();
  const url = `/api/providers/${provider.id}`;
  const allowed = serverRuntime.allowedHosts as Set<string>;
  allowed.delete(fake.host);
  try {
    const renamed = await send<Provider>('PATCH', url, change(1, { name: '只改名称' }));
    expect(renamed).toMatchObject({ name: '只改名称', baseUrl: fake.baseUrl, version: 2 });
    for (const changes of [{ key: KEY }, { baseUrl: fake.baseUrl }]) {
      expect((await admin.send('PATCH', url, { body: change(2, changes) })).statusCode).toBe(400);
    }
    const model = await newModel(provider.id);
    const tested = await send<TextModelSettings>('POST', `/api/text-models/${model.id}/test`);
    expect(tested.lastTest).toMatchObject({ ok: false, problem: 'unreachable' });
    expect(fake.requests).toHaveLength(0);
  } finally {
    allowed.add(fake.host);
  }
});

test.each([
  ['没有密钥', { key: undefined }, 'key_required'],
  ['密钥里有空格', { key: 'abcd efgh ijkl' }, 'invalid_input'],
  ['接口和鉴权方式不配', { auth: 'x_api_key' }, 'invalid_input'],
  ['不用密钥却填了', { auth: 'none' }, 'invalid_input'],
  ['没有地址', { baseUrl: null }, 'invalid_input'],
  ['没有放行的内网地址', { baseUrl: 'http://192.168.1.9:8000/v1' }, 'invalid_input'],
  ['云主机元数据地址', { baseUrl: 'https://169.254.169.254/v1' }, 'invalid_input'],
  ['地址里带着密码', { baseUrl: 'https://user:pass@api.example.com' }, 'invalid_input'],
  ['OpenAI 兼容却填了区域', { region: 'us-east-1' }, 'invalid_input'],
  [
    '区域里夹带别的地址',
    { protocol: 'bedrock', baseUrl: null, region: 'us-east-1.evil.example/' },
    'invalid_input',
  ],
])('新建时拒绝：%s', async (_name, overrides, error) => {
  const response = await admin.send('POST', '/api/providers', { body: newInput(overrides) });
  expect([response.statusCode, response.json().error]).toEqual([400, error]);
  expect(response.json().message).not.toBe('');
});

test('测试连接：保存结果和能用的格式约束，不影响正在编辑的版本', async () => {
  const provider = await newProvider();
  const model = await newModel(provider.id);
  const url = `/api/text-models/${model.id}`;
  const tested = await send<TextModelSettings>('POST', `${url}/test`);
  expect(tested).toMatchObject({
    version: 1,
    saveId: model.saveId,
    formatLevel: 'json_schema',
    lastTest: {
      ok: true,
      problem: null,
      message: expect.stringContaining('连接正常'),
      usage: { inputTokens: 120, outputTokens: 34, cachedInputTokens: 100 },
    },
  });
  expect((await read(provider.id)).models).toEqual([tested]);

  // 失败时换成新的结果，但保留以前记住的那一级。
  fake.respondWith({ status: 429, body: {} });
  const busy = await send<TextModelSettings>('POST', `${url}/test`);
  expect(busy).toMatchObject({
    formatLevel: 'json_schema',
    lastTest: { ok: false, problem: 'rate_limited' },
  });

  // 只改单价，结果还在；换了模型名或密钥，以前的结果不再适用。
  const priced = await send<TextModelSettings>(
    'PATCH',
    url,
    change(1, { inputPerMillionCents: 1 }),
  );
  expect(priced.lastTest).not.toBeNull();
  const renamed = await send<TextModelSettings>('PATCH', url, change(2, { name: 'another-model' }));
  expect(renamed).toMatchObject({ formatLevel: null, lastTest: null });
  fake.respondWith({ text: READY });
  await send('POST', `${url}/test`);
  await send('PATCH', `/api/providers/${provider.id}`, change(1, { key: 'new-key-1234567' }));
  expect((await read(provider.id)).models[0]).toMatchObject({ formatLevel: null, lastTest: null });
});

test('停止服务时不等正在进行的测试连接', async () => {
  const stopping = await startStudio({ config: { models: runtime() } });
  const client = await stopping.signedIn('admin', 'admin');
  const provider: Provider = (
    await client.send('POST', '/api/providers', { body: newInput() })
  ).json();
  const model: TextModelSettings = (
    await client.send('POST', `/api/providers/${provider.id}/models`, {
      body: { requestId: randomUUID(), name: 'slow' },
    })
  ).json();
  const arrived = Promise.withResolvers<void>();
  fake.respondWith(() => {
    arrived.resolve();
    return { text: '{', after: 'hang' };
  });
  const testing = client.send('POST', `/api/text-models/${model.id}/test`);
  await arrived.promise;
  await stopping.app.close();
  expect((await testing).json().lastTest).toMatchObject({ ok: false, problem: 'interrupted' });
  await stopping.stop();
});

test('以前保存的测试结果没有后来才加的字段时，读出来是补齐的', async () => {
  const provider = await newProvider();
  const model = await newModel(provider.id);
  const old = {
    ok: true,
    problem: null,
    message: '连接正常。格式约束：按给定格式输出',
    formatLevel: 'json_schema',
    usage: null,
    durationMs: 12,
    testedAt: '2026-12-29T02:30:00.000Z',
  };
  await studio.db
    .updateTable('text_models')
    .set({ last_test: JSON.stringify(old) })
    .where('id', '=', model.id)
    .execute();
  expect((await read(provider.id)).models[0]?.lastTest).toEqual({
    ...old,
    steps: { connect: 'unknown', auth: 'unknown', model: 'unknown', format: 'unknown' },
  });
});

test('测试期间设置被改过时，不保存这次的结果', async () => {
  const provider = await newProvider();
  const model = await newModel(provider.id);
  let changed: Promise<unknown> | undefined;
  // 改好之后供应商才回答，否则机器忙时，测试可能先结束。
  fake.respondWith(async () => {
    changed ??= send(
      'PATCH',
      `/api/providers/${provider.id}`,
      change(1, { name: `改 ${counter}` }),
    );
    await changed;
    return { text: '不是 JSON' };
  });
  const response = await admin.send('POST', `/api/text-models/${model.id}/test`);
  await changed;
  expect(response.statusCode).toBe(409);
  expect((await read(provider.id)).models[0]).toMatchObject({ lastTest: null, formatLevel: null });
});

test('设默认模型后能直接打开使用，记住能用的格式约束', async () => {
  const provider = await newProvider({ name: '我的供应商' });
  const model = await newModel(provider.id, {
    name: 'writer-1',
    inputPerMillionCents: 100_000,
    outputPerMillionCents: 200_000,
  });
  const purposeOf = async () => (await settings()).purposes[0];
  const before = await purposeOf();
  expect(before).toMatchObject({ purpose: 'split_script', modelId: null });
  const open = () => openDefaultTextModel(studio.db, runtime(), 'split_script');
  await expect(open()).rejects.toMatchObject({
    code: 'model_not_found',
    hint: expect.stringContaining('拆剧本'),
  });

  const url = '/api/purposes/split_script';
  const chosen = change(before?.version ?? 0, { modelId: model.id });
  await send('PATCH', url, chosen);
  expect(await purposeOf()).toMatchObject({ modelId: model.id, saveId: chosen.saveId });
  await send('PATCH', url, chosen, 409);
  await send('PATCH', url, change(2, { modelId: randomUUID() }), 404);

  fake.respondWith((request) =>
    request.level === 'json_schema' ? { status: 400, body: {} } : { text: '{"a":1}' },
  );
  const opened = await open();
  expect(opened).toMatchObject({ id: model.id, model: { simulated: false } });
  expect(opened.model.label).toBe('我的供应商 · writer-1');
  const result = await opened.model.generateJson({
    system: '说明',
    user: '内容',
    schema: { name: 'x', json: { type: 'object', properties: {} } },
    maxOutputTokens: 100,
  });
  expect(result).toMatchObject({ value: { a: 1 }, model: 'writer-1' });
  expect(opened.costCents(result.usage)).toBe(19);
  expect((await read(provider.id)).models[0]).toMatchObject({
    formatLevel: 'json_object',
    version: 1,
  });

  // 正在用作默认的不能删除；停用后打不开，也不能再设为默认。
  for (const target of [`/api/text-models/${model.id}`, `/api/providers/${provider.id}`]) {
    const refused = await admin.send('DELETE', target);
    expect([refused.statusCode, refused.json().message]).toEqual([
      409,
      expect.stringContaining('默认模型'),
    ]);
  }
  await send('POST', `/api/providers/${provider.id}/disable`);
  await expect(open()).rejects.toMatchObject({ hint: expect.stringContaining('停用') });
  const disabled = await admin.send('PATCH', url, { body: change(2, { modelId: model.id }) });
  expect([disabled.statusCode, disabled.json().error]).toEqual([409, 'disabled']);
  await send('PATCH', url, change(2, { modelId: null }));
  await send('DELETE', `/api/providers/${provider.id}`, undefined, 204);
});

test('没有用过的能删除；被任务引用过的只能停用', async () => {
  // 任务表由别的功能建立，这里只用同样的外键代表它。
  await sql`create table if not exists test_uses (model_id uuid references text_models (id))`.execute(
    studio.db,
  );
  const provider = await newProvider();
  const [used, unused] = [await newModel(provider.id), await newModel(provider.id)];
  await sql`insert into test_uses values (${used.id})`.execute(studio.db);

  expect((await admin.send('DELETE', `/api/text-models/${unused.id}`)).statusCode).toBe(204);
  for (const url of [`/api/text-models/${used.id}`, `/api/providers/${provider.id}`]) {
    const refused = await admin.send('DELETE', url);
    expect([refused.statusCode, refused.json()]).toEqual([
      409,
      { error: 'in_use', message: expect.stringContaining('只能停用') },
    ]);
    const disabled = await send<{ disabledAt: string }>('POST', `${url}/disable`);
    expect(disabled.disabledAt).not.toBeNull();
    expect(await send('POST', `${url}/disable`)).toMatchObject({ disabledAt: disabled.disabledAt });
    expect(await send('POST', `${url}/restore`)).toMatchObject({ disabledAt: null, version: 1 });
  }

  const other = await newProvider();
  await newModel(other.id);
  expect((await admin.send('DELETE', `/api/providers/${other.id}`)).statusCode).toBe(204);
  expect((await admin.send('GET', `/api/providers/${other.id}`)).statusCode).toBe(404);
  expect((await admin.send('DELETE', `/api/providers/${other.id}`)).statusCode).toBe(404);
});
