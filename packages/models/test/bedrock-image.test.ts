import {
  BusyError,
  type ImageRequest,
  NoImageError,
  RateLimitedError,
  RejectedError,
  RetryLaterError,
} from '@green-fruit/models';
import { createStabilityVendor } from '@green-fruit/models/images';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { type BedrockImages, startBedrockImages } from '../../../test/support/bedrock-images.ts';
import { makeImage } from '../../../test/support/images.ts';

const MODEL = 'us.stability.stable-image-control-structure-v1:0';
let fake: BedrockImages;
let base: Buffer;
beforeAll(async () => {
  fake = await startBedrockImages();
  base = await makeImage({ width: 1800, height: 1200 });
});
afterAll(() => fake.stop());
beforeEach(() => {
  fake.calls.length = 0;
});

const open = ({ key = null, timeoutMs }: { key?: string | null; timeoutMs?: number } = {}) =>
  createStabilityVendor(MODEL, {
    region: 'us-west-2',
    key,
    overrides: fake.overrides,
    ...(timeoutMs ? { timeoutMs } : {}),
  });
const request = (changes: Partial<ImageRequest> = {}): ImageRequest => ({
  jobId: 'job',
  operation: 'sheet',
  prompt: 'character turnaround sheet. young woman',
  avoid: 'text, watermark',
  seed: 41,
  strength: 0.6,
  stylePreset: null,
  aspectRatio: null,
  search: null,
  scenario: 'success',
  images: [base],
  ...changes,
});

test('三视图：照官方文档的字段发，返回的就是那张图', async () => {
  const picture = await makeImage({ width: 1800, height: 1200, color: '#445566' });
  fake.respondWith({ image: picture });
  const { image } = await open().generate(request());
  expect(Buffer.from(image).equals(picture)).toBe(true);
  expect(fake.calls).toHaveLength(1);
  expect(fake.calls[0]?.model).toBe(MODEL);
  // 服务器自己的身份，签名用图片的区域，不是供应商填的那个。
  expect(fake.calls[0]?.authorization).toContain('/us-west-2/bedrock/');
  expect(fake.calls[0]?.body).toEqual({
    image: base.toString('base64'),
    prompt: 'character turnaround sheet. young woman',
    negative_prompt: 'text, watermark',
    seed: 41,
    control_strength: 0.6,
    output_format: 'png',
  });
});

test('地点和换颜色各用自己的字段；填了密钥就只用密钥', async () => {
  const vendor = open({ key: 'bedrock-key-1234' });
  fake.respondWith({ image: base });
  await vendor.generate(
    request({
      operation: 'place',
      strength: 0.1,
      aspectRatio: '9:16',
      stylePreset: 'photographic',
    }),
  );
  await vendor.generate(
    request({
      operation: 'recolor',
      strength: null,
      avoid: '',
      search: 'hair',
      prompt: 'red hair',
    }),
  );
  const [place, recolor] = fake.calls;
  expect(place?.authorization).toBe('Bearer bedrock-key-1234');
  expect(place?.body).toMatchObject({
    fidelity: 0.1,
    aspect_ratio: '9:16',
    style_preset: 'photographic',
  });
  expect(place?.body).not.toHaveProperty('control_strength');
  expect(Object.keys(recolor?.body ?? {}).sort()).toEqual(
    ['image', 'output_format', 'prompt', 'seed', 'select_prompt'].sort(),
  );
  expect(recolor?.body.select_prompt).toBe('hair');
});

test.each([
  [
    '停用或太久没用',
    404,
    'ResourceNotFoundException',
    'Access denied. This Model is marked by provider as Legacy and you have not been actively using the model in the last 30 days.',
    RejectedError,
    '没有扣费',
  ],
  ['没有这个模型', 404, 'ResourceNotFoundException', '', RejectedError, '没有这个图片模型'],
  [
    '没有权限',
    403,
    'AccessDeniedException',
    'not authorized',
    RejectedError,
    'bedrock:InvokeModel',
  ],
  [
    '付款方式不行',
    403,
    'AccessDeniedException',
    'Model access is denied due to INVALID_PAYMENT_INSTRUMENT:A valid payment instrument must be provided.',
    RejectedError,
    '付款方式有问题',
  ],
  ['参数不对', 400, 'ValidationException', 'secret detail', RejectedError, '改一改提示词'],
  ['太频繁', 429, 'ThrottlingException', '', RateLimitedError, '限流'],
] as const)('确定没有执行：%s', async (_name, status, type, message, kind, words) => {
  fake.respondWith({ status, type, message });
  const error = await open()
    .generate(request())
    .catch((reason) => reason);
  expect(error).toBeInstanceOf(kind);
  expect(error.message).toContain(words);
  expect(error.message).not.toContain('secret detail');
  // 不自动重试。
  expect(fake.calls).toHaveLength(1);
});

test('供应商太忙和限流分开：没有写明收不收费，不当成确定没有执行', async () => {
  fake.respondWith({ status: 503, type: 'ServiceUnavailableException', message: 'secret detail' });
  const error = await open()
    .generate(request())
    .catch((reason) => reason);
  expect(error).toBeInstanceOf(BusyError);
  expect(error).not.toBeInstanceOf(RetryLaterError);
  expect(error.message).toBe('供应商太忙，没有收这次请求（错误码 503）');
  expect(fake.calls).toHaveLength(1);
});

test('连不上也确定没有执行', async () => {
  const vendor = createStabilityVendor(MODEL, {
    region: 'us-west-2',
    key: null,
    overrides: { ...fake.overrides, endpoint: 'http://127.0.0.1:1' },
  });
  await expect(vendor.generate(request())).rejects.toBeInstanceOf(RetryLaterError);
});

test.each([
  ['审核不通过', { finishReason: 'Filter reason: prompt' }, '内容审核没有通过提示词'],
  ['画出来的图没有通过', { finishReason: 'Filter reason: output image' }, '画出来的图'],
  ['没有画成', { finishReason: 'Inference error' }, '没有画成'],
  ['回答读不出来', { body: '<html>' }, '读不出来'],
  ['回答里没有图', { body: '{"images":[]}' }, '没有图'],
] as const)('处理过、但没有图：%s', async (_name, answer, words) => {
  fake.respondWith(answer);
  const error = await open()
    .generate(request())
    .catch((reason) => reason);
  expect(error).toBeInstanceOf(NoImageError);
  expect(error.message).toContain(words);
});

test.each([
  ['中途断开', 'disconnect', '断开'],
  ['等太久', 'hang', '很久'],
  ['供应商内部出错', { status: 500, type: 'InternalServerException' }, '可能已经扣费'],
  ['模型运行之后才出错', { status: 424, type: 'ModelErrorException' }, '可能已经扣费'],
] as const)('不知道有没有执行：%s', async (_name, answer, words) => {
  fake.respondWith(answer);
  const error = await open({ timeoutMs: 400 })
    .generate(request())
    .catch((reason) => reason);
  for (const kind of [RejectedError, RetryLaterError, NoImageError]) {
    expect(error).not.toBeInstanceOf(kind);
  }
  expect(error.message).toContain(words);
  expect(fake.calls).toHaveLength(1);
});
