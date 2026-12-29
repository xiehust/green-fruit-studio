import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';

type Json = Record<string, unknown>;

/**
 * 从模型的回答里取出 JSON。整段就是 JSON 时直接用；外面包了代码块或前后有多余的话时，
 * 里面必须恰好有一个完整的 JSON 对象，多于一个就不知道该用哪个，不猜。
 */
export function extractJson(raw: string): { value: unknown } | null {
  // 有的模型把思考过程写在正文前面。
  const text = raw.replace(/^\s*<think>[\s\S]*?<\/think>/, '').trim();
  const whole = parse(text);
  if (whole) return whole;

  let found: { value: unknown } | null = null;
  for (let start = nextOpening(text, 0); start >= 0; ) {
    const end = closingOf(text, start);
    // 到最后都没有合上：内容不完整。里面的小块不能当成完整的结果。
    if (end < 0) return null;
    const part = text.slice(start, end + 1);
    const parsed = parse(part);
    if (parsed && part.startsWith('{')) {
      if (found) return null;
      found = parsed;
    } else if (!parsed && part.indexOf('{', 1) > 0) {
      return null;
    }
    start = nextOpening(text, end + 1);
  }
  return found;
}

function parse(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
}

function nextOpening(text: string, from: number): number {
  for (let index = from; index < text.length; index++) {
    if (text[index] === '{' || text[index] === '[') return index;
  }
  return -1;
}

/** 和 start 处的括号配对的那一个，跳过字符串里的括号。没有合上时返回 -1。 */
function closingOf(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (char === '\\') index++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') {
      depth--;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/**
 * 改成各家都接受的写法：每个对象都写明不能有别的字段，oneOf 换成 anyOf，
 * 长度和大小的限制挪进说明文字。没有强制的限制由调用方自己核对。
 */
export function portableSchema(json: Json): Json {
  return withTypes(jsonSchemaOutputFormat(json as never).schema as Json);
}

/** OpenAI 要求每一处都写 type，包括只列出可选值的地方。 */
function withTypes(schema: Json): Json {
  const map = (value: unknown) =>
    Object.fromEntries(
      Object.entries(value as Record<string, Json>).map(([key, one]) => [key, withTypes(one)]),
    );
  const values =
    (schema.enum as unknown[] | undefined) ?? ('const' in schema ? [schema.const] : []);
  const types = [...new Set(values.map((one) => (one === null ? 'null' : typeof one)))];
  return {
    ...schema,
    ...(types.length > 0 ? { type: types.length === 1 ? types[0] : types } : {}),
    ...(schema.properties ? { properties: map(schema.properties) } : {}),
    ...(schema.$defs ? { $defs: map(schema.$defs) } : {}),
    ...(schema.items ? { items: withTypes(schema.items as Json) } : {}),
    ...(schema.anyOf ? { anyOf: (schema.anyOf as Json[]).map(withTypes) } : {}),
    ...(schema.allOf ? { allOf: (schema.allOf as Json[]).map(withTypes) } : {}),
  };
}

/** 是不是每个字段都必填。OpenAI 的严格模式只接受这样的格式。 */
export function isStrict(schema: Json): boolean {
  const properties = Object.entries((schema.properties ?? {}) as Record<string, Json>);
  const required = new Set((schema.required ?? []) as string[]);
  const inner = [
    ...properties.map(([, one]) => one),
    ...Object.values((schema.$defs ?? {}) as Record<string, Json>),
    ...((schema.anyOf ?? []) as Json[]),
    ...(schema.items ? [schema.items as Json] : []),
  ];
  return properties.every(([key]) => required.has(key)) && !schema.allOf && inner.every(isStrict);
}

/** 在提示词里写明格式。每一级都写，因为有的兼容服务会悄悄忽略不认识的参数。 */
export const formatInstructions = (schema: Json) =>
  `只输出一个 JSON 对象：不要解释，不要用代码块包起来，前后不要有别的文字。它必须符合下面这份 JSON Schema：\n${JSON.stringify(schema)}`;
