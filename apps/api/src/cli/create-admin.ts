import { parseArgs } from 'node:util';
import { createDatabase, createPool, postgresConfigFromEnv } from '@green-fruit/db';
import { newPasswordSchema, usernameSchema } from '@green-fruit/shared';
import { createAccount } from '../accounts.ts';
import { readPassword } from './password.ts';

async function main() {
  const { values } = parseArgs({ options: { username: { type: 'string' } } });
  const username = usernameSchema.safeParse(values.username ?? '');
  if (!username.success) {
    throw new Error(
      `${username.error.issues[0]?.message}\n用法：npm run admin:create -- --username 用户名`,
    );
  }
  const password = newPasswordSchema.safeParse(await readPassword({ repeat: true }));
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
