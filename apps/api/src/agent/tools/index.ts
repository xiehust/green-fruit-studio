import { z } from 'zod';
import { candidateTools } from './candidates.ts';
import { finalTools } from './final.ts';
import { generateTools } from './generate.ts';
import { scriptTools } from './scripts.ts';
import { settingTools } from './settings.ts';
import { shotTools } from './shots.ts';
import { inputOf, type Tool } from './tool.ts';
import { workTools } from './works.ts';

export const TOOLS: readonly Tool[] = [
  ...workTools,
  ...scriptTools,
  ...settingTools,
  ...shotTools,
  ...generateTools,
  ...candidateTools,
  ...finalTools,
];

/** 给连接的那一头看的一个工具，写法照 MCP 的规定。 */
export interface ToolSpec {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; [key: string]: unknown };
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

/** 全部工具的说明。都只碰这台电脑上的 studio，所以 openWorldHint 都是 false。 */
export const describeTools = (): ToolSpec[] =>
  TOOLS.map((tool) => {
    const { $schema, ...schema } = z.toJSONSchema(inputOf(tool), {
      io: 'input',
      override: ({ jsonSchema }) => {
        // 编号的写法很长，对模型没有用。
        if (jsonSchema.format === 'uuid') delete jsonSchema.pattern;
        // 没有写上限的整数，写出来是最大的安全整数，也没有用。
        if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum;
        if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) delete jsonSchema.minimum;
      },
    });
    return {
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: {
        ...schema,
        type: 'object',
        properties: { ...schema.properties, ...tool.shown },
      },
      annotations: {
        readOnlyHint: tool.kind === 'read',
        destructiveHint: tool.kind === 'write' && tool.destructive === true,
        idempotentHint: tool.kind === 'read',
        openWorldHint: false,
      },
    };
  });
