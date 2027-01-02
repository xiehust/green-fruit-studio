import { describeInput } from '@green-fruit/shared';
import { candidateTools } from './candidates.ts';
import { finalTools } from './final.ts';
import { generateTools } from './generate.ts';
import { musicTools } from './music.ts';
import { mvTools } from './mv.ts';
import { previzTools } from './previz.ts';
import { scriptTools } from './scripts.ts';
import { settingTools } from './settings.ts';
import { shotTools } from './shots.ts';
import { inputOf, type Tool } from './tool.ts';
import { videoTools } from './videos.ts';
import { workTools } from './works.ts';

export const TOOLS: readonly Tool[] = [
  ...workTools,
  ...scriptTools,
  ...settingTools,
  ...shotTools,
  ...previzTools,
  ...generateTools,
  ...candidateTools,
  ...videoTools,
  ...musicTools,
  ...mvTools,
  ...finalTools,
];

/** 给连接的那一头看的一个工具，写法照 MCP 的规定。 */
export interface ToolSpec {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; [key: string]: unknown };
  /** 和 MCP 规定的默认一样的不写：不写 readOnlyHint 是会改东西的，只读的不用写 destructiveHint。 */
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint: boolean };
}

/** 全部工具的说明。都只碰这台电脑上的 studio，所以 openWorldHint 都是 false。 */
export const describeTools = (): ToolSpec[] =>
  TOOLS.map((tool) => {
    const schema = describeInput(inputOf(tool));
    return {
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: {
        ...schema,
        type: 'object',
        properties: { ...(schema.properties as object), ...tool.shown },
      },
      annotations: {
        ...(tool.kind === 'read'
          ? { readOnlyHint: true }
          : { destructiveHint: tool.destructive === true }),
        openWorldHint: false,
      },
    };
  });
