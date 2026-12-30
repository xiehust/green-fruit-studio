import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

/** 和 Codex 说的一样，见 apps/cli/src/mcp.sh。 */
export const ask = (id: number, method: string) =>
  JSON.stringify({
    jsonrpc: '2.0',
    id,
    method,
    params: {
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientInfo': { name: 'codex-mcp-client', version: '0.180.0' },
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    },
  });

/**
 * 真的问一遍 program 里的 gfs mcp，把两个回答存进 target，给 mcp.sh 用。存的就是它自己说的，所以版本、说明和工具都不
 * 会和它不一样。
 */
export async function writeMcpAnswers(program: string, target: string): Promise<void> {
  const child = spawn(process.execPath, [join(program, 'apps/cli/src/main.ts'), 'mcp'], {
    // 没有在运行的 studio，用它自己的工具清单。
    env: { PATH: process.env.PATH, GREEN_FRUIT_HOME: '/nonexistent' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  await mkdir(target, { recursive: true });
  for (const [id, method] of ['server/discover', 'tools/list'].entries()) {
    child.stdin.write(`${ask(id, method)}\n`);
    const { value, done } = await lines.next();
    const answer = done ? {} : (JSON.parse(value) as { id?: number; result?: object });
    if (answer.id !== id || !answer.result) throw new Error(`gfs mcp 没有回答 ${method}：${value}`);
    await writeFile(join(target, `${method.split('/')[1]}.json`), JSON.stringify(answer.result));
  }
  child.stdin.end();
  await exited;
}
