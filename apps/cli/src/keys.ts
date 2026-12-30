import type { Database } from '@green-fruit/db';
import { createSecretBox, openKey } from '@green-fruit/models/text';
import type { Kysely } from 'kysely';
import type { Home } from './home.ts';
import { readSecrets } from './settings.ts';

/** 每个供应商的密钥都真的解开一次。解开的内容只在内存里，不留下。 */
export async function tryKeys(db: Kysely<Database>, home: Home) {
  const secrets = createSecretBox(readSecrets(home).secretsKey);
  const rows = await db.selectFrom('providers').selectAll().execute();
  const opened = rows.flatMap((row) => {
    const key = openKey(row, secrets);
    return key === null ? [] : [{ name: row.name, isLocked: 'problem' in key }];
  });
  return { total: rows.length, opened, locked: opened.filter(({ isLocked }) => isLocked) };
}
