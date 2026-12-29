import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type About, LICENSE_FILES, type LicenseFile } from '@green-fruit/shared';
import type { FastifyInstance } from 'fastify';

/** 打安装包时写在最外面，见 packaging/package.ts。 */
const RELEASE = new URL('../../../../release.json', import.meta.url);

/** 正在用的是哪一版，能打开哪些许可证。 */
export function aboutRoutes(app: FastifyInstance, { webRoot }: { webRoot: string }) {
  app.get('/api/about', async (): Promise<About> => {
    const names = Object.keys(LICENSE_FILES) as LicenseFile[];
    return {
      version: existsSync(RELEASE)
        ? (JSON.parse(await readFile(RELEASE, 'utf8')) as { version: string }).version
        : null,
      licenses: names.filter((name) => existsSync(join(webRoot, 'licenses', name))),
    };
  });
}
