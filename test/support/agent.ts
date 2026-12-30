import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { expect } from 'vitest';
import { readResult, type Said } from './agent-result.ts';
import type { Studio } from './studio.ts';

/** 像连上来的 Claude Code 一样调用工具，不经过 socket。try 开头的返回原样的结果，其余的都要成功。 */
export async function connectAgent({ app }: Studio, client = 'claude-code') {
  const session = await app.agentService.openSession(client, '1.0.0');
  // biome-ignore lint/suspicious/noExplicitAny: 每个工具回答的内容不同，测试里直接取要看的几项。
  const tryUse = async <T = any>(
    name: string,
    input: object = {},
    callId: string = crypto.randomUUID(),
    /** 像插件一样，一起交一个文件。 */
    file?: { name: string; content: Buffer },
  ): Promise<Said<T>> =>
    readResult<T>(
      await app.agentService.runTool(session.id, {
        ...{ callId, name, input },
        file: file
          ? {
              name: file.name,
              sha256: createHash('sha256').update(file.content).digest('hex'),
              content: Readable.from([file.content]),
            }
          : null,
      }),
    );
  // biome-ignore lint/suspicious/noExplicitAny: 同上。
  const use = async <T = any>(...args: Parameters<typeof tryUse>): Promise<Said<T>> => {
    const said = await tryUse<T>(...args);
    if (said.isError) throw new Error(`${args[0]} 没有做成：${said.text}`);
    // 一次的回答不能太长，否则会把对话占满。
    expect(said.length).toBeLessThan(8000);
    return said;
  };
  return { session, tryUse, use, leave: () => app.agentService.closeSession(session.id) };
}
export type AgentClient = Awaited<ReturnType<typeof connectAgent>>;
