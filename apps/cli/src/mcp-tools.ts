import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolSpec } from '@green-fruit/api/agent';

/** 启动 studio，由 gfs mcp 自己做。 */
export const START: ToolSpec = {
  name: 'start_studio',
  title: '启动 studio',
  description:
    '启动漫剧 studio，返回网页的地址。主人说要做漫剧、打开 studio，或者别的工具说它没有在运行时用。已经在运行时再调用也没关系，只是再告诉你一次地址。',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
};

const readTools = (file: string): ToolSpec[] =>
  readFileSync(join(import.meta.dirname, file), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

/**
 * gfs mcp 自己做的：启动 studio，和读小说的几个（novel/tools.ts）。别的都转给正在运行的 studio。
 *
 * 两份清单都写成文件，是因为算出来要加载程序库，太慢。工具改了之后，由 mcp.test.ts 查出来，加上 -u 重新生成。
 */
export const readLocalTools = (): ToolSpec[] => [START, ...readTools('novel-tools.jsonl')];
/** 这一份程序的全部工具。 */
export const readOwnTools = (): ToolSpec[] => [
  ...readLocalTools(),
  ...readTools('agent-tools.jsonl'),
];
