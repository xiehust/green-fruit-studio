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
  return {
    host: required('PGHOST'),
    port: Number(env.PGPORT || 5432),
    user: required('PGUSER'),
    database: required('PGDATABASE'),
    password: required('PGPASSWORD'),
  };
}

export function createPool(config: pg.PoolConfig, onIdleError: (error: Error) => void): pg.Pool {
  const pool = new pg.Pool({ connectionTimeoutMillis: 10_000, ...config });
  // 空闲连接断开时 pg 会发出 error 事件，没有监听会让整个进程退出。连接池会自动重建连接。
  pool.on('error', onIdleError);
  return pool;
}

export function createDatabase(pool: pg.Pool): Kysely<Database> {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
