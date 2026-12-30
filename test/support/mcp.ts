import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { ToolResult, ToolSpec } from '../../apps/api/src/agent/index.ts';
import { readResult } from './agent-result.ts';

const MAIN = resolve(import.meta.dirname, '../../apps/cli/src/main.ts');

/** 像 Claude Code 一样启动 gfs mcp，经过标准输入输出说话。 */
export async function startMcp(
  root: string,
  client = 'claude-code',
  protocolVersion = '2025-06-18',
) {
  const child = spawn(process.execPath, [MAIN, 'mcp'], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GREEN_FRUIT_HOME: root },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const waiting = new Map<number, (message: { result?: unknown; error?: unknown }) => void>();
  const notifications: string[] = [];
  // 每一行都要是 MCP 的消息，混进别的就解析不了。
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.id === undefined) notifications.push(message.method);
    else {
      const answer = waiting.get(message.id);
      // 一问只能有一答。
      if (!answer) throw new Error(`多出来的回答：${line}`);
      waiting.delete(message.id);
      answer(message);
    }
  });
  let lastId = 0;
  const write = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  async function send<T>(method: string, params: object = {}): Promise<T> {
    lastId += 1;
    const id = lastId;
    const { promise, resolve: done } = Promise.withResolvers<{
      result?: unknown;
      error?: unknown;
    }>();
    waiting.set(id, done);
    write({ id, method, params });
    const { result, error } = await promise;
    if (error) throw new Error(JSON.stringify(error));
    return result as T;
  }
  const hello = await send<{ instructions: string; protocolVersion: string }>('initialize', {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: client, version: '2.0.0' },
  });
  write({ method: 'notifications/initialized' });
  return {
    hello,
    notifications,
    tools: async () => (await send<{ tools: ToolSpec[] }>('tools/list')).tools,
    // biome-ignore lint/suspicious/noExplicitAny: 每个工具回答的内容不同。
    use: async <T = any>(name: string, input: object = {}) =>
      readResult<T>(await send<ToolResult>('tools/call', { name, arguments: input })),
    /** 关掉标准输入，等它自己退出。 */
    leave: async () => {
      if (child.exitCode !== null) return child.exitCode;
      child.stdin.end();
      return (await once(child, 'exit'))[0] as number | null;
    },
  };
}
