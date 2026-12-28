import { hash, verify } from '@node-rs/argon2';

// 库的默认算法是 Argon2id，盐随机生成并写在哈希里。参数取 OWASP 建议的最低配置。
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

const unusedHash = hashPassword(crypto.randomUUID());

/** 账号不存在时传 null，仍做一次同样耗时的计算，避免从响应时间看出账号是否存在。 */
export async function checkPassword(hashed: string | null, password: string): Promise<boolean> {
  const matches = await verify(hashed ?? (await unusedHash), password);
  return hashed !== null && matches;
}
