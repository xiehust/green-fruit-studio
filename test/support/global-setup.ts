import { createDatabase, createPool, migrateToLatest } from '@green-fruit/db';
import type { TestProject } from 'vitest/node';
import { startPostgres, type TestPostgres } from './postgres.ts';

/** 已经迁移好的模板库，每个测试文件从它复制一份。 */
export const TEMPLATE_DATABASE = 'migrated_template';

declare module 'vitest' {
  interface ProvidedContext {
    postgres: TestPostgres;
  }
}

export default async function setup(project: TestProject) {
  const { connection, stop } = await startPostgres();
  try {
    const admin = createPool(connection, () => {});
    await admin.query(`create database ${TEMPLATE_DATABASE}`);
    await admin.end();

    const template = createDatabase(
      createPool({ ...connection, database: TEMPLATE_DATABASE }, () => {}),
    );
    await migrateToLatest(template);
    await template.destroy();
  } catch (error) {
    await stop();
    throw error;
  }
  project.provide('postgres', connection);
  return stop;
}
