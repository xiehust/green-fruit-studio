import { parseArgs } from 'node:util';
import { createDatabase, createPool, postgresConfigFromEnv } from '@green-fruit/db';
import { createDiskMediaStore, mediaDirectoryFromEnv } from '@green-fruit/media';
import { cleanMedia } from '../clean-media.ts';

const { values } = parseArgs({ options: { delete: { type: 'boolean', default: false } } });

const db = createDatabase(createPool(postgresConfigFromEnv(), (error) => console.error(error)));
try {
  const media = await createDiskMediaStore(mediaDirectoryFromEnv());
  const { unused, withoutRecord } = await cleanMedia(db, media, { remove: values.delete });
  console.log(`不再使用的图片：${unused} 张`);
  console.log(`没有记录的文件：${withoutRecord} 个`);
  console.log(values.delete ? '已删除' : '只是列出，没有删除。确认后加上 --delete 再执行一次');
} finally {
  await db.destroy();
}
