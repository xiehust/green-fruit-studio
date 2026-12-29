import { expect } from 'vitest';
import type { ToolResult } from '../../apps/api/src/agent/service.ts';
import type { Studio } from './studio.ts';

export interface Said<T> {
  isError: boolean;
  /** 程序写的说明。 */
  text: string;
  /** 来自作品的内容。 */
  data: T;
  /** 一共多少字，图不算。 */
  length: number;
  image: Buffer | null;
}

export function readResult<T>({ isError, content }: ToolResult): Said<T> {
  const [first, second] = content.flatMap((one) => (one.type === 'text' ? [one] : []));
  const image = content.find((one) => one.type === 'image');
  return {
    isError,
    text: first?.text ?? '',
    data: second ? JSON.parse(second.text.slice(second.text.indexOf('\n') + 1)) : null,
    length: (first?.text.length ?? 0) + (second?.text.length ?? 0),
    image: image ? Buffer.from(image.data, 'base64') : null,
  };
}

/** 像连上来的 Claude Code 一样调用工具，不经过 socket。try 开头的返回原样的结果，其余的都要成功。 */
export async function connectAgent({ app }: Studio, client = 'claude-code') {
  const session = await app.agentService.openSession(client, '1.0.0');
  // biome-ignore lint/suspicious/noExplicitAny: 每个工具回答的内容不同，测试里直接取要看的几项。
  const tryUse = async <T = any>(
    name: string,
    input: object = {},
    callId: string = crypto.randomUUID(),
  ): Promise<Said<T>> =>
    readResult<T>(await app.agentService.runTool(session.id, { callId, name, input }));
  // biome-ignore lint/suspicious/noExplicitAny: 同上。
  const use = async <T = any>(...args: Parameters<typeof tryUse>): Promise<Said<T>> => {
    const said = await tryUse<T>(...args);
    expect([said.isError, said.text]).toEqual([false, expect.anything()]);
    // 一次的回答不能太长，否则会把对话占满。
    expect(said.length).toBeLessThan(8000);
    return said;
  };
  return { session, tryUse, use, leave: () => app.agentService.closeSession(session.id) };
}
export type AgentClient = Awaited<ReturnType<typeof connectAgent>>;
