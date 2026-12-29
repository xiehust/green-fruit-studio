import { expect, test } from 'vitest';
import { z } from 'zod';
import { extractJson, isStrict, portableSchema } from '../src/text/json.ts';

test.each([
  ['整段就是 JSON', '{"a":1}', { a: 1 }],
  ['前后有空白', '\n {"a":1}\n', { a: 1 }],
  ['包在代码块里', '```json\n{"a":1}\n```', { a: 1 }],
  ['前后有话', '好的：{"a":{"b":[1]}} 完成', { a: { b: [1] } }],
  ['字符串里有括号和引号', '看：{"a":"} \\" {"}', { a: '} " {' }],
  ['前面写了思考过程', '<think>先想 {"a":0}</think>\n{"a":1}', { a: 1 }],
  ['话里有别的括号', '按 {名字} 和 [注1]、[2] 拆：{"a":1}', { a: 1 }],
])('能取出：%s', (_name, raw, value) => {
  expect(extractJson(raw)).toEqual({ value });
});

test.each([
  ['没有 JSON', '抱歉'],
  ['空的', ''],
  ['两段 JSON，不知道用哪个', '{"a":1}\n{"a":2}'],
  ['没有写完，里面的小块不能当成结果', '{"a":{"b":1},"c":'],
  ['外层写错了，里面的小块也不能用', '好的 {"a":{"b":1}, oops}'],
  ['只有数组', '结果：[{"a":1}]'],
])('不能用：%s', (_name, raw) => {
  expect(extractJson(raw)).toBeNull();
});

test('大量没有合上的括号也很快', () => {
  const startedAt = performance.now();
  expect(extractJson('{'.repeat(2_000_000))).toBeNull();
  expect(performance.now() - startedAt).toBeLessThan(1000);
});

test('Zod 生成的格式改成各家都接受的写法', () => {
  const schema = portableSchema(
    z.toJSONSchema(
      z.object({
        name: z.string().min(1).max(10),
        size: z.enum(['near', 'far']),
        kind: z.literal('shot'),
        count: z.int().min(0).max(9).nullable(),
        parts: z
          .array(
            z.discriminatedUnion('type', [
              z.object({ type: z.literal('a') }),
              z.object({ type: z.literal('b') }),
            ]),
          )
          .max(5),
      }),
    ),
  );
  const text = JSON.stringify(schema);
  for (const keyword of ['"oneOf":', '"maxLength":', '"minimum":', '"maxItems":', '"$schema":']) {
    expect(text).not.toContain(keyword);
  }
  expect(schema).toMatchObject({
    type: 'object',
    additionalProperties: false,
    properties: { size: { type: 'string', enum: ['near', 'far'] }, kind: { type: 'string' } },
  });
  expect((schema.properties as { name: { description: string } }).name.description).toContain(
    'maxLength: 10',
  );
  expect(isStrict(schema)).toBe(true);
  expect(
    isStrict(
      portableSchema(
        z.toJSONSchema(z.object({ a: z.array(z.object({ b: z.string().optional() })) })),
      ),
    ),
  ).toBe(false);
});
