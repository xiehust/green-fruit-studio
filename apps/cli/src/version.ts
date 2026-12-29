import { join } from 'node:path';
import { readIfExists } from './files.ts';
import { PROGRAM_ROOT } from './home.ts';

/** 打包时写进 release.json。直接从仓库运行时没有。 */
export function programVersion(): string {
  const release = readIfExists(join(PROGRAM_ROOT, 'release.json'));
  return release ? (JSON.parse(release) as { version: string }).version : '开发版';
}
