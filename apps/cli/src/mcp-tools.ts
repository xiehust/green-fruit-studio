import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolSpec } from '@green-fruit/api/agent';

/** 只有启动 studio 是 gfs mcp 自己做的，别的都转给正在运行的 studio。 */
export const START: ToolSpec = {
  name: 'start_studio',
  title: '启动 studio',
  description:
    '启动漫剧 studio，返回网页的地址。主人说要做漫剧、打开 studio，或者别的工具说它没有在运行时用。已经在运行时再调用也没关系，只是再告诉你一次地址。',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

/**
 * 这一份程序的工具清单。写成文件，是因为从 describeTools 算出来要加载整个接口服务，太慢。工具改了之后，由
 * mcp.test.ts 查出来，加上 -u 重新生成。
 */
const TOOLS_FILE = join(import.meta.dirname, 'agent-tools.jsonl');
export const readOwnTools = (): ToolSpec[] => [
  START,
  ...readFileSync(TOOLS_FILE, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line)),
];
