import { join } from 'node:path';
import { homeAt } from '../../apps/cli/src/home.ts';
import { withOperation } from '../../apps/cli/src/lock.ts';
import { ensurePostgres } from '../../apps/cli/src/tools.ts';
import { downloadedFiles } from './package.ts';

/** 测试用的程序放在这里，只下载一次。`npm ci` 会清掉。 */
const cache = homeAt(join(import.meta.dirname, '../../node_modules/.cache/green-fruit'));

/** studio 自带的那份 PostgreSQL 程序在哪个目录。几个测试同时要时，只有一个去下载。 */
export const bundledPostgres = () =>
  withOperation(cache, '下载 PostgreSQL', async () =>
    ensurePostgres(cache, { offline: await downloadedFiles(['postgres']) }),
  );
