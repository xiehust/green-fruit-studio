import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  access,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { ThumbnailWidth } from '@green-fruit/shared';

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * 媒体文件的唯一读写入口。文件用系统生成的 uuid 命名，写好后不再修改。
 * 换成对象存储时，只需要另写一个实现。
 */
export interface MediaStore {
  /**
   * 返回时文件已经完整落盘；失败时不留下残片，空间不够时抛出 StorageFullError。先写文件再写数据库，
   * 记录就不会指向不存在的文件。视频之类的大文件传流，边收边写，不会整个放进内存。
   */
  write(id: string, content: Uint8Array | AsyncIterable<Uint8Array>): Promise<void>;
  /** 读取整个文件，或者其中一段（包括两端的字节）。文件不存在时返回 null。 */
  read(id: string, range?: ByteRange): Promise<Readable | null>;
  /** 给 FFmpeg 用的本地路径，只能读。 */
  localPath(id: string): string;
  /** 连同它的小图一起删。 */
  remove(id: string): Promise<void>;
  /** 做好的小图，还没有做过时返回 null。小图都由原文件算出来，全部删掉也不要紧，用到时再做。 */
  readThumbnail(id: string, frame: ThumbnailFrame): Promise<Buffer | null>;
  writeThumbnail(id: string, frame: ThumbnailFrame, bytes: Uint8Array): Promise<void>;
  /** 新建一个临时目录，用完由调用的人删除。放在媒体目录里，不占系统的临时空间。 */
  createTemporary(): Promise<string>;
  /** 删除这个时间之前留下的临时目录，都是进程被强行结束时没来得及删的。 */
  clearTemporary(before: Date): Promise<void>;
  /**
   * 一件要做很久的事自己的目录，同一个编号总是同一个，停下再来还在。做完由调用的人删掉。
   */
  openWorkspace(id: string): Promise<string>;
  removeWorkspace(id: string): Promise<void>;
  listWorkspaces(): Promise<string[]>;
  /** 磁盘上还能写多少字节。 */
  freeBytes(): Promise<number>;
  /** 列出这个时间之前写入的文件。 */
  listOlderThan(time: Date): Promise<string[]>;
}

/** 哪一张小图：多宽，视频的话从哪里取。 */
export interface ThumbnailFrame {
  width: ThumbnailWidth;
  atMs: number;
}

export interface ByteRange {
  start: number;
  end: number;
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

  /** 文件名不是编号，所以不会和媒体文件混在一起。 */
  const temporary = join(root, '.tmp');
  const workspaces = join(root, '.exports');
  const pathOf = (id: string) => {
    if (!ID.test(id)) throw new Error('媒体文件的编号必须是小写的 uuid');
    return join(root, id);
  };
  const thumbnails = join(root, '.thumbnails');
  const thumbnailOf = (id: string, { width, atMs }: ThumbnailFrame) => {
    pathOf(id);
    return join(thumbnails, `${id}-${width}${atMs > 0 ? `-${atMs}` : ''}.webp`);
  };

  return {
    async write(id, content) {
      // wx：同名文件已存在时报错，不会覆盖。
      const file = await open(pathOf(id), 'wx', 0o600).catch((error) => {
        throw explain(error);
      });
      try {
        try {
          await file.writeFile(content);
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

    async read(id, range) {
      try {
        const file = await open(pathOf(id), 'r');
        return file.createReadStream(range);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },

    localPath: pathOf,

    async createTemporary() {
      await mkdir(temporary, { recursive: true, mode: 0o700 });
      return mkdtemp(join(temporary, 'work-'));
    },

    async clearTemporary(before) {
      const names = await readdir(temporary).catch(() => []);
      for (const name of names) {
        const path = join(temporary, name);
        const info = await stat(path).catch(() => null);
        if (info && info.mtime < before) await rm(path, { recursive: true, force: true });
      }
    },

    async openWorkspace(id) {
      pathOf(id);
      const path = join(workspaces, id);
      await mkdir(path, { recursive: true, mode: 0o700 });
      return path;
    },
    async removeWorkspace(id) {
      pathOf(id);
      await rm(join(workspaces, id), { recursive: true, force: true });
    },
    async listWorkspaces() {
      return (await readdir(workspaces).catch(() => [])).filter((name) => ID.test(name));
    },

    async freeBytes() {
      const { bavail, bsize } = await statfs(root);
      return bavail * bsize;
    },

    async remove(id) {
      await rm(pathOf(id), { force: true });
      const made = await readdir(thumbnails).catch(() => []);
      for (const name of made) {
        if (name.startsWith(id)) await rm(join(thumbnails, name), { force: true });
      }
    },

    async readThumbnail(id, frame) {
      try {
        return await readFile(thumbnailOf(id, frame));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },

    async writeThumbnail(id, frame, bytes) {
      await mkdir(thumbnails, { recursive: true, mode: 0o700 });
      // 写好再改名，同时来读的不会读到一半。
      const path = thumbnailOf(id, frame);
      const unfinished = `${path}.${randomUUID()}`;
      try {
        await writeFile(unfinished, bytes, { mode: 0o600 });
        await rename(unfinished, path);
      } catch (error) {
        await rm(unfinished, { force: true }).catch(() => {});
        throw explain(error);
      }
    },

    async listOlderThan(time) {
      const names = (await readdir(root)).filter((name) => ID.test(name));
      const old: string[] = [];
      for (const name of names) {
        // 列出之后，后台可能刚好删掉了它。已经没有的不用管，其他错误照样报。
        const info = await stat(join(root, name)).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        if (info && info.mtime < time) old.push(name);
      }
      return old;
    },
  };
}
