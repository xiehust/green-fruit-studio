import { randomBytes } from 'node:crypto';
import { createPool } from '@green-fruit/db';
import pg from 'pg';
import { inject } from 'vitest';
import { TEMPLATE_DATABASE } from './global-setup.ts';
import type { TestPostgres } from './postgres.ts';

/** 建一个独立的数据库，测试文件之间互不影响。 */
export async function createTestDatabase({ migrated = true } = {}) {
  const server = inject('postgres');
  const database = `test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client(server);
  await admin.connect();
  await admin.query(
    `create database ${database} template ${migrated ? TEMPLATE_DATABASE : 'template0'}`,
  );
  await admin.end();

  const connection: TestPostgres = { ...server, database };
  return { connection, pool: createPool(connection, () => {}) };
}
