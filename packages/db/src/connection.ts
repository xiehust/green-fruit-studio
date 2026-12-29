import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from './schema.ts';

/** 从标准的 PG* 环境变量读取连接参数，缺了就直接报错，不使用默认账号。 */
export function postgresConfigFromEnv(env: NodeJS.ProcessEnv = process.env): pg.PoolConfig {
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`缺少环境变量 ${name}，请参考 .env.example`);
    return value;
  };
  const host = required('PGHOST');
  // 以 / 开头的是 Unix socket 所在的目录，由系统核对是不是同一个用户，不用密码。
  const password = host.startsWith('/') ? env.PGPASSWORD : required('PGPASSWORD');
  return {
    host,
    port: Number(env.PGPORT || 5432),
    user: required('PGUSER'),
    database: required('PGDATABASE'),
    ...(password ? { password } : {}),
  };
}

export function createPool(config: pg.PoolConfig, onIdleError: (error: Error) => void): pg.Pool {
  const pool = new pg.Pool({ connectionTimeoutMillis: 10_000, ...config });
  // 空闲连接断开时 pg 会发出 error 事件，没有监听会让整个进程退出。连接池会自动重建连接。
  pool.on('error', onIdleError);
  // 正在使用的连接断开时，错误会发给连接自己，没有监听也会让整个进程退出。正在执行的查询会收到
  // 同样的错误，由调用的地方处理，所以这里不用再报告。
  pool.on('connect', (client) => client.on('error', () => {}));
  return pool;
}

export function createDatabase(pool: pg.Pool): Kysely<Database> {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
