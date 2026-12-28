import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { text } from 'node:stream/consumers';

/**
 * 密码只从终端或标准输入读取，不接受命令行参数，避免留在 shell 历史和进程列表里。
 * repeat：新设密码时要输入两遍。
 */
export async function readPassword({ repeat }: { repeat: boolean }): Promise<string> {
  if (!process.stdin.isTTY) return (await text(process.stdin)).replace(/\r?\n$/, '');

  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const terminal = createInterface({ input: process.stdin, output: silent, terminal: true });
  try {
    process.stdout.write('密码（至少 15 个字符，输入时不显示）：');
    const password = await terminal.question('');
    process.stdout.write('\n');
    if (!repeat) return password;
    process.stdout.write('再输入一次：');
    const repeated = await terminal.question('');
    process.stdout.write('\n');
    if (password !== repeated) throw new Error('两次输入的密码不一致');
    return password;
  } finally {
    terminal.close();
  }
}
