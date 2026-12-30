import { createSecretBox, openKey } from '@green-fruit/models/text';
import type { Home } from '../../apps/cli/src/home.ts';
import { readSecrets } from '../../apps/cli/src/settings.ts';
import { dumpFiles, dumpTables } from '../../test/support/dump.ts';
import { query } from '../../test/support/gfs.ts';

/** 放在检查包的 moved 里：备份在 backup，expected.json 是恢复之后应该有的。 */
export interface Expected {
  /** 在哪种系统上做的。 */
  from: string;
  /** 每张表的每一行。 */
  tables: Record<string, string[]>;
  /** 每个图片、视频文件的校验值。 */
  files: Record<string, string>;
  /** 供应商的名字，和它解开之后的密钥。都是编的，不能用。 */
  keys: Record<string, string>;
}

/** 正在运行的一份现在的样子：每一行、每个文件、每把密钥。 */
export async function dumpHome(home: Home): Promise<Omit<Expected, 'from'>> {
  const { tables } = await dumpTables((sql) => query(home, sql));
  const box = createSecretBox(readSecrets(home).secretsKey);
  const keys: Record<string, string> = {};
  for (const provider of await query(home, 'select * from providers')) {
    const opened = openKey(provider as unknown as Parameters<typeof openKey>[0], box);
    if (opened) keys[provider.name] = 'key' in opened ? opened.key : opened.problem;
  }
  return { tables, files: await dumpFiles(home.media, (path) => path.startsWith('.')), keys };
}
