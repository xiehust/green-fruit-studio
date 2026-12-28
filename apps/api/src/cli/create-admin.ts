import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { createDatabase, createPool, postgresConfigFromEnv } from '@green-fruit/db';
import { newPasswordSchema, usernameSchema } from '@green-fruit/shared';
import { createAccount } from '../accounts.ts';

// 密码只从终端或标准输入读取，不接受命令行参数，避免留在 shell 历史和进程列表里。
async function readPassword(): Promise<string> {
  if (!process.stdin.isTTY) return (await text(process.stdin)).replace(/\r?\n$/, '');

  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const terminal = createInterface({ input: process.stdin, output: silent, terminal: true });
  try {
    process.stdout.write('密码（至少 15 个字符，输入时不显示）：');
    const password = await terminal.question('');
    process.stdout.write('\n再输入一次：');
    const repeated = await terminal.question('');
    process.stdout.write('\n');
    if (password !== repeated) throw new Error('两次输入的密码不一致');
    return password;
  } finally {
    terminal.close();
  }
}

async function main() {
  const { values } = parseArgs({ options: { username: { type: 'string' } } });
  const username = usernameSchema.safeParse(values.username ?? '');
  if (!username.success) {
    throw new Error(
      `${username.error.issues[0]?.message}\n用法：npm run admin:create -- --username 用户名`,
    );
  }
  const password = newPasswordSchema.safeParse(await readPassword());
  if (!password.success) throw new Error(password.error.issues[0]?.message);

  const db = createDatabase(createPool(postgresConfigFromEnv(), () => {}));
  try {
    const account = await createAccount(db, {
      username: username.data,
      password: password.data,
      role: 'admin',
    });
    if (!account) throw new Error(`用户名 ${username.data} 已经有人使用`);
    console.log(`已创建管理员 ${account.username}`);
  } finally {
    await db.destroy();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
