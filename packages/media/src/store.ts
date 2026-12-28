import { constants } from 'node:fs';
import { access, mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * 媒体文件的唯一读写入口。文件用系统生成的 uuid 命名，写好后不再修改。
 * 换成对象存储时，只需要另写一个实现。
 */
export interface MediaStore {
  /** 返回时文件已经完整落盘；失败时不留下残片，空间不够时抛出 StorageFullError。先写文件再写数据库，记录就不会指向不存在的文件。 */
  write(id: string, bytes: Uint8Array): Promise<void>;
  /** 文件不存在时返回 null。 */
  read(id: string): Promise<Readable | null>;
  remove(id: string): Promise<void>;
  /** 列出这个时间之前写入的文件。 */
  listOlderThan(time: Date): Promise<string[]>;
}

/** 存储空间不够，文件确定没有保存。 */
export class StorageFullError extends Error {}

/** 空间或文件数量用完时换成 StorageFullError，其他错误原样返回。 */
function explain(error: unknown): unknown {
  const full = ['ENOSPC', 'EDQUOT'].includes((error as NodeJS.ErrnoException).code ?? '');
  return full ? new StorageFullError('存储空间不够', { cause: error }) : error;
}

/** 从 MEDIA_DIR 读取存放目录，不设置时用仓库里的 media。 */
export function mediaDirectoryFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return env.MEDIA_DIR || fileURLToPath(new URL('../../../media', import.meta.url));
}

/** 存在服务器磁盘上。目录不存在时新建，不能写时报错。 */
export async function createDiskMediaStore(directory: string): Promise<MediaStore> {
  const root = resolve(directory);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await access(root, constants.R_OK | constants.W_OK | constants.X_OK);

  const pathOf = (id: string) => {
    if (!ID.test(id)) throw new Error('媒体文件的编号必须是小写的 uuid');
    return join(root, id);
  };

  return {
    async write(id, bytes) {
      // wx：同名文件已存在时报错，不会覆盖。
      const file = await open(pathOf(id), 'wx', 0o600).catch((error) => {
        throw explain(error);
      });
      try {
        try {
          await file.writeFile(bytes);
          await file.sync();
        } finally {
          await file.close();
        }
      } catch (error) {
        // 这时还没有写数据库，不会有记录指向它，可以当场删掉没写完的文件。
        await rm(pathOf(id), { force: true }).catch(() => {});
        throw explain(error);
      }
      // 目录也要落盘，否则断电后可能找不到刚建的文件。
      const parent = await open(root, 'r');
      try {
        await parent.sync();
      } finally {
        await parent.close();
      }
    },

    async read(id) {
      try {
        const file = await open(pathOf(id), 'r');
        return file.createReadStream();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },

    remove: (id) => rm(pathOf(id), { force: true }),

    async listOlderThan(time) {
      const names = (await readdir(root)).filter((name) => ID.test(name));
      const old: string[] = [];
      for (const name of names) {
        if ((await stat(join(root, name))).mtime < time) old.push(name);
      }
      return old;
    },
  };
}
